/*
<MODULE_CONTRACT>
<purpose>Immutable base-built trusted-seed cache for RFC-0076 authoring sessions: derive a content/environment key, materialize the integration base as committed bytes, install and build it in a private staging directory, validate provenance, and publish it by atomic rename.</purpose>
<non-goals>
  <item>No lane classification or integration orchestration — handlers own session policy.</item>
  <item>No mutable worktree or mutable dependency-install reuse; the only reusable output is a provenance-validated immutable cache entry.</item>
  <item>No claim of resistance against a malicious same-user process; this is a machine-local workflow and integrity control.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>Base content is materialized through the shared byte-faithful committed-tree export, not git archive/tar, so export attributes and ambient executables cannot rewrite authority bytes.</item>
  <item>Git object reads use a scrubbed verifier environment plus per-object re-hashing without the RFC verifier continuous flux watch: cache construction itself writes under the common gitdir, and concurrent same-user malicious writers are outside the RFC-0076 local threat model.</item>
  <item>The cache key binds base sha, source tree, lockfile, authority manifest, Node/pnpm versions, platform, and architecture; provenance carries the same inputs for post-publication validation.</item>
  <item>Only the packages/forge/dist artifact tree and small dependency-store metadata are re-hashed on resolution; whole node_modules content hashing would violate the cache-hit cost budget and is outside the stated same-user threat model.</item>
  <item>Construction is serialized per cache key with withFlowLock; final entries publish only by rename within the authority cache directory.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-0076: initial immutable base-authority resolver, provenance schema, per-key locking, atomic publication, validation, and rebuild behavior</item>
</CHANGE_SUMMARY>
*/

import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, readlink, rename, rm, writeFile } from "node:fs/promises";
import { arch as osArch, platform as osPlatform } from "node:os";
import { join } from "node:path";

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";

import type { WorkspaceIO } from "../../src/types.ts";
import {
  exportCommittedTree,
  parseCatFileBatchBytes,
  type CommittedTreeGitPort,
} from "../../src/utils/committed-tree-export.ts";
import {
  resolveGitBin,
  spawnCaptured,
  verifierGitEnv,
  verifierSpawn,
} from "../../src/utils/verifier-git.ts";
import { LockTimeoutError, withFlowLock } from "./locks.ts";
import { commonGitDir } from "./registry.ts";

export const BASE_AUTHORITY_SCHEMA = "forge/base-authority@1";
export const AUTHORITY_CACHE_RELATIVE_PATH = "forge/authority";
export const AUTHORITY_PROVENANCE_FILE = "authority-provenance.yaml";
export const AUTHORITY_CLI_RELATIVE_PATH = "packages/forge/dist/bin/cli.js";
export const AUTHORITY_DIST_RELATIVE_PATH = "packages/forge/dist";

export const AUTHORITY_LOCK_WAIT_MS = 15 * 60_000;
export const AUTHORITY_LOCK_STALE_MS = 30 * 60_000;
export const AUTHORITY_LOCK_HEARTBEAT_MS = 5_000;

const GIT_OBJECT_RE = "^(?:[0-9a-f]{40}|[0-9a-f]{64})$";
const SHA256_RE = "^[0-9a-f]{64}$";

export const baseAuthorityProvenanceSchema = z
  .object({
    schema: z.literal(BASE_AUTHORITY_SCHEMA),
    cacheKey: z.string().regex(new RegExp(SHA256_RE)),
    baseSha: z.string().regex(new RegExp(GIT_OBJECT_RE)),
    sourceTreeHash: z.string().regex(new RegExp(GIT_OBJECT_RE)),
    lockfileSha256: z.string().regex(new RegExp(SHA256_RE)),
    manifestSha256: z.string().regex(new RegExp(SHA256_RE)),
    nodeVersion: z.string().min(1),
    pnpmVersion: z.string().min(1),
    platform: z.string().min(1),
    arch: z.string().min(1),
    createdAt: z.string().min(1),
    cliPath: z.literal(AUTHORITY_CLI_RELATIVE_PATH),
    buildArtifactSha256: z.string().regex(new RegExp(SHA256_RE)),
    dependencyStore: z
      .object({
        shape: z.enum(["pnpm-symlinked-store", "missing"]),
        modulesYamlSha256: z.string().regex(new RegExp(SHA256_RE)).nullable(),
        storeDir: z.string().nullable(),
        virtualStoreDir: z.string().nullable(),
      })
      .strict(),
    smoke: z
      .object({
        command: z.string().min(1),
        args: z.array(z.string()),
        exitCode: z.number().int(),
        outputTail: z.string(),
      })
      .strict(),
  })
  .strict();

