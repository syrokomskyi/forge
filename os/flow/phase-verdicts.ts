/*
<MODULE_CONTRACT>
<purpose>Machine-local pass-verdict records for the reusable integration phases (RFC-0083).</purpose>
<non-goals><item>No freshness policy, no TTL, no similarity matching — callers bind records to the exact frozen input tuple.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0083: exact-input pass verdict records for integration phases</item><item>RFC-0095: deletePhaseVerdict store-hygiene removal for the priming mid-run-change case</item></CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import { join } from "node:path";

import type { WorkspaceIO } from "../../src/types.ts";
import { writeFileAtomic } from "../../src/utils/fs-atomic.ts";

export type ReusableIntegratePhase =
  | "review-evidence-gate"
  | "repository-gate"
  | "correctness-gate";

export interface PhaseVerdictInputs {
  freezeFingerprint: string;
  branchTip: string;
  rebaseBase: string;
  gateScriptSha256: string;
}

export interface PhaseVerdictRecord {
  schema: "forge/phase-verdict@1";
  phase: ReusableIntegratePhase;
  verdict: "pass";
  inputs: PhaseVerdictInputs;
  durationMs: number;
  recordedAt: string;
  reportPath?: string | null;
  /** Phase-specific successful result payload, opaque to this store. */
  payload?: unknown;
}

const PHASES = new Set<ReusableIntegratePhase>([
  "review-evidence-gate",
  "repository-gate",
  "correctness-gate",
]);

const HEX64 = /^[0-9a-f]{64}$/;
const COMMIT_HEX = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function canonicalInputs(inputs: PhaseVerdictInputs): string {
  return JSON.stringify({
    freezeFingerprint: inputs.freezeFingerprint,
    branchTip: inputs.branchTip,
    rebaseBase: inputs.rebaseBase,
    gateScriptSha256: inputs.gateScriptSha256,
  });
}

export function phaseVerdictKey(inputs: PhaseVerdictInputs): string {
  return createHash("sha256").update(canonicalInputs(inputs)).digest("hex");
}

export function phaseVerdictPath(
  commonGitDir: string,
  phase: ReusableIntegratePhase,
  inputs: PhaseVerdictInputs,
): string {
  return join(
    commonGitDir,
    "forge",
    "phase-verdicts",
    `${phase}-${phaseVerdictKey(inputs)}.json`,
  );
}

function validInputs(value: unknown): value is PhaseVerdictInputs {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return HEX64.test(String(record["freezeFingerprint"])) &&
    COMMIT_HEX.test(String(record["branchTip"])) &&
    COMMIT_HEX.test(String(record["rebaseBase"])) &&
    HEX64.test(String(record["gateScriptSha256"]));
}

function sameInputs(a: PhaseVerdictInputs, b: PhaseVerdictInputs): boolean {
  return a.freezeFingerprint === b.freezeFingerprint &&
    a.branchTip === b.branchTip &&
    a.rebaseBase === b.rebaseBase &&
    a.gateScriptSha256 === b.gateScriptSha256;
}

/** Validate the reuse envelope; malformed or foreign records are absent evidence. */
export function parsePhaseVerdictRecord(
  raw: unknown,
  phase: ReusableIntegratePhase,
  inputs: PhaseVerdictInputs,
): PhaseVerdictRecord | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record["schema"] !== "forge/phase-verdict@1") return null;
  if (!PHASES.has(record["phase"] as ReusableIntegratePhase) || record["phase"] !== phase) return null;
  if (record["verdict"] !== "pass") return null;
  if (!validInputs(record["inputs"]) || !sameInputs(record["inputs"], inputs)) return null;
  if (typeof record["durationMs"] !== "number" || !Number.isFinite(record["durationMs"]) || record["durationMs"] < 0) return null;
  if (typeof record["recordedAt"] !== "string" || Number.isNaN(Date.parse(record["recordedAt"]))) return null;
  if (record["reportPath"] !== undefined && record["reportPath"] !== null && typeof record["reportPath"] !== "string") return null;
  return {
    schema: "forge/phase-verdict@1",
    phase,
    verdict: "pass",
    inputs: { ...inputs },
    durationMs: record["durationMs"],
    recordedAt: record["recordedAt"],
    ...(record["reportPath"] !== undefined ? { reportPath: record["reportPath"] as string | null } : {}),
    ...("payload" in record ? { payload: record["payload"] } : {}),
  };
}

export async function readPhaseVerdict(
  io: WorkspaceIO,
  commonGitDir: string,
  phase: ReusableIntegratePhase,
  inputs: PhaseVerdictInputs,
): Promise<PhaseVerdictRecord | null> {
  const path = phaseVerdictPath(commonGitDir, phase, inputs);
  if (!(await io.exists(path))) return null;
  try {
    return parsePhaseVerdictRecord(JSON.parse(await io.readFile(path)), phase, inputs);
  } catch {
    return null;
  }
}

/** Persist a successful verdict atomically. Failing verdicts are never accepted here. */
export async function writePhaseVerdict(
  io: WorkspaceIO,
  commonGitDir: string,
  record: PhaseVerdictRecord,
): Promise<void> {
  if (record.verdict !== "pass") throw new Error("only pass verdicts may be persisted");
  if (!validInputs(record.inputs)) throw new Error("phase verdict inputs are malformed");
  const path = phaseVerdictPath(commonGitDir, record.phase, record.inputs);
  await io.mkdir(join(commonGitDir, "forge", "phase-verdicts"));
  await writeFileAtomic(path, `${JSON.stringify(record, null, 2)}\n`);
}

/**
 * RFC-0095: remove the exact tuple-keyed record for a phase, absent being a
 * no-op. Store hygiene for the priming mid-run-change case only — correctness
 * never depends on deletion, because a tuple-keyed entry whose inputs moved is
 * unreachable either way.
 */
export async function deletePhaseVerdict(
  io: WorkspaceIO,
  commonGitDir: string,
  phase: ReusableIntegratePhase,
  inputs: PhaseVerdictInputs,
): Promise<void> {
  const path = phaseVerdictPath(commonGitDir, phase, inputs);
  if (!(await io.exists(path))) return;
  await io.rm(path);
}

/** Hash script bytes after symlink resolution; the extra input binds mode-like execution parameters. */
export async function scriptIdentitySha256(
  io: WorkspaceIO,
  path: string,
  extra = "",
): Promise<string> {
  const hash = createHash("sha256");
  hash.update("forge-script-identity\0");
  hash.update(extra);
  hash.update("\0");
  try {
    if (!(await io.exists(path))) {
      hash.update("absent");
      return hash.digest("hex");
    }
    let resolved = path;
    try {
      resolved = await io.realpath(path);
    } catch {
      // The bytes are the identity; a realpath failure merely means the input path is used.
    }
    hash.update(await io.readFileBytes(resolved));
    return hash.digest("hex");
  } catch {
    const fallback = createHash("sha256");
    fallback.update("forge-script-identity-unreadable\0");
    fallback.update(extra);
    return fallback.digest("hex");
  }
}
