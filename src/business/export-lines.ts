/*
<MODULE_CONTRACT>
<purpose>RFC-0047 export-line registry loading, bounded live/frozen derivation, physical-zone classification, and business-aware publication destination resolution.</purpose>
<non-goals>
  <item>No physical migration, mirror mutation, network access, or stored lifecycle state.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0047: implement export-line contracts, derivation, and destination resolution</item>
  <item>RFC-0047 review r1: safe-segment ids, zone containment, scan fail-closure, discovery diagnostics</item>
  <item>RFC-0047 review r2: WorkspaceIO-mediated fail-closed topology evidence</item>
</CHANGE_SUMMARY>
*/

import path from "node:path";
import { parse as parseYaml } from "yaml";

import type { Diagnostic, WorkspaceIO } from "../types.ts";
import { discoverReleaseLines, type ReleaseLine } from "../../os/flow/release-lines.ts";
import { loadBusinessManifest, loadBusinessRoster } from "./manifest.ts";
import { businessDiscoverySync, physicalPath } from "./runtime.ts";
import { businessExportLineIdSchema, businessExportLinesSchema, type BusinessExportLine, type BusinessExportLines } from "./types.ts";

export const EXPORT_LINES_REGISTRY = "system/export-lines.yaml";

export type ExportPhysicalState = "absent" | "present-git-repo" | "present-invalid";
export type ExportLineState = "live" | "frozen";

export interface ExportDiagnostic extends Diagnostic {
  lineId?: string;
}

export interface ExportClaimant {
  product: string;
  projectDir: string;
  packageName: string | null;
  remote: string | null;
  destName: string | null;
  eligible: boolean;
}

export interface EvaluatedExportLine {
  id: string;
  packageName: string;
  remote: string;
  state: ExportLineState;
  physical: ExportPhysicalState;
  claimedBy: Array<{ product: string; projectDir: string }>;
}

export interface ExportEvaluation {
  status: "pass" | "fail";
  exportsDir: string;
  registry: string;
  lines: EvaluatedExportLine[];
  diagnostics: ExportDiagnostic[];
}

function diag(ruleId: string, message: string, line?: string, fixHint?: string): ExportDiagnostic {
  return { ruleId, severity: "error", message, ...(fixHint ? { fixHint } : {}), ...(line ? { lineId: line } : {}) };
}

export async function loadExportLinesRegistry(root: string, io: WorkspaceIO): Promise<BusinessExportLines> {
  const file = path.join(root, EXPORT_LINES_REGISTRY);
  let raw: string;
  try {
    raw = await io.readFile(file);
  } catch {
    throw new Error(`missing or unreadable export-line registry at ${EXPORT_LINES_REGISTRY}`);
  }
  const parsed = businessExportLinesSchema.safeParse(parseYaml(raw));
  if (!parsed.success) throw new Error(`invalid forge/business-export-lines@1 in ${EXPORT_LINES_REGISTRY}: ${parsed.error.message}`);
  return parsed.data;
}

interface ExtractProjection {
  projectDir?: string;
  destName?: string;
  remote?: string;
  destBase?: string;
  destBasePresent?: boolean;
  lockDestination?: boolean;
  lockDestinationInvalid?: boolean;
}

function projection(raw: unknown): ExtractProjection {
  if (typeof raw !== "object" || raw === null) return {};
  const o = raw as Record<string, unknown>;
  const git = typeof o["git"] === "object" && o["git"] !== null ? (o["git"] as Record<string, unknown>) : {};
  return {
    projectDir: typeof o["projectDir"] === "string" ? o["projectDir"] : undefined,
    destName: typeof o["destName"] === "string" ? o["destName"] : undefined,
    remote: typeof git["remote"] === "string" ? git["remote"] : undefined,
    destBase: typeof o["destBase"] === "string" ? o["destBase"] : undefined,
    destBasePresent: Object.prototype.hasOwnProperty.call(o, "destBase"),
    lockDestination: o["lockDestination"] === true,
    lockDestinationInvalid: Object.prototype.hasOwnProperty.call(o, "lockDestination") && typeof o["lockDestination"] !== "boolean",
  };
}

type RealDirectoryState = "missing" | "real" | "invalid" | "unreadable";

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof (error as { code?: unknown }).code === "string"
    ? (error as { code: string }).code
    : undefined;
}

function sameResolvedPath(left: string, right: string): boolean {
  return path.resolve(left) === path.resolve(right);
}

/** Directory reality proof without a lstat port: stat follows links, so the
 * canonical path must also be the lexical path. A symlinked final component
 * resolves elsewhere; a real directory proves itself by equality. */
