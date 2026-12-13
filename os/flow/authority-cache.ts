/*
<MODULE_CONTRACT>
<purpose>Inspection and lifecycle cleanup for the RFC-0076 machine-local base-authority cache: classify final, partial, quarantined, locked, referenced, and GC-eligible entries without treating cache bytes as canonical evidence.</purpose>
<non-goals>
  <item>No authority construction or verdict invocation — base-authority.ts owns build and resolution.</item>
  <item>No automatic deletion during read-only inspection; GC is an explicit lifecycle helper and never removes live-locked or referenced entries.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>References are conservative: an entry is preserved when its provenance base sha belongs to an active session or the current integration base, or when a future exact cache-key reference names it.</item>
  <item>Unknown files are never collected; only recognized reproducible cache shapes are eligible.</item>
  <item>A live lock always preserves its associated entry, including partial construction; dead or stale locks fail open to cleanup because the cache is reproducible.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-0076: initial authority-cache inspection, reference classification, partial-entry detection, and explicit GC helper</item>
</CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

import { parse as parseYaml } from "yaml";

import type { WorkspaceIO } from "../../src/types.ts";
import {
  AUTHORITY_DIST_RELATIVE_PATH,
  AUTHORITY_PROVENANCE_FILE,
  AUTHORITY_LOCK_STALE_MS,
  authorityCacheRoot,
  baseAuthorityProvenanceSchema,
  deriveAuthorityCacheKey,
  hashAuthorityFileTree,
  type BaseAuthorityInputs,
  type BaseAuthorityProvenance,
} from "./base-authority.ts";
import { inspectFlowLock, type HeldLockDiagnostic } from "./locks.ts";

export type AuthorityCacheEntryKind = "entry" | "building" | "invalid-quarantine" | "unknown";
export type AuthorityCacheEntryState =
  | "valid"
  | "invalid"
  | "partial"
  | "quarantined"
  | "unclassified";

export interface AuthorityCacheReferenceInput {
  /** Active sessions whose base content must remain reproducible locally. */
  activeSessions?: Array<{ name: string; baseSha: string; authorityCacheKey?: string }>;
  /** Current integration base — preserved even before any session references it. */
  currentBaseSha?: string;
}

export interface AuthorityCacheEntryInspection {
  name: string;
  path: string;
  kind: AuthorityCacheEntryKind;
  state: AuthorityCacheEntryState;
  cacheKey: string | null;
  baseSha: string | null;
  provenanceValid: boolean;
  reasons: string[];
  lock: HeldLockDiagnostic | null;
  referencedBySessions: string[];
  currentBase: boolean;
  gcEligible: boolean;
}

export interface AuthorityCacheInspection {
  root: string;
  entries: AuthorityCacheEntryInspection[];
  diagnostics: string[];
}

export interface AuthorityCacheGcResult {
  root: string;
  planned: string[];
  deleted: string[];
  preserved: Array<{ path: string; reason: string }>;
  applied: boolean;
}

const CACHE_KEY_RE = /^[0-9a-f]{64}$/;
const BUILDING_RE = /^\.building-([0-9a-f]{64})-[0-9a-f-]+$/;
const INVALID_RE = /^\.invalid-([0-9a-f]{64})-[0-9a-f-]+$/;