export type BaseAuthorityProvenance = z.infer<typeof baseAuthorityProvenanceSchema>;

export type BaseAuthorityErrorCode =
  | "FLOW-AUTH-01"
  | "FLOW-AUTH-02"
  | "FLOW-AUTH-03"
  | "FLOW-AUTH-07"
  | "WIN32-FLOW-AUTH-01";

export class BaseAuthorityError extends Error {
  readonly code: BaseAuthorityErrorCode;
  constructor(code: BaseAuthorityErrorCode, message: string) {
    super(message);
    this.name = "BaseAuthorityError";
    this.code = code;
  }
}

export interface BaseAuthorityInputs {
  baseSha: string;
  sourceTreeHash: string;
  lockfileSha256: string;
  manifestSha256: string;
  nodeVersion: string;
  pnpmVersion: string;
  platform: string;
  arch: string;
}

export interface BaseAuthorityCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export interface BaseAuthorityCommands {
  pnpmVersion?(repoRoot: string): Promise<BaseAuthorityCommandResult>;
  install?(workspace: string): Promise<BaseAuthorityCommandResult>;
  build?(workspace: string): Promise<BaseAuthorityCommandResult>;
  smoke?(workspace: string, cliPath: string): Promise<BaseAuthorityCommandResult>;
}

export interface ResolveBaseAuthorityOptions {
  repoRoot: string;
  baseSha: string;
  commonGitDir?: string;
  git?: BaseAuthorityGitPort;
  commands?: BaseAuthorityCommands;
  environment?: Partial<Pick<BaseAuthorityInputs, "nodeVersion" | "pnpmVersion" | "platform" | "arch">>;
  lockWaitMs?: number;
  lockStaleMs?: number;
  exportTree?: (git: CommittedTreeGitPort, sha: string, out: string) => Promise<string | null>;
  now?: () => number;
}

export interface BaseAuthorityResolution {
  state: "built" | "reused";
  cacheHit: boolean;
  cacheKey: string;
  entryPath: string;
  cliPath: string;
  provenancePath: string;
  provenance: BaseAuthorityProvenance;
  inputs: BaseAuthorityInputs;
  resolutionMs: number;
  buildMs: number | null;
  staleLocksBroken: number;
}

export interface BaseAuthorityEntryValidation {
  state: "missing" | "invalid" | "valid";
  reasons: string[];
  provenance: BaseAuthorityProvenance | null;
}

export function authorityCacheRoot(commonGitDir: string): string {
  return join(commonGitDir, AUTHORITY_CACHE_RELATIVE_PATH);
}

function sha256Bytes(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function canonicalKeyInputs(inputs: BaseAuthorityInputs): string {
  return JSON.stringify({
    schema: "forge/base-authority-key@1",
    baseSha: inputs.baseSha,
    sourceTreeHash: inputs.sourceTreeHash,
    lockfileSha256: inputs.lockfileSha256,
    manifestSha256: inputs.manifestSha256,
    nodeVersion: inputs.nodeVersion,
    pnpmVersion: inputs.pnpmVersion,
    platform: inputs.platform,
    arch: inputs.arch,
  });
}

export function deriveAuthorityCacheKey(inputs: BaseAuthorityInputs): string {
  return sha256Bytes(canonicalKeyInputs(inputs));
}

function failOnWin32(platform: string): void {
  if (platform === "win32") {
    throw new BaseAuthorityError(
      "WIN32-FLOW-AUTH-01",
      "wave-1 verdict-bearing base-authority construction is POSIX-only; portable inspection may continue, but this surface refuses on win32 until RFC-0075",
    );
  }
}

async function commandOutput(result: BaseAuthorityCommandResult): Promise<string> {
  return `${result.stdout}\n${result.stderr}`.trim().split("\n").slice(-4).join(" | ");
}

async function defaultPnpmVersion(repoRoot: string): Promise<BaseAuthorityCommandResult> {
  return verifierSpawn("pnpm", ["--version"], { cwd: repoRoot, timeoutMs: 15_000 });
}

async function defaultInstall(workspace: string): Promise<BaseAuthorityCommandResult> {
  return verifierSpawn("pnpm", ["install", "--frozen-lockfile"], {
    cwd: workspace,
    timeoutMs: 10 * 60_000,
  });
}

async function defaultBuild(workspace: string): Promise<BaseAuthorityCommandResult> {
  return verifierSpawn("pnpm", ["-r", "run", "build"], {
    cwd: workspace,
    timeoutMs: 10 * 60_000,
  });
}

async function defaultSmoke(workspace: string, cliPath: string): Promise<BaseAuthorityCommandResult> {
  return verifierSpawn(process.execPath, [cliPath, "--version"], { cwd: workspace, timeoutMs: 15_000 });
}

async function resolvePnpmVersion(
  commands: BaseAuthorityCommands,
  repoRoot: string,
): Promise<string> {
  const run = commands.pnpmVersion ?? defaultPnpmVersion;
  const result = await run(repoRoot);
  if (result.exitCode !== 0) {
    throw new BaseAuthorityError(
      "FLOW-AUTH-02",
      `could not resolve the pnpm version for base-authority provenance: ${await commandOutput(result) || "no output"}`,
    );
  }
  const version = result.stdout.trim().split(/\s+/).at(-1) ?? "";
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
    throw new BaseAuthorityError(
      "FLOW-AUTH-02",
      `pnpm --version did not yield a semantic version for base-authority provenance: ${JSON.stringify(result.stdout.trim())}`,
    );
  }
  return version;
}

