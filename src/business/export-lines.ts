/*
<MODULE_CONTRACT>
<purpose>RFC-0047 export-line registry loading, bounded live/frozen derivation, physical-zone classification, and business-aware publication destination resolution.</purpose>
<non-goals>
  <item>No physical migration, mirror mutation, network access, or stored lifecycle state.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0047: implement export-line contracts, derivation, and destination resolution</item>
</CHANGE_SUMMARY>
*/

import { execFile } from "node:child_process";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { parse as parseYaml } from "yaml";

import type { Diagnostic, WorkspaceIO } from "../types.ts";
import { discoverReleaseLines, type ReleaseLine } from "../../os/flow/release-lines.ts";
import { loadBusinessManifest, loadBusinessRoster } from "./manifest.ts";
import { businessDiscoverySync, physicalPath } from "./runtime.ts";
import { businessExportLinesSchema, type BusinessExportLine, type BusinessExportLines } from "./types.ts";

const execFileAsync = promisify(execFile);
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

export async function loadExportLinesRegistry(root: string): Promise<BusinessExportLines> {
  const file = path.join(root, EXPORT_LINES_REGISTRY);
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    throw new Error(`missing export-line registry at ${EXPORT_LINES_REGISTRY}`);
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
  lockDestination?: boolean;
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
    lockDestination: o["lockDestination"] === true,
  };
}

async function validExportRepo(dir: string): Promise<boolean> {
  try {
    const gitStat = await lstat(path.join(dir, ".git"));
    if (!gitStat.isDirectory()) return false;
    const probe = await execFileAsync("git", ["-C", dir, "rev-parse", "--is-inside-work-tree"]);
    return probe.stdout.trim() === "true";
  } catch {
    return false;
  }
}

async function physicalStates(root: string, exportsDir: string, registry: BusinessExportLines): Promise<{ states: Map<string, ExportPhysicalState>; diagnostics: ExportDiagnostic[] }> {
  const zone = path.join(root, exportsDir);
  const declared = new Set(registry.lines.map((l) => l.id));
  const states = new Map<string, ExportPhysicalState>(registry.lines.map((l) => [l.id, "absent"]));
  const diagnostics: ExportDiagnostic[] = [];
  let entries;
  try {
    entries = await readdir(zone, { withFileTypes: true });
  } catch {
    return { states, diagnostics };
  }
  for (const entry of entries) {
    const dir = path.join(zone, entry.name);
    if (!declared.has(entry.name)) {
      diagnostics.push(diag("BIZ-EXPORTS-04", `physical export-zone entry '${entry.name}' is undeclared in ${EXPORT_LINES_REGISTRY}`, entry.name));
      continue;
    }
    let valid = false;
    if (entry.isDirectory() && !(await lstat(dir)).isSymbolicLink()) valid = await validExportRepo(dir);
    states.set(entry.name, valid ? "present-git-repo" : "present-invalid");
    if (!valid) diagnostics.push(diag("BIZ-EXPORTS-05", `physical export-zone entry '${entry.name}' is not an independent git repository`, entry.name));
  }
  return { states, diagnostics };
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
  const manifest = await loadBusinessManifest(root);
  const exportsDir = manifest?.exportsDir ?? "exports";
  let registry: BusinessExportLines;
  try {
    registry = await loadExportLinesRegistry(root);
  } catch (error) {
    diagnostics.push(diag("BIZ-EXPORTS-01", String(error)));
    registry = { schema: "forge/business-export-lines@1", lines: [] };
  }
  const roster = await loadBusinessRoster(root);
  const claimants: Array<ExportClaimant & { lineId: string }> = [];
  const invalidClaims: ExportDiagnostic[] = [];
  for (const product of roster.products.filter((p) => p.status === "active")) {
    const productRoot = path.resolve(root, product.path);
    const discovered = await discoverReleaseLines(productRoot, io);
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
      if (!cfg.destName || cfg.projectDir !== projectDir) {
        invalidClaims.push(diag("BIZ-EXPORTS-06", `active extraction config at ${product.id}/${projectDir} lacks a valid destName/projectDir`));
        continue;
      }
      if (cfg.destBase !== undefined || cfg.lockDestination === true) {
        invalidClaims.push(diag("BIZ-EXPORTS-07", `active business extraction config at ${product.id}/${projectDir} declares legacy destination pinning`, cfg.destName));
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
        eligible: !identityMismatch && cfg.destBase === undefined && cfg.lockDestination !== true,
        lineId: registryLine.id,
      });
    }
  }
  diagnostics.push(...invalidClaims);
  const physical = await physicalStates(root, exportsDir, registry);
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
  if (!(await io.exists(configPath))) return { mode: "legacy", dest: null };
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
    const manifest = await loadBusinessManifest(discovery.root);
    if (!manifest?.exportsDir) {
      return { mode: "business", dest: null, error: `business manifest lacks exportsDir; declare 'exportsDir: exports' before publishing line ${line.id}` };
    }
    if (cfg.destBase !== undefined || cfg.lockDestination === true) {
      return { mode: "business", dest: null, error: `line ${line.id} declares legacy destination pinning in business territory` };
    }
    try {
      const registry = await loadExportLinesRegistry(discovery.root);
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
    return { mode: "business", dest: path.resolve(discovery.root, manifest.exportsDir, cfg.destName) };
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
