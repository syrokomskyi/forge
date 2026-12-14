/*
<MODULE_CONTRACT>
<purpose>RFC-0043 lifecycle handlers — project/business creation, managed-product creation, adoption, extraction, preflight safety, physical moves, metadata, roster updates, and operation journaling.</purpose>
<non-goals>
  <item>No Warpgogol-specific migration behavior — these are generic future-business lifecycle commands.</item>
  <item>No backward-compatible forge.create command surface — reusable scaffolding is internal only.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>Managed products reuse scaffolding as an implementation detail, then have product-local runtime authority stripped and their role-specific instructions regenerated.</item>
  <item>Adoption refuses uncertain repository state before moving; interruption leaves a journal rather than silent partial registration.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-0043: retrofit governance provenance for the business-control-plane implementation surface</item>
</CHANGE_SUMMARY>
</MODULE_CONTRACT>
*/

import { cp, lstat, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../types.ts";
import { runCreate, type CreateOptions } from "../onboarding/create.ts";
import { writeFileAtomic } from "../utils/fs-atomic.ts";
import { resolveSpawnPlan } from "../utils/spawn.ts";
import {
  assertProductId,
  loadBusinessManifest,
  loadBusinessRoster,
  removeRosterProduct,
  resolveInside,
  rosterPathFor,
  upsertRosterProduct,
  writeRepositoryBusinessBlock,
  writeTextIfChanged,
} from "./manifest.ts";
import { businessDiscoverySync } from "./runtime.ts";
import {
  startBusinessOperation,
  advanceBusinessOperation,
  completeBusinessOperation,
  failBusinessOperation,
  listBusinessOperations,
} from "./operation-journal.ts";
import type { BusinessCommandResult, BusinessOperation } from "./types.ts";

const execFileAsync = promisify(execFile);

function pass<T>(result: T): BusinessCommandResult<T> {
  return { status: "pass", diagnostics: [], result };
}

function refuse<T = never>(ruleId: string, message: string, fixHint: string): BusinessCommandResult<T> {
  return {
    status: "fail",
    diagnostics: [{ ruleId, severity: "error", message, fixHint }],
  };
}

function envelope<T>(
  command: string,
  outcome: BusinessCommandResult<T>,
  successSummary: string,
): ForgeCommandResult<BusinessCommandResult<T>> {
  const failure = outcome.diagnostics.find((d) => d.severity === "error");
  return {
    data: outcome,
    exitCode: failure ? 1 : 0,
    summary: failure ? `${command}: refused — ${failure.ruleId} ${failure.message}` : successSummary,
    nextSteps: failure ? [{ action: failure.fixHint ?? "fix the refusal and retry", kind: "required" }] : [],
  };
}

function flagString(input: ForgeCommandInput, name: string): string | null {
  const value = input.flags[name];
  return typeof value === "string" && value !== "" ? value : null;
}

function childContext(context: ForgeRuntimeContext, workspaceRoot: string): ForgeRuntimeContext {
  return { ...context, workspaceRoot };
}

async function git(args: string[], cwd: string): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  try {
    const result = await execFileAsync("git", args, { cwd, timeout: 15_000 });
    return { stdout: result.stdout, stderr: result.stderr, exitCode: 0 };
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", exitCode: e.code ?? 1 };
  }
}

async function ensureGitRepository(root: string): Promise<void> {
  if (existsSync(path.join(root, ".git"))) return;
  const result = await git(["init", "--initial-branch=main"], root);
  if (result.exitCode !== 0) throw new Error(`git init failed: ${result.stderr.trim()}`);
}

async function directoryEntrySet(root: string): Promise<Set<string>> {
  if (!existsSync(root)) return new Set();
  return new Set(await readdir(root));
}

async function rollbackNewEntries(root: string, initialEntries: Set<string>): Promise<string[]> {
  const removed: string[] = [];
  if (!existsSync(root)) return removed;
  for (const entry of await readdir(root)) {
    if (initialEntries.has(entry)) continue;
    const target = path.join(root, entry);
    await rm(target, { recursive: true, force: true });
    removed.push(target);
  }
  return removed;
}