/** Byte-faithful git port used by the authority cache. It keeps the
 * executable/environment hygiene of the verifier channel and re-hashes every
 * object payload, but deliberately does not arm the RFC verifier's continuous
 * repository-flux watch: authority construction writes its own machine-local
 * cache under the common gitdir, and the RFC-0076 threat model does not treat
 * a malicious same-user concurrent writer as in scope. Inputs are immutable
 * object ids validated before they reach argv. */
export interface BaseAuthorityGitPort extends CommittedTreeGitPort {
  run(args: string[]): Promise<string | null>;
  runExit: NonNullable<CommittedTreeGitPort["runExit"]>;
  showManyBytes: NonNullable<CommittedTreeGitPort["showManyBytes"]>;
}

export function createBaseAuthorityGitPort(repoRoot: string): BaseAuthorityGitPort {
  const env = verifierGitEnv();
  const capture = async (args: string[], input?: string | Buffer, maxBuffer = 64 * 1024 * 1024) =>
    spawnCaptured(resolveGitBin(), args, {
      cwd: repoRoot,
      env,
      timeoutMs: 60_000,
      maxBuffer,
      ...(input !== undefined ? { input } : {}),
    });
  return {
    run: async (args) => {
      const result = await capture(args);
      return result.exitCode === 0 ? result.stdout.toString("utf8") : null;
    },
    runExit: async (args) => {
      const result = await capture(args);
      if (result.exitCode === -1) return null;
      return { code: result.exitCode, stdout: result.stdout.toString("utf8"), bytes: result.stdout };
    },
    showManyBytes: async (specs) => {
      // This port accepts immutable object names only. Export and input
      // discovery pass object hashes already parsed from ls-tree, so anything
      // else is a caller bug and degrades to a positional unreadable entry.
      const sent = specs.map((spec) => (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(spec) ? spec : null));
      const valid = sent.filter((spec): spec is string => spec !== null);
      if (valid.length === 0) return specs.map(() => null);
      const result = await capture(
        ["cat-file", "--batch"],
        `${valid.join("\n")}\n`,
        128 * 1024 * 1024,
      );
      if (result.exitCode !== 0) return null;
      const parsed = parseCatFileBatchBytes(valid, result.stdout);
      if (parsed === null) return null;
      const out: (Buffer | null)[] = [];
      let index = 0;
      for (const spec of sent) out.push(spec === null ? null : (parsed[index++] ?? null));
      return out;
    },
  };
}

export async function readCommittedFileBytes(
  git: BaseAuthorityGitPort,
  baseSha: string,
  path: string,
): Promise<Buffer | null> {
  const listed = await git.runExit(["ls-tree", "-z", "-l", baseSha, "--", path]);
  if (listed === null || listed.code !== 0 || !listed.bytes) return null;
  const rec = listed.bytes.toString("utf8").split("\0")[0] ?? "";
  if (rec === "") return null;
  const tab = rec.indexOf("\t");
  const meta = tab === -1 ? rec : rec.slice(0, tab);
  const match = /^\d+ blob ([0-9a-f]{40,64})\s+(?:-|\d+)$/.exec(meta);
  if (!match) return null;
  const got = await git.showManyBytes([match[1]!]);
  return got?.[0] ?? null;
}