async function realDirectoryState(io: WorkspaceIO, dir: string): Promise<RealDirectoryState> {
  try {
    const stat = await io.stat(dir);
    if (!stat.isDirectory) return "invalid";
    const physical = await io.realpath(dir);
    return sameResolvedPath(physical, dir) ? "real" : "invalid";
  } catch (error) {
    return errorCode(error) === "ENOENT" ? "missing" : "unreadable";
  }
}

async function validExportRepo(dir: string, io: WorkspaceIO): Promise<boolean> {
  try {
    if ((await realDirectoryState(io, path.join(dir, ".git"))) !== "real") return false;
    const probe = await io.exec("git", ["-C", dir, "rev-parse", "--is-inside-work-tree"], { timeoutMs: 10_000 });
    return probe.exitCode === 0 && probe.stdout.trim() === "true";
  } catch {
    return false;
  }
}

async function physicalStates(root: string, exportsDir: string, registry: BusinessExportLines, io: WorkspaceIO): Promise<{ states: Map<string, ExportPhysicalState>; diagnostics: ExportDiagnostic[] }> {
  const zone = path.join(root, exportsDir);
  const declared = new Set(registry.lines.map((l) => l.id));
  const states = new Map<string, ExportPhysicalState>(registry.lines.map((l) => [l.id, "absent"]));
  const diagnostics: ExportDiagnostic[] = [];
  const zoneState = await realDirectoryState(io, zone);
  if (zoneState === "missing") return { states, diagnostics };
  if (zoneState !== "real") {
    diagnostics.push(diag(
      "BIZ-EXPORTS-10",
      zoneState === "invalid"
        ? `physical export zone '${exportsDir}' is not a real directory`
        : `cannot prove physical export zone '${exportsDir}' is a real readable directory`,
    ));
    return { states, diagnostics };
  }
  let entries;
  try {
    entries = await io.readdir(zone);
  } catch (error) {
    diagnostics.push(diag("BIZ-EXPORTS-10", `cannot scan physical export zone '${exportsDir}': ${String(error)}`));
    return { states, diagnostics };
  }
  for (const entry of entries) {
    const dir = path.join(zone, entry.name);
    if (!declared.has(entry.name)) {
      diagnostics.push(diag("BIZ-EXPORTS-04", `physical export-zone entry '${entry.name}' is undeclared in ${EXPORT_LINES_REGISTRY}`, entry.name));
      continue;
    }
    let valid = false;
    let scanError: unknown = null;
    try {
      if (entry.isDirectory && (await realDirectoryState(io, dir)) === "real") {
        valid = await validExportRepo(dir, io);
      }
    } catch (error) {
      scanError = error;
    }
    states.set(entry.name, valid ? "present-git-repo" : "present-invalid");
    if (!valid) {
      diagnostics.push(diag(
        "BIZ-EXPORTS-05",
        `physical export-zone entry '${entry.name}' is not an independent git repository${scanError === null ? "" : `; scan failed closed: ${String(scanError)}`}`,
        entry.name,
      ));
    }
  }
  return { states, diagnostics };
}

/** Prove the rostered primary is exactly the root-contained real directory
 * it claims to be. realpath equality rejects symlinked ancestors as well as
 * a symlinked final component: either one means the scanned tree is not the
 * canonical primary evidence path. */
async function activePrimaryRoot(root: string, productPath: string, io: WorkspaceIO): Promise<{ root: string | null; error?: string }> {
  const lexical = path.resolve(root, productPath);
  let physicalRoot: string;
  let physicalProduct: string;
  try {
    physicalRoot = await io.realpath(path.resolve(root));
    physicalProduct = await io.realpath(lexical);
  } catch (error) {
    return { root: null, error: `cannot scan active product primary '${productPath}': ${String(error)}` };
  }
  const expected = path.resolve(physicalRoot, productPath);
  if (!sameResolvedPath(physicalProduct, expected)) {
    return { root: null, error: `active product primary '${productPath}' resolves to '${physicalProduct}', not the canonical root-contained path '${expected}'` };
  }
  try {
    const stat = await io.stat(physicalProduct);
    if (!stat.isDirectory) return { root: null, error: `active product primary '${productPath}' is not a directory` };
  } catch (error) {
    return { root: null, error: `cannot scan active product primary '${productPath}': ${String(error)}` };
  }
  return { root: physicalProduct };
}

async function packageNameAt(productRoot: string, projectDir: string, io: WorkspaceIO): Promise<string | null> {
  try {
    const parsed = JSON.parse(await io.readFile(path.join(productRoot, projectDir, "package.json"))) as { name?: unknown };
    return typeof parsed.name === "string" ? parsed.name : null;
  } catch {
    return null;
  }
}