async function readPackageJson(root: string): Promise<Record<string, unknown> | null> {
  const filePath = path.join(root, "package.json");
  if (!existsSync(filePath)) return null;
  return JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>;
}

async function writePackageJson(root: string, pkg: Record<string, unknown>): Promise<void> {
  await writeFileAtomic(path.join(root, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
}

function removeForgeDependency(pkg: Record<string, unknown>): boolean {
  let changed = false;
  for (const key of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    const deps = pkg[key];
    if (typeof deps === "object" && deps !== null && "@warpgogol/forge" in (deps as Record<string, unknown>)) {
      delete (deps as Record<string, unknown>)["@warpgogol/forge"];
      changed = true;
    }
  }
  return changed;
}

function addForgeDependency(pkg: Record<string, unknown>, version: string): void {
  const devDeps = typeof pkg["devDependencies"] === "object" && pkg["devDependencies"] !== null
    ? { ...(pkg["devDependencies"] as Record<string, unknown>) }
    : {};
  devDeps["@warpgogol/forge"] = version;
  pkg["devDependencies"] = devDeps;
}

async function stripProductRuntime(productRoot: string): Promise<void> {
  const pkg = await readPackageJson(productRoot);
  if (pkg && removeForgeDependency(pkg)) await writePackageJson(productRoot, pkg);
  await rm(path.join(productRoot, "node_modules", "@warpgogol", "forge"), { recursive: true, force: true });
  await rm(path.join(productRoot, "node_modules", ".bin", "forge"), { force: true });
  await rm(path.join(productRoot, "hooks"), { recursive: true, force: true });
  await rm(path.join(productRoot, ".agents", "skills"), { recursive: true, force: true });
}

export function managedProductInstructions(id: string, businessRoot: string): string {
  return `# Managed product: ${id}\n\nThis repository is a Forge managed product. It does not host the authoritative Forge runtime.\n\nStop and ask the operator to open the business folder. The business root is recorded as \`${businessRoot}\`; run Forge commands from that root with \`--product ${id}\`.\n\nUse one session for one coherent product workstream by default. Make multiple atomic commits in that session and integrate when the workstream is complete; open another session for a genuinely separate workstream. The business control plane itself uses direct mode.\n\nDo not install \`@warpgogol/forge\` in this product, do not run a product-local Forge binary, and do not treat product-local hooks or shell strings as governance authority.\n`;
}

export function standaloneProjectInstructions(): string {
  return `# Standalone Forge project\n\nThis repository is a standalone Forge project. It hosts its own npm-installed Forge runtime and uses session mode.\n`;
}

async function writeManagedProductMetadata(productRoot: string, id: string, profile: string, businessRoot: string): Promise<void> {
  await writeRepositoryBusinessBlock(productRoot, {
    schema: "forge/managed-product@1",
    role: "managed-product",
    mode: "session",
    id,
    profile,
    businessRoot,
    generatedAt: new Date().toISOString(),
  });
  await writeTextIfChanged(path.join(productRoot, "AGENTS.md"), managedProductInstructions(id, businessRoot));
}

async function writeStandaloneMetadata(productRoot: string, provenance?: { businessRoot?: string; extractedAt?: string }): Promise<void> {
  await writeRepositoryBusinessBlock(productRoot, {
    schema: "forge/standalone-project@1",
    role: "standalone-project",
    mode: "session",
    generatedAt: new Date().toISOString(),
    ...(provenance ? { provenance } : {}),
  });
  await writeTextIfChanged(path.join(productRoot, "AGENTS.md"), standaloneProjectInstructions());
}

async function scaffoldWithCreate(
  targetRoot: string,
  profile: string,
  name: string,
  context: ForgeRuntimeContext,
  flow: boolean,
  createOptions: CreateOptions = {},
): Promise<{ ok: boolean; errors: string[] }> {
  await mkdir(targetRoot, { recursive: true });
  const result = await runCreate(
    {
      argv: [],
      flags: {
        "in-place": true,
        profile,
        name,
        ...(flow ? {} : { "no-flow": true }),
      },
    },
    childContext(context, targetRoot),
    createOptions,
  );
  return { ok: (result.exitCode ?? 1) === 0, errors: result.data?.errors ?? [] };
}

async function createManagedProductInternal(
  businessRoot: string,
  id: string,
  profile: string,
  context: ForgeRuntimeContext,
  operation?: BusinessOperation,
): Promise<BusinessCommandResult<{ productRoot: string }>> {
  let productRoot: string | null = null;
  try {
    assertProductId(id);
    const manifest = await loadBusinessManifest(businessRoot);
    if (!manifest) return refuse("BIZ-CREATE-01", `${businessRoot} is not a business control plane`, "run business.create first");
    const roster = await loadBusinessRoster(businessRoot);
    if (roster.products.some((p) => p.id === id)) {
      return refuse("BIZ-CREATE-02", `product '${id}' is already registered`, "choose a new product id");
    }
    productRoot = resolveInside(businessRoot, path.join(manifest.productsDir, id));
    if (existsSync(productRoot) && (await readdir(productRoot)).length > 0) {
      return refuse("BIZ-CREATE-03", `target product directory is not empty: ${productRoot}`, "remove the directory or choose another id");
    }
    const scaffold = await scaffoldWithCreate(productRoot, profile, id, context, false, {
      omitForgeRuntimeDependency: true,
    });
    if (!scaffold.ok) {
      await rm(productRoot, { recursive: true, force: true }).catch(() => undefined);
      return refuse("BIZ-CREATE-04", `product scaffold failed: ${scaffold.errors.join("; ")}`, "fix the scaffold input and retry");
    }
    await stripProductRuntime(productRoot);
    await writeManagedProductMetadata(productRoot, id, profile, businessRoot);
    await ensureGitRepository(productRoot);
    await upsertRosterProduct(businessRoot, {
      id,
      path: path.posix.join(manifest.productsDir, id),
      remote: null,
      profile,
      status: "active",
    });
    if (operation) await advanceBusinessOperation(operation, "product-registered");
    return pass({ productRoot });
  } catch (error) {
    // Registration is the atomic boundary. If creation failed before a successful
    // roster write, remove the product tree this operation materialized. A
    // pre-existing non-empty target never reaches this branch because preflight
    // refuses it above.
    if (productRoot) await rm(productRoot, { recursive: true, force: true }).catch(() => undefined);
    return refuse("BIZ-CREATE-05", error instanceof Error ? error.message : String(error), "inspect the operation journal and retry");
  }
}

export async function runProjectCreate(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<BusinessCommandResult<{ projectRoot: string }>>> {
  const root = path.resolve(context.workspaceRoot);
  if (!context.dryRun) await ensureGitRepository(root);
  const initialEntries = context.dryRun ? new Set<string>() : await directoryEntrySet(root);
  const operation = context.dryRun
    ? null
    : await startBusinessOperation({ command: "project.create", businessRoot: root });
  try {
    const profile = flagString(input, "profile");
    if (!profile) throw new Error("--profile is required");
    if (context.dryRun) {
      return envelope("project.create", pass({ projectRoot: root }), `project.create: dry-run — would create standalone project in ${root}`);
    }
    await advanceBusinessOperation(operation!, "preflighted");
    const scaffold = await scaffoldWithCreate(root, profile, path.basename(root), context, input.flags["flow"] === true);
    if (!scaffold.ok) throw new Error(scaffold.errors.join("; "));
    await writeStandaloneMetadata(root);
    await ensureGitRepository(root);
    await completeBusinessOperation(operation!);
    return envelope("project.create", pass({ projectRoot: root }), `project.create: created standalone project in ${root}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (operation) {
      const removed = await rollbackNewEntries(root, initialEntries);
      await failBusinessOperation(operation, `${message}; rollback removed ${removed.length} created entr${removed.length === 1 ? "y" : "ies"}`);
    }
    return envelope("project.create", refuse("BIZ-PROJECT-CREATE-01", message, "fix the input and retry project.create"), "unused");
  }
}

export async function runBusinessCreate(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<BusinessCommandResult<{ businessRoot: string; productRoot: string }>>> {
  const root = path.resolve(context.workspaceRoot);
  const firstProduct = flagString(input, "first-product");
  const profile = flagString(input, "profile");
  if (!firstProduct || !profile) {
    return envelope("business.create", refuse("BIZ-CREATE-00", "--first-product and --profile are required", "pass both flags"), "unused");
  }
  if (!context.dryRun) await ensureGitRepository(root);
  const initialEntries = context.dryRun ? new Set<string>() : await directoryEntrySet(root);
  const operation = context.dryRun
    ? null
    : await startBusinessOperation({ command: "business.create", businessRoot: root, productId: firstProduct });
  try {
    assertProductId(firstProduct);
    if (context.dryRun) {
      return envelope("business.create", pass({ businessRoot: root, productRoot: path.join(root, "products", firstProduct) }), `business.create: dry-run — would create control plane and product ${firstProduct}`);
    }
    await advanceBusinessOperation(operation!, "preflighted");
    const scaffold = await scaffoldWithCreate(root, "forge-shell", path.basename(root), context, false);
    if (!scaffold.ok) throw new Error(scaffold.errors.join("; "));
    await ensureGitRepository(root);
    const forgePackage = context.forgeRoot ? await readPackageJson(context.forgeRoot) : null;
    const version = typeof forgePackage?.["version"] === "string" ? (forgePackage["version"] as string) : "0.0.0";
    await writeRepositoryBusinessBlock(root, {
      schema: "forge/business@1",
      role: "business-control-plane",
      mode: "direct",
      forgeVersion: version,
      productsDir: "products",
      roster: "system/products.yaml",
    });
    await mkdir(path.join(root, "system"), { recursive: true });
    if (!existsSync(rosterPathFor(root))) {
      await writeFileAtomic(rosterPathFor(root), stringifyYaml({ schema: "forge/business-roster@1", products: [] }));
    }
    await advanceBusinessOperation(operation!, "root-created");
    const created = await createManagedProductInternal(root, firstProduct, profile, context, operation!);
    if (created.status === "fail") throw new Error(created.diagnostics[0]?.message ?? "product creation failed");
    await completeBusinessOperation(operation!);
    return envelope(
      "business.create",
      pass({ businessRoot: root, productRoot: created.result!.productRoot }),
      `business.create: created control plane in ${root} with product ${firstProduct}`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (operation) {
      const removed = await rollbackNewEntries(root, initialEntries);
      await failBusinessOperation(operation, `${message}; rollback removed ${removed.length} created entr${removed.length === 1 ? "y" : "ies"}`);
    }
    return envelope("business.create", refuse("BIZ-BUSINESS-CREATE-01", message, "inspect .git/forge/business-operations and retry"), "unused");
  }
}

export async function runBusinessProjectCreate(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<BusinessCommandResult<{ productRoot: string }>>> {
  const id = flagString(input, "id");
  const profile = flagString(input, "profile");
  if (!id || !profile) {
    return envelope("business.project.create", refuse("BIZ-CREATE-00", "--id and --profile are required", "pass both flags"), "unused");
  }
const lifecycleDiscovery = businessDiscoverySync(context.workspaceRoot);
  if (lifecycleDiscovery.uncertain) {
    return envelope("business.project.create", refuse("BIZ-TARGET-07", "business discovery is uncertain here — malformed declaration evidence means lifecycle mutation would stand on unproven topology, so it refuses", "repair the malformed business declaration surface so discovery can prove the topology, then re-run the command"), "unused");
  }
  const businessRoot = lifecycleDiscovery.root;
  if (!businessRoot) {
    return envelope("business.project.create", refuse("BIZ-ROOT-01", "not inside a business control plane", "run from the business root"), "unused");
  }
  if (context.dryRun) {
    return envelope("business.project.create", pass({ productRoot: path.join(businessRoot, "products", id) }), `business.project.create: dry-run — would create ${id}`);
  }
  const operation = await startBusinessOperation({ command: "business.project.create", businessRoot, productId: id });
  const created = await createManagedProductInternal(businessRoot, id, profile, context, operation);
  if (created.status === "pass") await completeBusinessOperation(operation);
  else await failBusinessOperation(operation, created.diagnostics[0]?.message ?? "product creation failed");
  return envelope("business.project.create", created, `business.project.create: created product ${id}`);
}

async function commonGitDir(repoRoot: string): Promise<string | null> {
  const dotGit = path.join(repoRoot, ".git");
  if (!existsSync(dotGit)) return null;
  const stat = await import("node:fs/promises").then((fs) => fs.stat(dotGit));
  if (stat.isDirectory()) return dotGit;
  const text = await readFile(dotGit, "utf8");
  const match = /^gitdir:\s*(.+)$/m.exec(text);
  return match ? path.resolve(repoRoot, match[1]!.trim()) : null;
}

async function readSourceProfileAndRemote(source: string): Promise<{ profile: string; remote: string | null }> {
  let profile = "forge-shell";
  try {
    const raw = parseYaml(await readFile(path.join(source, "forge.yaml"), "utf8")) as Record<string, unknown> | null;
    if (typeof raw?.["profile"] === "string") profile = raw["profile"];
  } catch {
    // adoption keeps the generic default when the source does not declare one
  }
  const remoteResult = await git(["config", "--get", "remote.origin.url"], source);
  const remote = remoteResult.exitCode === 0 && remoteResult.stdout.trim() !== "" ? remoteResult.stdout.trim() : null;
  return { profile, remote };
}

async function adoptionPreflight(source: string): Promise<string | null> {
  if (!existsSync(source)) return `source path does not exist: ${source}`;
  const sourceStat = await lstat(source);
  if (sourceStat.isSymbolicLink()) return `source path is a symlink: ${source}`;
  if (existsSync(path.join(source, ".gitmodules"))) return "source repository has nested git submodules; move or remove them before adoption";
  const gitDir = await commonGitDir(source);
  if (!gitDir) return `source is not a git repository: ${source}`;
  const registry = path.join(gitDir, "forge", "registry.yaml");
  if (existsSync(registry)) {
    const parsed = parseYaml(await readFile(registry, "utf8")) as { branches?: unknown[] } | null;
    if (Array.isArray(parsed?.branches) && parsed.branches.length > 0) {
      return `source has active Forge autosessions in ${registry}`;
    }
  }
  const worktrees = await git(["worktree", "list", "--porcelain"], source);
  if (worktrees.exitCode !== 0) return `cannot inspect git worktrees: ${worktrees.stderr.trim()}`;
  const worktreeCount = worktrees.stdout.split("\n").filter((line) => line.startsWith("worktree ")).length;
  if (worktreeCount > 1) return `source has ${worktreeCount} linked worktrees`;
  const status = await git(["status", "--porcelain"], source);
  if (status.exitCode !== 0) return `cannot inspect git status: ${status.stderr.trim()}`;
  if (status.stdout.trim() !== "") return "source repository has unresolved dirty or untracked state";
  return null;
}

async function moveDirectory(source: string, target: string): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  try {
    await rename(source, target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EXDEV") throw error;
    await cp(source, target, { recursive: true });
    await rm(source, { recursive: true, force: true });
  }
}

async function matchingIncompleteOperation(
  businessRoot: string,
  command: BusinessOperation["command"],
  productId: string,
): Promise<BusinessOperation | null> {
  const operations = await listBusinessOperations(businessRoot);
  return operations.find((operation) =>
    operation.command === command &&
    operation.productId === productId &&
    operation.phase !== "completed" &&
    operation.phase !== "failed"
  ) ?? null;
}

export async function runBusinessProjectAdopt(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<BusinessCommandResult<{ productRoot: string }>>> {
  const id = flagString(input, "id");
  const from = flagString(input, "from");
  if (!id || !from) {
    return envelope("business.project.adopt", refuse("BIZ-ADOPT-00", "--id and --from are required", "pass both flags"), "unused");
  }
const lifecycleDiscovery = businessDiscoverySync(context.workspaceRoot);
  if (lifecycleDiscovery.uncertain) {
    return envelope("business.project.adopt", refuse("BIZ-TARGET-07", "business discovery is uncertain here — malformed declaration evidence means lifecycle mutation would stand on unproven topology, so it refuses", "repair the malformed business declaration surface so discovery can prove the topology, then re-run the command"), "unused");
  }
  const businessRoot = lifecycleDiscovery.root;
  if (!businessRoot) {
    return envelope("business.project.adopt", refuse("BIZ-ROOT-01", "not inside a business control plane", "run from the business root"), "unused");
  }
  const source = path.resolve(context.workspaceRoot, from);
  const target = path.join(businessRoot, "products", id);
  if (context.dryRun) {
    return envelope("business.project.adopt", pass({ productRoot: target }), `business.project.adopt: dry-run — would move ${source} to ${target}`);
  }
  const prior = await matchingIncompleteOperation(businessRoot, "business.project.adopt", id);
  if (prior && (prior.sourcePath !== source || prior.targetPath !== target)) {
    return envelope(
      "business.project.adopt",
      refuse("BIZ-OP-01", `an interrupted adoption journal for '${id}' names different paths`, "inspect .git/forge/business-operations and resolve that operation first"),
      "unused",
    );
  }
  const operation = prior ?? await startBusinessOperation({ command: "business.project.adopt", businessRoot, productId: id, sourcePath: source, targetPath: target });
  try {
    assertProductId(id);
    const resumeAfterMove = ["source-moved", "product-registered"].includes(operation.phase) && existsSync(target) && !existsSync(source);
    if (!resumeAfterMove) {
      const refusal = await adoptionPreflight(source);
      if (refusal) {
        await failBusinessOperation(operation, refusal);
        return envelope("business.project.adopt", refuse("BIZ-ADOPT-01", refusal, "close sessions/worktrees and commit or remove dirty state before adoption"), "unused");
      }
      if (existsSync(target)) {
        throw new Error(`target product path already exists: ${target}`);
      }
      await advanceBusinessOperation(operation, "preflighted");
      await moveDirectory(source, target);
      await advanceBusinessOperation(operation, "source-moved", { movedPaths: [{ from: source, to: target }] });
    }
    const { profile, remote } = await readSourceProfileAndRemote(target);
    await stripProductRuntime(target);
    await writeManagedProductMetadata(target, id, profile, businessRoot);
    await upsertRosterProduct(businessRoot, { id, path: path.posix.join("products", id), remote, profile, status: "active" });
    await advanceBusinessOperation(operation, "product-registered");
    await completeBusinessOperation(operation);
    return envelope("business.project.adopt", pass({ productRoot: target }), `business.project.adopt: adopted ${id} into ${target}${prior ? " (resumed)" : ""}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await failBusinessOperation(operation, message);
    return envelope("business.project.adopt", refuse("BIZ-ADOPT-02", message, "inspect .forge/business-operations before retrying"), "unused");
  }
}

async function installStandaloneRuntime(productRoot: string): Promise<void> {
  const pkg = await readPackageJson(productRoot);
  const packageManager = typeof pkg?.["packageManager"] === "string" ? (pkg["packageManager"] as string) : "pnpm";
  const pm = packageManager.split("@")[0] || "pnpm";
  const args = pm === "pnpm"
    ? ["install", "--ignore-scripts", "--prefer-offline"]
    : pm === "npm"
      ? ["install", "--ignore-scripts", "--prefer-offline"]
      : ["install", "--ignore-scripts"];
  try {
    const plan = resolveSpawnPlan(pm, args);
    await execFileAsync(plan.command, plan.args, {
      cwd: productRoot,
      timeout: 120_000,
      windowsVerbatimArguments: plan.verbatim,
    });
  } catch (error) {
    const e = error as { stderr?: string; message?: string };
    const detail = (e.stderr ?? e.message ?? "unknown install failure").trim();
    throw new Error(`standalone runtime install failed: ${detail || "unknown install failure"}`);
  }
}

export async function runBusinessProjectExtract(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<BusinessCommandResult<{ projectRoot: string }>>> {
  const id = flagString(input, "id");
  const to = flagString(input, "to");
  if (!id || !to) {
    return envelope("business.project.extract", refuse("BIZ-EXTRACT-00", "--id and --to are required", "pass both flags"), "unused");
  }
const lifecycleDiscovery = businessDiscoverySync(context.workspaceRoot);
  if (lifecycleDiscovery.uncertain) {
    return envelope("business.project.extract", refuse("BIZ-TARGET-07", "business discovery is uncertain here — malformed declaration evidence means lifecycle mutation would stand on unproven topology, so it refuses", "repair the malformed business declaration surface so discovery can prove the topology, then re-run the command"), "unused");
  }
  const businessRoot = lifecycleDiscovery.root;
  if (!businessRoot) {
    return envelope("business.project.extract", refuse("BIZ-ROOT-01", "not inside a business control plane", "run from the business root"), "unused");
  }
  const source = path.join(businessRoot, "products", id);
  const target = path.resolve(context.workspaceRoot, to);
  if (context.dryRun) {
    return envelope("business.project.extract", pass({ projectRoot: target }), `business.project.extract: dry-run — would move ${source} to ${target}`);
  }
  const prior = await matchingIncompleteOperation(businessRoot, "business.project.extract", id);
  if (prior && (prior.sourcePath !== source || prior.targetPath !== target)) {
    return envelope(
      "business.project.extract",
      refuse("BIZ-OP-01", `an interrupted extraction journal for '${id}' names different paths`, "inspect .git/forge/business-operations and resolve that operation first"),
      "unused",
    );
  }
  const operation = prior ?? await startBusinessOperation({ command: "business.project.extract", businessRoot, productId: id, sourcePath: source, targetPath: target });
  try {
    const resumeAfterMove = ["source-moved", "standalone-restored"].includes(operation.phase) && existsSync(target) && !existsSync(source);
    if (!resumeAfterMove) {
      const roster = await loadBusinessRoster(businessRoot);
      const entry = roster.products.find((p) => p.id === id);
      if (!entry) throw new Error(`product '${id}' is not registered`);
      if (!existsSync(source)) throw new Error(`registered product is missing on disk: ${source}`);
      if (existsSync(target)) throw new Error(`extraction target already exists: ${target}`);
      if (target.startsWith(path.resolve(businessRoot) + path.sep)) throw new Error("extraction target must be outside the business root");
      await advanceBusinessOperation(operation, "preflighted");
      await moveDirectory(source, target);
      await advanceBusinessOperation(operation, "source-moved", { movedPaths: [{ from: source, to: target }] });
    }
    await removeRosterProduct(businessRoot, id);
    const pkg = await readPackageJson(target);
    if (pkg) {
      const forgePackage = await readPackageJson(path.join(context.forgeRoot ?? path.join(businessRoot, "packages", "forge"), "package.json"));
      addForgeDependency(pkg, `^${typeof forgePackage?.["version"] === "string" ? forgePackage["version"] : "10.0.0"}`);
      await writePackageJson(target, pkg);
    }
    await writeStandaloneMetadata(target, { businessRoot, extractedAt: new Date().toISOString() });
    await installStandaloneRuntime(target);
    await advanceBusinessOperation(operation, "standalone-restored");
    await completeBusinessOperation(operation);
    return envelope("business.project.extract", pass({ projectRoot: target }), `business.project.extract: extracted ${id} to ${target}${prior ? " (resumed)" : ""}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await failBusinessOperation(operation, message);
    return envelope("business.project.extract", refuse("BIZ-EXTRACT-01", message, "inspect .forge/business-operations before retrying"), "unused");
  }
}