export async function collectBaseAuthorityInputs(
  git: BaseAuthorityGitPort,
  opts: {
    baseSha: string;
    repoRoot: string;
    commands?: BaseAuthorityCommands;
    environment?: Partial<Pick<BaseAuthorityInputs, "nodeVersion" | "pnpmVersion" | "platform" | "arch">>;
  },
): Promise<BaseAuthorityInputs> {
  if (!new RegExp(GIT_OBJECT_RE).test(opts.baseSha)) {
    throw new BaseAuthorityError("FLOW-AUTH-02", `base sha is malformed: ${opts.baseSha}`);
  }
  const tree = await git.run(["rev-parse", `${opts.baseSha}^{tree}`]);
  const sourceTreeHash = tree?.trim() ?? "";
  if (!new RegExp(GIT_OBJECT_RE).test(sourceTreeHash)) {
    throw new BaseAuthorityError(
      "FLOW-AUTH-02",
      `could not resolve the committed source tree for base ${opts.baseSha}`,
    );
  }
  const lockfile = await readCommittedFileBytes(git, opts.baseSha, "pnpm-lock.yaml");
  if (lockfile === null) {
    throw new BaseAuthorityError(
      "FLOW-AUTH-02",
      `pnpm-lock.yaml is missing or unreadable at integration base ${opts.baseSha}`,
    );
  }
  const manifest = await readCommittedFileBytes(git, opts.baseSha, "forge/authority-surfaces.yaml");
  if (manifest === null) {
    throw new BaseAuthorityError(
      "FLOW-AUTH-01",
      `forge/authority-surfaces.yaml is missing or unreadable at integration base ${opts.baseSha}`,
    );
  }
  const platform = opts.environment?.platform ?? osPlatform();
  failOnWin32(platform);
  return {
    baseSha: opts.baseSha,
    sourceTreeHash,
    lockfileSha256: sha256Bytes(lockfile),
    manifestSha256: sha256Bytes(manifest),
    nodeVersion: opts.environment?.nodeVersion ?? process.version,
    pnpmVersion: opts.environment?.pnpmVersion ?? (await resolvePnpmVersion(opts.commands ?? {}, opts.repoRoot)),
    platform,
    arch: opts.environment?.arch ?? osArch(),
  };
}

export async function hashAuthorityFileTree(root: string): Promise<string> {
  const hash = createHash("sha256");
  const updatePart = (part: string | Buffer): void => {
    const bytes = typeof part === "string" ? Buffer.from(part, "utf8") : part;
    hash.update(Buffer.from(String(bytes.length)));
    hash.update("\0");
    hash.update(bytes);
    hash.update("\0");
  };
  const walk = async (abs: string, rel: string): Promise<void> => {
    const st = await lstat(abs);
    const mode = (st.mode & 0o777).toString(8);
    if (st.isDirectory()) {
      updatePart(`dir\0${rel}\0${mode}`);
      const names = (await readdir(abs)).sort();
      for (const name of names) await walk(join(abs, name), rel === "" ? name : `${rel}/${name}`);
    } else if (st.isSymbolicLink()) {
      updatePart(`symlink\0${rel}\0${mode}\0${await readlink(abs)}`);
    } else if (st.isFile()) {
      updatePart(`file\0${rel}\0${mode}\0${st.size}`);
      updatePart(await readFile(abs));
    } else {
      updatePart(`other\0${rel}\0${mode}`);
    }
  };
  await walk(root, "");
  return hash.digest("hex");
}

async function dependencyStoreProvenance(workspace: string): Promise<BaseAuthorityProvenance["dependencyStore"]> {
  const modulesPath = join(workspace, "node_modules", ".modules.yaml");
  if (!existsSync(modulesPath)) {
    return { shape: "missing", modulesYamlSha256: null, storeDir: null, virtualStoreDir: null };
  }
  const raw = await readFile(modulesPath, "utf8");
  let storeDir: string | null = null;
  let virtualStoreDir: string | null = null;
  try {
    const parsed = parseYaml(raw) as { storeDir?: unknown; virtualStoreDir?: unknown };
    storeDir = typeof parsed?.storeDir === "string" ? parsed.storeDir : null;
    virtualStoreDir = typeof parsed?.virtualStoreDir === "string" ? parsed.virtualStoreDir : null;
  } catch {
    // The hash still proves the exact dependency-store metadata bytes; shape
    // fields stay null when pnpm changes the document format.
  }
  return {
    shape: "pnpm-symlinked-store",
    modulesYamlSha256: sha256Bytes(raw),
    storeDir,
    virtualStoreDir,
  };
}

