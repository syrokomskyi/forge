/*
<MODULE_CONTRACT>
<purpose>RFC-0054 — explicit session close lifecycle: the closed state vocabulary,
legal transition machine, authoritative repo-local state records, the close
manifest captured at freeze, and the deterministic session-changed-after-freeze
evaluation. State is stored, journaled, and projected — never re-derived
independently per command.</purpose>
<non-goals>
  <item>No close orchestration — RFC-0055 flow.close composes these primitives.</item>
  <item>No gate weakening — evidence requirements are captured, never waived.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0054: lifecycle state machine, close manifest, freeze evaluation</item></CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import { join } from "node:path";

import { z } from "zod";

import type { WorkspaceIO } from "../../src/types.ts";
import { appendJournal } from "./registry.ts";
import { gitEvidence } from "./git.ts";
import { classifyDirtyTree } from "./dirty-classify.ts";

/** RFC-0054 AC-1 — the closed state vocabulary. */
export const LIFECYCLE_STATES = [
  "active",
  "frozen-for-close",
  "ready-to-integrate",
  "blocked",
  "integrating",
  "integrated",
  "parked",
  "discarded",
] as const;
export type LifecycleState = (typeof LIFECYCLE_STATES)[number];

/** RFC-0054 AC-1 — legal transitions; integrated/parked/discarded are terminal
 * for lifecycle automation but retain evidence. */
export const LEGAL_TRANSITIONS: Readonly<Record<LifecycleState, readonly LifecycleState[]>> = {
  active: ["frozen-for-close", "integrating", "parked", "discarded", "blocked"],
  // integrating is reachable from every non-terminal state: flow.integrate is
  // the canonical machinery and remains invocable on legacy/direct sessions —
  // close-time enforcement (RFC-0055/RFC-0081) constrains what SHOULD happen,
  // the machine records what MAY happen.
  "frozen-for-close": ["ready-to-integrate", "integrating", "blocked", "active", "parked", "discarded"],
  "ready-to-integrate": ["integrating", "blocked", "frozen-for-close", "parked", "discarded"],
  blocked: ["active", "frozen-for-close", "integrating", "parked", "discarded"],
  integrating: ["integrated", "blocked"],
  integrated: [],
  parked: [],
  discarded: [],
};

export function legalTransition(from: LifecycleState, to: LifecycleState): boolean {
  return LEGAL_TRANSITIONS[from].includes(to);
}

const sha256of = (value: string): string => createHash("sha256").update(value).digest("hex");

export const closeEvidenceRequirementSchema = z
  .object({
    rfcId: z.string().regex(/^RFC-\d{4}$/),
    kind: z.literal("independent-review"),
  })
  .strict();

export const closeManifestSchema = z
  .object({
    headSha: z.string().regex(/^[0-9a-f]{40}$/i),
    statusFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    dirtyInventoryHash: z.string().regex(/^[0-9a-f]{64}$/),
    dirtyInventory: z.array(z.object({ path: z.string(), class: z.string() }).strict()),
    evidenceRequirements: z.array(closeEvidenceRequirementSchema),
    frozenAt: z.string(),
    frozenBy: z.string(),
  })
  .strict();

export const lifecycleTransitionRecordSchema = z
  .object({
    from: z.enum(LIFECYCLE_STATES),
    to: z.enum(LIFECYCLE_STATES),
    at: z.string(),
    actor: z.string(),
    detail: z.string().optional(),
  })
  .strict();

export const sessionLifecycleSchema = z
  .object({
    schema: z.literal("forge/session-lifecycle@1"),
    branch: z.string().min(1),
    state: z.enum(LIFECYCLE_STATES),
    enteredAt: z.string(),
    actor: z.string(),
    manifest: closeManifestSchema.optional(),
    history: z.array(lifecycleTransitionRecordSchema),
  })
  .strict();

export type CloseManifest = z.infer<typeof closeManifestSchema>;
export type CloseEvidenceRequirement = z.infer<typeof closeEvidenceRequirementSchema>;
export type SessionLifecycle = z.infer<typeof sessionLifecycleSchema>;

const LIFECYCLE_DIR = "lifecycle";

function encodeBranch(branch: string): string {
  return branch.replace(/[^A-Za-z0-9._-]/g, (c) => `_${c.charCodeAt(0).toString(16)}`);
}

export function lifecyclePath(commonGitDir: string, branch: string): string {
  return join(commonGitDir, "forge", LIFECYCLE_DIR, `${encodeBranch(branch)}.json`);
}

/** Read the authoritative lifecycle record; absent means pre-migration — the
 * session classifies as active without rewriting history (RFC-0054 rollout). */