function sha256Text(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function inputsFromProvenance(provenance: BaseAuthorityProvenance): BaseAuthorityInputs {
  return {
    baseSha: provenance.baseSha,
    sourceTreeHash: provenance.sourceTreeHash,
    lockfileSha256: provenance.lockfileSha256,
    manifestSha256: provenance.manifestSha256,
    nodeVersion: provenance.nodeVersion,
    pnpmVersion: provenance.pnpmVersion,
    platform: provenance.platform,
    arch: provenance.arch,
  };
}

async function readProvenance(entryPath: string): Promise<{ provenance: BaseAuthorityProvenance | null; reasons: string[] }> {
  const file = join(entryPath, AUTHORITY_PROVENANCE_FILE);
  if (!existsSync(file)) return { provenance: null, reasons: [`missing ${AUTHORITY_PROVENANCE_FILE}`] };
  try {
    const parsed = baseAuthorityProvenanceSchema.safeParse(parseYaml(await readFile(file, "utf8")));
    if (!parsed.success) {
      return {
        provenance: null,
        reasons: parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
      };
    }
    return { provenance: parsed.data, reasons: [] };
  } catch (error) {
    return { provenance: null, reasons: [error instanceof Error ? error.message : String(error)] };
  }
}

async function validateSelfConsistentEntry(
  entryPath: string,
  directoryName: string,
): Promise<{ state: "valid" | "invalid"; provenance: BaseAuthorityProvenance | null; reasons: string[] }> {
  const { provenance, reasons } = await readProvenance(entryPath);
  if (provenance === null) return { state: "invalid", provenance: null, reasons };
  if (!CACHE_KEY_RE.test(directoryName)) reasons.push(`final entry directory is not a cache key: ${directoryName}`);
  if (directoryName !== provenance.cacheKey) {
    reasons.push(`directory/provenance cache key mismatch: ${directoryName} != ${provenance.cacheKey}`);
  }
  const derived = deriveAuthorityCacheKey(inputsFromProvenance(provenance));
  if (derived !== provenance.cacheKey) {
    reasons.push("provenance input tuple does not derive its recorded cache key");
  }
  const dist = join(entryPath, AUTHORITY_DIST_RELATIVE_PATH);
  if (!existsSync(dist)) {
    reasons.push(`missing build artifact directory ${AUTHORITY_DIST_RELATIVE_PATH}`);
  } else {
    const artifactHash = await hashAuthorityFileTree(dist);
    if (artifactHash !== provenance.buildArtifactSha256) {
      reasons.push("build artifact hash mismatch after publication");
    }
  }
  const modulesPath = join(entryPath, "node_modules", ".modules.yaml");
  if (provenance.dependencyStore.shape === "missing") {
    reasons.push("dependency-store metadata was absent at build time");
  } else if (!existsSync(modulesPath)) {
    reasons.push("dependency-store metadata node_modules/.modules.yaml is missing");
  } else if (sha256Text(await readFile(modulesPath, "utf8")) !== provenance.dependencyStore.modulesYamlSha256) {
    reasons.push("dependency-store metadata hash mismatch after publication");
  }
  return { state: reasons.length === 0 ? "valid" : "invalid", provenance, reasons };
}

function referencesFor(
  cacheKey: string | null,
  baseSha: string | null,
  refs: AuthorityCacheReferenceInput,
): { referencedBySessions: string[]; currentBase: boolean } {
  const referencedBySessions = (refs.activeSessions ?? [])
    .filter((session) =>
      (cacheKey !== null && session.authorityCacheKey === cacheKey) ||
      (baseSha !== null && session.baseSha === baseSha),
    )
    .map((session) => session.name)
    .sort();
  return {
    referencedBySessions,
    currentBase: baseSha !== null && refs.currentBaseSha === baseSha,
  };
}

async function lockForKey(
  io: WorkspaceIO,
  root: string,
  cacheKey: string | null,
): Promise<HeldLockDiagnostic | null> {
  if (cacheKey === null) return null;
  return inspectFlowLock(join(root, `${cacheKey}.lock`), io.readFile, AUTHORITY_LOCK_STALE_MS);
}

function lockIsLive(lock: HeldLockDiagnostic | null): boolean {
  return lock?.disposition === "live";
}

/**
 * Read-only cache inspection. The result is a projection for flow.status and
 * lifecycle code; it never mutates cache, lock, journal, or registry state.
 */
export async function inspectAuthorityCache(
  io: WorkspaceIO,
  commonGitDir: string,
  refs: AuthorityCacheReferenceInput = {},
): Promise<AuthorityCacheInspection> {
  const root = authorityCacheRoot(commonGitDir);
  if (!existsSync(root)) return { root, entries: [], diagnostics: [] };
  const names = (await readdir(root)).sort();
  const entries: AuthorityCacheEntryInspection[] = [];
  for (const name of names) {
    if (name.includes(".lock")) continue;
    const path = join(root, name);
    const building = BUILDING_RE.exec(name);
    const invalid = INVALID_RE.exec(name);
    let kind: AuthorityCacheEntryKind = "unknown";
    let cacheKey: string | null = null;
    if (CACHE_KEY_RE.test(name)) {
      kind = "entry";
      cacheKey = name;
    } else if (building) {
      kind = "building";
      cacheKey = building[1]!;
    } else if (invalid) {
      kind = "invalid-quarantine";
      cacheKey = invalid[1]!;
    }

    let state: AuthorityCacheEntryState = "unclassified";
    let baseSha: string | null = null;
    let provenanceValid = false;
    let reasons: string[] = [];
    if (kind === "entry") {
      const validation = await validateSelfConsistentEntry(path, name);
      state = validation.state;
      baseSha = validation.provenance?.baseSha ?? null;
      provenanceValid = validation.state === "valid";
      reasons = validation.reasons;
    } else if (kind === "building") {
      state = "partial";
      reasons = ["partial construction directory was never published"];
    } else if (kind === "invalid-quarantine") {
      state = "quarantined";
      reasons = ["invalid final entry quarantined before rebuild"];
    } else {
      reasons = ["unrecognized authority-cache member"];
    }

    const lock = await lockForKey(io, root, cacheKey);
    const refState = referencesFor(cacheKey, baseSha, refs);
    const referenced = refState.referencedBySessions.length > 0 || refState.currentBase;
    const gcEligible =
      kind !== "unknown" &&
      !lockIsLive(lock) &&
      !referenced &&
      (kind !== "entry" || state === "invalid" || state === "valid");
    entries.push({
      name,
      path,
      kind,
      state,
      cacheKey,
      baseSha,
      provenanceValid,
      reasons,
      lock,
      referencedBySessions: refState.referencedBySessions,
      currentBase: refState.currentBase,
      gcEligible,
    });
  }
  return { root, entries, diagnostics: [] };
}

function cacheKeyFromLockName(name: string): string | null {
  const match = /^([0-9a-f]{64})\.lock(?:\.|$)/.exec(name);
  return match?.[1] ?? null;
}

/**
 * Explicit lifecycle GC for reproducible cache state. With `apply: false` it
 * returns the deletion plan only. Unknown members, live-locked entries,
 * current-base entries, and active-session references are always preserved.
 */
export async function gcAuthorityCache(
  io: WorkspaceIO,
  commonGitDir: string,
  opts: AuthorityCacheReferenceInput & { apply: boolean },
): Promise<AuthorityCacheGcResult> {
  const inspection = await inspectAuthorityCache(io, commonGitDir, opts);
  const planned = inspection.entries.filter((entry) => entry.gcEligible).map((entry) => entry.path);
  const preserved = inspection.entries
    .filter((entry) => !entry.gcEligible)
    .map((entry) => ({
      path: entry.path,
      reason:
        entry.kind === "unknown"
          ? "unrecognized cache member"
          : lockIsLive(entry.lock)
            ? "live construction lock"
            : entry.currentBase
              ? "current integration base"
              : entry.referencedBySessions.length > 0
                ? `referenced by ${entry.referencedBySessions.join(", ")}`
                : "not eligible",
    }));
  const deleted: string[] = [];
  if (opts.apply) {
    for (const path of planned) {
      await rm(path, { recursive: true, force: true });
      deleted.push(path);
    }
    // Lock residue is cache metadata, not user work. Remove release/stale
    // residue only when no live holder exists; a live lock file itself stays.
    for (const name of await readdir(inspection.root).catch(() => [] as string[])) {
      const key = cacheKeyFromLockName(name);
      if (key === null) continue;
      const lock = await inspectFlowLock(join(inspection.root, `${key}.lock`), io.readFile, AUTHORITY_LOCK_STALE_MS);
      if (lockIsLive(lock)) continue;
      if (name.endsWith(".lock") && lock?.disposition === "live") continue;
      await rm(join(inspection.root, name), { force: true });
    }
  }
  return { root: inspection.root, planned, deleted, preserved, applied: opts.apply };
}