export async function evaluateExportLines(root: string, io: WorkspaceIO): Promise<ExportEvaluation> {
  const diagnostics: ExportDiagnostic[] = [];
  // Canonicalize once so a caller passing an alias does not make every realpath
  // equality proof below classify its own legitimate zone as symlinked evidence.
  let businessRoot = path.resolve(root);
  try {
    businessRoot = await io.realpath(businessRoot);
  } catch {
    // The registry/manifest reads below remain the primary absence/malformation
    // evidence; claimant and zone proofs fail closed independently when their
    // canonical paths cannot be established.
  }
  const manifest = await loadBusinessManifest(businessRoot, io);
  const exportsDir = manifest?.exportsDir ?? "exports";
  let registry: BusinessExportLines;
  try {
    registry = await loadExportLinesRegistry(businessRoot, io);
  } catch (error) {
    diagnostics.push(diag("BIZ-EXPORTS-01", String(error)));
    registry = { schema: "forge/business-export-lines@1", lines: [] };
  }
  let roster;
  try {
    roster = await loadBusinessRoster(businessRoot, io);
  } catch (error) {
    diagnostics.push(diag("BIZ-EXPORTS-12", `cannot load active-product roster for export-line derivation: ${String(error)}`));
    roster = { schema: "forge/business-roster@1" as const, products: [] };
  }
  const claimants: Array<ExportClaimant & { lineId: string }> = [];
  const invalidClaims: ExportDiagnostic[] = [];
  for (const product of roster.products.filter((p) => p.status === "active")) {
    const primary = await activePrimaryRoot(businessRoot, product.path, io);
    if (primary.root === null) {
      diagnostics.push(diag("BIZ-EXPORTS-11", primary.error ?? `active product primary '${product.path}' cannot be proven`));
      continue;
    }
    const productRoot = primary.root;
    const discovered = await discoverReleaseLines(productRoot, io);
    diagnostics.push(...discovered.diagnostics);
    for (const line of discovered.lines.filter((l) => l.id !== "repo")) {
      const projectDir = line.paths[0];
      if (projectDir === undefined) continue;
      let cfg: ExtractProjection;
      try {
        cfg = projection(parseYaml(await io.readFile(path.join(productRoot, projectDir, "extract.config.yaml"))));
      } catch (error) {
        invalidClaims.push(diag("BIZ-EXPORTS-06", `active extraction config at ${product.id}/${projectDir} is unreadable or invalid YAML: ${String(error)}`));
        continue;
      }
      if (!cfg.destName || cfg.projectDir !== projectDir || !businessExportLineIdSchema.safeParse(cfg.destName).success) {
        invalidClaims.push(diag("BIZ-EXPORTS-06", `active extraction config at ${product.id}/${projectDir} lacks a valid safe-segment destName/projectDir`));
        continue;
      }
      if (cfg.destBasePresent === true || cfg.lockDestination === true || cfg.lockDestinationInvalid === true) {
        invalidClaims.push(diag("BIZ-EXPORTS-07", `active business extraction config at ${product.id}/${projectDir} declares legacy destination pinning${cfg.lockDestinationInvalid === true ? " with a non-boolean lockDestination value" : ""}`, cfg.destName));
      }
      const registryLine = registry.lines.find((l) => l.id === cfg.destName);
      if (!registryLine) {
        invalidClaims.push(diag("BIZ-EXPORTS-09", `active source extraction config at ${product.id}/${projectDir} claims undeclared destName '${cfg.destName}'`, cfg.destName));
        continue;
      }
      const packageName = await packageNameAt(productRoot, projectDir, io);
      const identityMismatch = packageName !== registryLine.packageName || cfg.remote !== registryLine.remote;
      if (identityMismatch) {
        invalidClaims.push(diag("BIZ-EXPORTS-08", `claimant ${product.id}/${projectDir} identity differs from registry line '${registryLine.id}' (package '${packageName ?? "unknown"}', remote '${cfg.remote ?? "unknown"}')`, registryLine.id));
      }
      claimants.push({
        product: product.id,
        projectDir,
        packageName,
        remote: cfg.remote ?? null,
        destName: cfg.destName,
        eligible: !identityMismatch && cfg.destBasePresent !== true && cfg.lockDestination !== true && cfg.lockDestinationInvalid !== true,
        lineId: registryLine.id,
      });
    }
  }
  diagnostics.push(...invalidClaims);
  const physical = await physicalStates(businessRoot, exportsDir, registry, io);
  diagnostics.push(...physical.diagnostics);
  const lines = registry.lines.map((line) => {
    const claims = claimants.filter((c) => c.lineId === line.id && c.eligible);
    if (claims.length > 1) {
      diagnostics.push(diag("BIZ-EXPORTS-03", `export line '${line.id}' has duplicate live claimants: ${claims.map((c) => `${c.product}/${c.projectDir}`).join(", ")}`, line.id));
    }
    return {
      id: line.id,
      packageName: line.packageName,
      remote: line.remote,
      state: claims.length === 1 ? "live" as const : "frozen" as const,
      physical: physical.states.get(line.id) ?? "absent",
      claimedBy: claims.map((c) => ({ product: c.product, projectDir: c.projectDir })),
    };
  });
  return { status: diagnostics.some((d) => d.severity === "error") ? "fail" : "pass", exportsDir, registry: EXPORT_LINES_REGISTRY, lines, diagnostics };
}