export async function readLifecycle(
  io: WorkspaceIO,
  commonGitDir: string,
  branch: string,
): Promise<SessionLifecycle | null> {
  const file = lifecyclePath(commonGitDir, branch);
  if (!(await io.exists(file))) return null;
  const parsed = sessionLifecycleSchema.safeParse(JSON.parse(await io.readFile(file)));
  if (!parsed.success) {
    throw new Error(`lifecycle ${file} fails the forge/session-lifecycle@1 schema: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  }
  return parsed.data;
}

async function writeLifecycle(io: WorkspaceIO, commonGitDir: string, record: SessionLifecycle): Promise<void> {
  const file = lifecyclePath(commonGitDir, record.branch);
  await io.mkdir(join(commonGitDir, "forge", LIFECYCLE_DIR));
  await io.writeFile(file, `${JSON.stringify(record, null, 2)}\n`);
}

/** The machine-readable lifecycle classification for status projection —
 * pre-migration sessions without a record classify active (RFC-0054 AC-4). */
export function classifyLifecycle(record: SessionLifecycle | null): {
  state: LifecycleState;
  migrated: boolean;
  terminal: boolean;
} {
  if (record === null) return { state: "active", migrated: false, terminal: false };
  return {
    state: record.state,
    migrated: true,
    terminal: record.state === "integrated" || record.state === "parked" || record.state === "discarded",
  };
}

export async function transitionLifecycle(
  io: WorkspaceIO,
  commonGitDir: string,
  input: {
    branch: string;
    to: LifecycleState;
    actor: string;
    at?: string;
    detail?: string;
    sha?: string;
    /** Replacement manifest — carried by freeze/invalidation transitions. */
    manifest?: CloseManifest | null;
  },
): Promise<SessionLifecycle> {
  const existing = await readLifecycle(io, commonGitDir, input.branch);
  const at = input.at ?? new Date().toISOString();
  if (existing === null) {
    if (input.to !== "active") {
      // Migration honesty: a pre-migration session is active by classification,
      // so the first recorded transition must be legal from active.
      if (!legalTransition("active", input.to)) {
        throw new Error(`illegal lifecycle transition active -> ${input.to} for ${input.branch}`);
      }
    }
    const record: SessionLifecycle = {
      schema: "forge/session-lifecycle@1",
      branch: input.branch,
      state: input.to,
      enteredAt: at,
      actor: input.actor,
      ...(input.manifest ? { manifest: input.manifest } : {}),
      history: [{ from: "active", to: input.to, at, actor: input.actor, ...(input.detail !== undefined ? { detail: input.detail } : {}) }],
    };
    await writeLifecycle(io, commonGitDir, record);
    await appendJournal(io, commonGitDir, {
      event: "lifecycle",
      branch: input.branch,
      sha: input.sha ?? "",
      detail: `${input.to}: ${input.detail ?? "initial transition"}`,
      at,
    });
    return record;
  }
  if (!legalTransition(existing.state, input.to)) {
    throw new Error(`illegal lifecycle transition ${existing.state} -> ${input.to} for ${input.branch}`);
  }
  const record: SessionLifecycle = {
    ...existing,
    state: input.to,
    enteredAt: at,
    actor: input.actor,
    ...(input.manifest === null ? {} : input.manifest !== undefined ? { manifest: input.manifest } : { manifest: existing.manifest }),
    history: [
      ...existing.history,
      { from: existing.state, to: input.to, at, actor: input.actor, ...(input.detail !== undefined ? { detail: input.detail } : {}) },
    ],
  };
  if (input.manifest === null) {
    const { manifest: _dropped, ...rest } = record;
    await writeLifecycle(io, commonGitDir, rest as SessionLifecycle);
  } else {
    await writeLifecycle(io, commonGitDir, record);
  }
  await appendJournal(io, commonGitDir, {
    event: "lifecycle",
    branch: input.branch,
    sha: input.sha ?? "",
    detail: `${existing.state} -> ${input.to}${input.detail !== undefined ? `: ${input.detail}` : ""}`,
    at,
  });
  return input.manifest === null
    ? (await readLifecycle(io, commonGitDir, input.branch))!
    : record;
}

/** Hash the observable close inputs: porcelain status plus head. */
export async function closeStatusFingerprint(io: WorkspaceIO, worktree: string): Promise<{
  headSha: string;
  statusFingerprint: string;
}> {
  const head = await gitEvidence(worktree, ["rev-parse", "HEAD"]);
  if (head.exitCode !== 0) throw new Error(`cannot read close head: ${head.stderr}`);
  const status = await gitEvidence(worktree, ["status", "--porcelain=v1", "--untracked-files=all"]);
  if (status.exitCode !== 0) throw new Error(`cannot read close status: ${status.stderr}`);
  return {
    headSha: head.stdout.trim(),
    statusFingerprint: sha256of(`${head.stdout.trim()}\n${status.stdout}`),
  };
}

export function dirtyInventoryHash(inventory: Array<{ path: string; class: string }>): string {
  const canonical = inventory
    .map((entry) => `${entry.class} ${entry.path}`)
    .sort()
    .join("\n");
  return sha256of(canonical);
}

/** RFC-0054 AC-2 — capture the close manifest at freeze: branch head, status
 * fingerprint, dirty inventory hash, actor, and evidence requirements. */
export async function captureCloseManifest(
  io: WorkspaceIO,
  worktree: string,
  input: {
    actor: string;
    at?: string;
    evidenceRequirements: CloseEvidenceRequirement[];
  },
): Promise<CloseManifest> {
  const { headSha, statusFingerprint } = await closeStatusFingerprint(io, worktree);
  const status = await gitEvidence(worktree, ["status", "--porcelain=v1", "--untracked-files=all"]);
  const lines = status.stdout.split("\n").filter((line) => line.trim().length > 0);
  const classified = classifyDirtyTree(lines);
  const inventory = classified.map((c) => ({ path: c.path, class: c.class }));
  return {
    headSha,
    statusFingerprint,
    dirtyInventoryHash: dirtyInventoryHash(inventory),
    dirtyInventory: inventory,
    evidenceRequirements: input.evidenceRequirements,
    frozenAt: input.at ?? new Date().toISOString(),
    frozenBy: input.actor,
  };
}

export interface CloseManifestEvaluation {
  unchanged: boolean;
  changedInputs: string[];
  diagnostic: {
    ruleId: "SESSION-CLOSE-01";
    severity: "error";
    message: string;
    fixHint: string;
    data: { changedInputs: string[] };
  } | null;
}

/** RFC-0054 AC-3 — after freeze, mutation of the worktree invalidates the close
 * manifest and produces the deterministic session-changed-after-freeze diagnostic
 * before any mutating integration step. */
export async function evaluateCloseManifest(
  io: WorkspaceIO,
  worktree: string,
  manifest: CloseManifest,
): Promise<CloseManifestEvaluation> {
  const changedInputs: string[] = [];
  let current: { headSha: string; statusFingerprint: string };
  try {
    current = await closeStatusFingerprint(io, worktree);
  } catch {
    changedInputs.push("worktree-unreadable");
    const diagnostic = {
      ruleId: "SESSION-CLOSE-01" as const,
      severity: "error" as const,
      message: "session-changed-after-freeze: the worktree evidence surface is unreadable — the frozen close manifest cannot be revalidated",
      fixHint: "repair the worktree or discard and re-open the session; never force integration against an unverifiable close manifest",
      data: { changedInputs },
    };
    return { unchanged: false, changedInputs, diagnostic };
  }
  if (current.headSha !== manifest.headSha) changedInputs.push("head");
  if (current.statusFingerprint !== manifest.statusFingerprint) changedInputs.push("status-fingerprint");
  if (changedInputs.length === 0) return { unchanged: true, changedInputs, diagnostic: null };
  const diagnostic = {
    ruleId: "SESSION-CLOSE-01" as const,
    severity: "error" as const,
    message: `session-changed-after-freeze: ${changedInputs.join(", ")} changed after the close manifest was captured at ${manifest.frozenAt}`,
    fixHint: "re-freeze the session close so review and integration bind current inputs, or restore the frozen state; never integrate against a stale close manifest",
    data: { changedInputs },
  };
  return { unchanged: false, changedInputs, diagnostic };
}

/** Lifecycle recording must never break the canonical command paths it
 * observes: a schema/IO failure or an unexpected edge degrades to no record
 * rather than refusing integrate/discard/open. Enforcement surfaces use
 * transitionLifecycle directly and handle errors as diagnostics. */
export async function recordLifecycleBestEffort(
  io: WorkspaceIO,
  commonGitDir: string,
  input: Parameters<typeof transitionLifecycle>[2],
): Promise<SessionLifecycle | null> {
  try {
    return await transitionLifecycle(io, commonGitDir, input);
  } catch {
    return null;
  }
}

/** Operator/session attribution for lifecycle transitions — the same env
 * identity the stamp waiver uses, never a fabricated stable identity. */
export function lifecycleActor(env: Record<string, string | undefined> = process.env): string {
  const user = env.USER ?? env.USERNAME;
  return typeof user === "string" && user.trim() !== "" ? `operator:${user}` : "operator:unknown";
}