function parseProvenance(raw: string, provenancePath: string): BaseAuthorityProvenance {
  let doc: unknown;
  try {
    doc = parseYaml(raw);
  } catch (error) {
    throw new BaseAuthorityError(
      "FLOW-AUTH-03",
      `${provenancePath} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const parsed = baseAuthorityProvenanceSchema.safeParse(doc);
  if (!parsed.success) {
    throw new BaseAuthorityError(
      "FLOW-AUTH-03",
      `${provenancePath} fails ${BASE_AUTHORITY_SCHEMA}: ` +
        parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; "),
    );
  }
  return parsed.data;
}

export async function validateBaseAuthorityEntry(
  entryPath: string,
  expected: { cacheKey: string; inputs: BaseAuthorityInputs },
): Promise<BaseAuthorityEntryValidation> {
  if (!existsSync(entryPath)) return { state: "missing", reasons: ["cache entry is absent"], provenance: null };
  const reasons: string[] = [];
  const provenancePath = join(entryPath, AUTHORITY_PROVENANCE_FILE);
  if (!existsSync(provenancePath)) {
    return { state: "invalid", reasons: [`missing ${AUTHORITY_PROVENANCE_FILE}`], provenance: null };
  }
  let provenance: BaseAuthorityProvenance;
  try {
    provenance = parseProvenance(await readFile(provenancePath, "utf8"), provenancePath);
  } catch (error) {
    return {
      state: "invalid",
      reasons: [error instanceof Error ? error.message : String(error)],
      provenance: null,
    };
  }
  const expectedPairs: Array<[string, string, string]> = [
    ["cacheKey", provenance.cacheKey, expected.cacheKey],
    ["baseSha", provenance.baseSha, expected.inputs.baseSha],
    ["sourceTreeHash", provenance.sourceTreeHash, expected.inputs.sourceTreeHash],
    ["lockfileSha256", provenance.lockfileSha256, expected.inputs.lockfileSha256],
    ["manifestSha256", provenance.manifestSha256, expected.inputs.manifestSha256],
    ["nodeVersion", provenance.nodeVersion, expected.inputs.nodeVersion],
    ["pnpmVersion", provenance.pnpmVersion, expected.inputs.pnpmVersion],
    ["platform", provenance.platform, expected.inputs.platform],
    ["arch", provenance.arch, expected.inputs.arch],
  ];
  for (const [field, actual, wanted] of expectedPairs) {
    if (actual !== wanted) reasons.push(`provenance ${field} mismatch: ${actual} != ${wanted}`);
  }
  const cliPath = join(entryPath, AUTHORITY_CLI_RELATIVE_PATH);
  if (!existsSync(cliPath)) reasons.push(`missing authority CLI ${AUTHORITY_CLI_RELATIVE_PATH}`);
  const distPath = join(entryPath, AUTHORITY_DIST_RELATIVE_PATH);
  if (!existsSync(distPath)) {
    reasons.push(`missing build artifact directory ${AUTHORITY_DIST_RELATIVE_PATH}`);
  } else {
    const artifactHash = await hashAuthorityFileTree(distPath);
    if (artifactHash !== provenance.buildArtifactSha256) {
      reasons.push("build artifact hash mismatch after publication");
    }
  }
  const modulesPath = join(entryPath, "node_modules", ".modules.yaml");
  if (provenance.dependencyStore.shape === "missing") {
    reasons.push("dependency-store metadata was absent at build time");
  } else if (!existsSync(modulesPath)) {
    reasons.push("dependency-store metadata node_modules/.modules.yaml is missing");
  } else if (sha256Bytes(await readFile(modulesPath, "utf8")) !== provenance.dependencyStore.modulesYamlSha256) {
    reasons.push("dependency-store metadata hash mismatch after publication");
  }
  return {
    state: reasons.length === 0 ? "valid" : "invalid",
    reasons,
    provenance,
  };
}

async function quarantineInvalidEntry(entryPath: string, root: string, cacheKey: string): Promise<string | null> {
  if (!existsSync(entryPath)) return null;
  const destination = join(root, `.invalid-${cacheKey}-${randomUUID()}`);
  await rename(entryPath, destination);
  return destination;
}

function outputTail(text: string): string {
  return text.trim().split("\n").filter(Boolean).slice(-4).join(" | ").slice(0, 500);
}

async function buildAndPublishEntry(
  opts: ResolveBaseAuthorityOptions,
  git: BaseAuthorityGitPort,
  inputs: BaseAuthorityInputs,
  cacheKey: string,
  root: string,
  entryPath: string,
): Promise<BaseAuthorityResolution> {
  const started = opts.now ?? (() => Date.now());
  const buildStart = started();
  const building = join(root, `.building-${cacheKey}-${randomUUID()}`);
  const commands = opts.commands ?? {};
  const install = commands.install ?? defaultInstall;
  const build = commands.build ?? defaultBuild;
  const smoke = commands.smoke ?? defaultSmoke;
  const exportTree = opts.exportTree ?? exportCommittedTree;
  const buildFailure = async (message: string): Promise<never> => {
    await rm(building, { recursive: true, force: true });
    throw new BaseAuthorityError("FLOW-AUTH-02", message);
  };
  try {
    await mkdir(building, { recursive: true });
    const exportError = await exportTree(git, inputs.baseSha, building);
    if (exportError !== null) {
      await buildFailure(`base tree materialization failed: ${exportError}`);
    }
    const installResult = await install(building);
    if (installResult.exitCode !== 0) {
      await buildFailure(`pnpm install --frozen-lockfile failed while building base authority: ${await commandOutput(installResult)}`);
    }
    const buildResult = await build(building);
    if (buildResult.exitCode !== 0) {
      await buildFailure(`pnpm -r run build failed while building base authority: ${await commandOutput(buildResult)}`);
    }
    const cliPath = join(building, AUTHORITY_CLI_RELATIVE_PATH);
    const distPath = join(building, AUTHORITY_DIST_RELATIVE_PATH);
    if (!existsSync(cliPath) || !existsSync(distPath)) {
      await buildFailure(`base authority build did not produce ${AUTHORITY_CLI_RELATIVE_PATH}`);
    }
    const smokeResult = await smoke(building, cliPath);
    if (smokeResult.exitCode !== 0) {
      await buildFailure(`base authority smoke invocation failed: ${await commandOutput(smokeResult)}`);
    }
    const provenance: BaseAuthorityProvenance = {
      schema: BASE_AUTHORITY_SCHEMA,
      cacheKey,
      baseSha: inputs.baseSha,
      sourceTreeHash: inputs.sourceTreeHash,
      lockfileSha256: inputs.lockfileSha256,
      manifestSha256: inputs.manifestSha256,
      nodeVersion: inputs.nodeVersion,
      pnpmVersion: inputs.pnpmVersion,
      platform: inputs.platform,
      arch: inputs.arch,
      createdAt: new Date(started()).toISOString(),
      cliPath: AUTHORITY_CLI_RELATIVE_PATH,
      buildArtifactSha256: await hashAuthorityFileTree(distPath),
      dependencyStore: await dependencyStoreProvenance(building),
      smoke: {
        command: process.execPath,
        args: [AUTHORITY_CLI_RELATIVE_PATH, "--version"],
        exitCode: smokeResult.exitCode ?? -1,
        outputTail: outputTail(`${smokeResult.stdout}\n${smokeResult.stderr}`),
      },
    };
    // Validate before the provenance file exists in its final meaning: schema
    // parse catches our own construction drift before publication.
    baseAuthorityProvenanceSchema.parse(provenance);
    await writeFile(join(building, AUTHORITY_PROVENANCE_FILE), stringifyYaml(provenance), "utf8");
    const validation = await validateBaseAuthorityEntry(building, { cacheKey, inputs });
    if (validation.state !== "valid") {
      await buildFailure(`newly built base authority failed validation before publication: ${validation.reasons.join("; ")}`);
    }
    try {
      await rename(building, entryPath);
    } catch (error) {
      await buildFailure(
        `atomic publication of base authority failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const finalValidation = await validateBaseAuthorityEntry(entryPath, { cacheKey, inputs });
    if (finalValidation.state !== "valid" || finalValidation.provenance === null) {
      throw new BaseAuthorityError(
        "FLOW-AUTH-03",
        `base authority invalid immediately after publication: ${finalValidation.reasons.join("; ")}`,
      );
    }
    const buildEnd = started();
    return {
      state: "built",
      cacheHit: false,
      cacheKey,
      entryPath,
      cliPath: join(entryPath, AUTHORITY_CLI_RELATIVE_PATH),
      provenancePath: join(entryPath, AUTHORITY_PROVENANCE_FILE),
      provenance: finalValidation.provenance,
      inputs,
      resolutionMs: buildEnd - buildStart,
      buildMs: buildEnd - buildStart,
      staleLocksBroken: 0,
    };
  } catch (error) {
    if (error instanceof BaseAuthorityError) throw error;
    await rm(building, { recursive: true, force: true });
    throw new BaseAuthorityError(
      "FLOW-AUTH-02",
      `base authority construction failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Resolve the immutable base authority for `baseSha`, building it when no
 * valid entry exists. A cache hit validates provenance and the small artifact
 * surface before use; invalid final entries are quarantined sideways and
 * rebuilt under the per-key lock rather than being trusted or patched in place.
 */
export async function resolveBaseAuthority(
  io: WorkspaceIO,
  opts: ResolveBaseAuthorityOptions,
): Promise<BaseAuthorityResolution> {
  const started = opts.now ?? (() => Date.now());
  const resolveStart = started();
  const git = opts.git ?? createBaseAuthorityGitPort(opts.repoRoot);
  const inputs = await collectBaseAuthorityInputs(git, {
    baseSha: opts.baseSha,
    repoRoot: opts.repoRoot,
    commands: opts.commands,
    environment: opts.environment,
  });
  failOnWin32(inputs.platform);
  const cacheKey = deriveAuthorityCacheKey(inputs);
  const common = opts.commonGitDir ?? (await commonGitDir(io, opts.repoRoot));
  const root = authorityCacheRoot(common);
  const entryPath = join(root, cacheKey);
  const first = await validateBaseAuthorityEntry(entryPath, { cacheKey, inputs });
  if (first.state === "valid" && first.provenance !== null) {
    return {
      state: "reused",
      cacheHit: true,
      cacheKey,
      entryPath,
      cliPath: join(entryPath, AUTHORITY_CLI_RELATIVE_PATH),
      provenancePath: join(entryPath, AUTHORITY_PROVENANCE_FILE),
      provenance: first.provenance,
      inputs,
      resolutionMs: started() - resolveStart,
      buildMs: null,
      staleLocksBroken: 0,
    };
  }

  await mkdir(root, { recursive: true });
  const lockPath = join(root, `${cacheKey}.lock`);
  let staleLocksBroken = 0;
  try {
    return await withFlowLock(
      lockPath,
      {
        waitMs: opts.lockWaitMs ?? AUTHORITY_LOCK_WAIT_MS,
        staleMs: opts.lockStaleMs ?? AUTHORITY_LOCK_STALE_MS,
        heartbeatMs: AUTHORITY_LOCK_HEARTBEAT_MS,
        extraContent: { command: "base-authority-build", cacheKey },
        onStale: () => {
          staleLocksBroken += 1;
        },
      },
      async () => {
        const inside = await validateBaseAuthorityEntry(entryPath, { cacheKey, inputs });
        if (inside.state === "valid" && inside.provenance !== null) {
          return {
            state: "reused" as const,
            cacheHit: true,
            cacheKey,
            entryPath,
            cliPath: join(entryPath, AUTHORITY_CLI_RELATIVE_PATH),
            provenancePath: join(entryPath, AUTHORITY_PROVENANCE_FILE),
            provenance: inside.provenance,
            inputs,
            resolutionMs: started() - resolveStart,
            buildMs: null,
            staleLocksBroken,
          };
        }
        await quarantineInvalidEntry(entryPath, root, cacheKey);
        const built = await buildAndPublishEntry(
          opts,
          git,
          inputs,
          cacheKey,
          root,
          entryPath,
        );
        return {
          ...built,
          resolutionMs: started() - resolveStart,
          staleLocksBroken,
        };
      },
      io,
    );
  } catch (error) {
    if (error instanceof LockTimeoutError) {
      throw new BaseAuthorityError(
        "FLOW-AUTH-07",
        `base-authority cache lock is still held: ${error.message}`,
      );
    }
    throw error;
  }
}