export interface DestinationResolution {
  mode: "business" | "legacy";
  dest: string | null;
  error?: string;
}

export async function resolveExportDestination(primary: string, io: WorkspaceIO, line: ReleaseLine): Promise<DestinationResolution> {
  const projectDir = line.paths[0];
  if (projectDir === undefined) return { mode: "legacy", dest: null };
  const configPath = path.join(primary, projectDir, "extract.config.yaml");
  let configPresent = false;
  let configUnreadable: unknown = null;
  try {
    await io.stat(configPath);
    configPresent = true;
  } catch (error) {
    if (errorCode(error) !== "ENOENT") configUnreadable = error;
  }
  if (!configPresent && configUnreadable === null) return { mode: "legacy", dest: null };
  if (configUnreadable !== null) {
    const unreadableDiscovery = businessDiscoverySync(primary);
    if (unreadableDiscovery.root !== null || unreadableDiscovery.uncertain) {
      return { mode: "business", dest: null, error: `extract config for line ${line.id} cannot be proven readable: ${String(configUnreadable)}` };
    }
    return { mode: "legacy", dest: null };
  }
  let cfg: ExtractProjection;
  try {
    cfg = projection(parseYaml(await io.readFile(configPath)));
  } catch (error) {
    return { mode: "legacy", dest: null, error: `extract config for line ${line.id} is invalid YAML: ${String(error)}` };
  }
  if (!cfg.destName) return { mode: "legacy", dest: null };
  const discovery = businessDiscoverySync(primary);
  if (discovery.uncertain) return { mode: "business", dest: null, error: `business discovery for line ${line.id} is uncertain` };
  if (discovery.root !== null) {
    const manifest = await loadBusinessManifest(discovery.root, io);
    if (!manifest?.exportsDir) {
      return { mode: "business", dest: null, error: `business manifest lacks exportsDir; declare 'exportsDir: exports' before publishing line ${line.id}` };
    }
    if (!businessExportLineIdSchema.safeParse(cfg.destName).success) {
      return { mode: "business", dest: null, error: `line ${line.id} destName '${cfg.destName}' is not a safe single path segment for the business export zone` };
    }
    if (cfg.destBasePresent === true || cfg.lockDestination === true || cfg.lockDestinationInvalid === true) {
      return { mode: "business", dest: null, error: `line ${line.id} declares legacy destination pinning in business territory${cfg.lockDestinationInvalid === true ? " (non-boolean lockDestination)" : ""}` };
    }
    try {
      const registry = await loadExportLinesRegistry(discovery.root, io);
      if (!registry.lines.some((l) => l.id === cfg.destName)) {
        return { mode: "business", dest: null, error: `line ${line.id} claims undeclared export line '${cfg.destName}' in ${EXPORT_LINES_REGISTRY}` };
      }
    } catch (error) {
      return { mode: "business", dest: null, error: `cannot load export-line registry for line ${line.id}: ${String(error)}` };
    }
    const evaluation = await evaluateExportLines(discovery.root, io);
    if (evaluation.status === "fail") {
      const first = evaluation.diagnostics.find((d) => d.severity === "error");
      return { mode: "business", dest: null, error: `export topology is invalid for line ${line.id}: ${first?.ruleId ?? "BIZ-EXPORTS"} — ${first?.message ?? "see business.validate"}` };
    }
    const zoneRoot = path.resolve(discovery.root, manifest.exportsDir);
    const dest = path.resolve(zoneRoot, cfg.destName);
    const relative = path.relative(zoneRoot, dest);
    if (relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      return { mode: "business", dest: null, error: `line ${line.id} resolves outside the declared business export zone` };
    }
    return { mode: "business", dest };
  }
  return { mode: "legacy", dest: path.resolve(path.dirname(primary), cfg.destBase ?? "packages", cfg.destName) };
}

/** Legacy helper retained for callers/tests that need only the path or null. */
export async function resolveExtractDest(primary: string, io: WorkspaceIO, line: ReleaseLine): Promise<string | null> {
  return (await resolveExportDestination(primary, io, line)).dest;
}

export function businessRootFor(start: string): string | null {
  const discovery = businessDiscoverySync(start);
  return discovery.root === null ? null : physicalPath(discovery.root);
}

export type { BusinessExportLine };
