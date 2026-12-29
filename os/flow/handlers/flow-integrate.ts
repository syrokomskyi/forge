/*
<MODULE_CONTRACT>
<purpose>flow.integrate — land a registered auto branch on develop
(RFC-1487). Under the integration lock: the branch's worktree must be clean,
the branch rebases onto the current develop, the primary's
hooks/integration-gate.sh gates, the primary must sit clean on develop, and
git -C &lt;primary&gt; merge --ff-only moves develop forward — never a merge
commit. Afterwards the worktree, branch and registry entry are removed and
the journal records the integrate. A rerun after a mid-cleanup crash resumes
at cleanup without moving develop again.</purpose>
<non-goals>
  <item>No push, no release work — the outbound wave owns remote operations.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>The integration lock covers steps 1–5 — cleanup is idempotent, so a crashed holder cannot wedge the queue.</item>
  <item>F-0202: a merged-but-uncleaned branch is a half-applied mutation and outranks mutations that have not begun — fresh integrations refuse fast with FLOW-INT-32 instead of queueing for integrate.lock ahead of the owed cleanup retry; a run whose target is itself half-applied is completion work and never defers, and a journal-pending state without surviving physical remnants is de-facto complete rather than a fleet blockade.</item>
  <item>Git calls after worktree removal run with -C &lt;primary&gt; — the caller's cwd may be the removed directory.</item>
  <item>Rerun detection is isAncestor(branchTip, develop) on a registered entry — a contained tip means merge done.</item>
  <item>A develop move between rebase and merge despite the lock lands FLOW-INT-07 — reruns rebase onto the new tip.</item>
  <item>Task-file preservation runs before teardown, owner.kind task only — copy failure refuses cleanup (FLOW-INT-04), report survives.</item>
  <item>docs.archive's deferral clears only when every deferred owner ran — a skipped owner keeps .git/forge/deferred-regen.json.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
<item>task-owned teardown: archive the .forge/task/ payload before the first ignored-path scan, not only before the teardown hook — the plugin-hidden payload scans as ignored protected data, and the archive-match exclusion can never apply while the archive does not exist yet, so cleanup deadlocked against the evidence the same run is contracted to preserve</item>
<item>F-0495/F-0065: generic durable-evidence carry-over before teardown — consumer/plugin-declared durable roots and unhandled builtin shapes preserve into the primary (absence-checked copies, jsonl line-merge), fail-closed on copy error</item>
<item>dry-run fidelity — warn-level preflight verdicts surface predictively and a mission-workpiece presence warns the FLOW-INT-02 pnpm self-dirtying class before mutation (F-0054/F-0494)</item>
<item>RFC-0083: reuse exact-input pass verdicts and expose phase outcomes</item>
<item>RFC-0099: dry-run merge-topology refusal first; deferred friction.validate re-judged on the rebased candidate (F-0127/F-0166)</item>
<item>RFC-0095: --prime dry-run verdict priming through the in-scope measuredVerdictPhase closure</item>
<item>RFC-1622: bind RFC-1622 manifest regeneration to rendered bytes</item>
<item>RFC-1622: record RFC-1622 integration phase timings</item>
<item>RFC-1622: honor RFC-1622 receipt capability</item>
<item>RFC-1622: revalidate RFC-1622 owner on retry</item>
<item>F-0202: FLOW-INT-32 teardown-completion priority — fresh integrations defer to foreign half-applied teardowns</item>
<item>F-0203: FLOW-INT-21 input-generation delta note is framed as informational — capture completeness binds committed content, which a rebase does not rewrite; the unframed delta had pattern-matched to a fleet-level wrong causal model</item>
<item>RFC-1616: ride evidence-flux refusals through the integrate gate phase</item>
<item>RFC-0088: FLOW-INT-22 fixHint names the offending commit and the revert remedy (terminalViolationFixHint)</item>
<item>RFC-0090: the dry-run evaluates the content-validation and correctness-static gates</item>
<item>RFC-0089: integrate output carries the correctness gate admittedBranchRfcs</item>
  <history> ADR-0128, ADR-0130, RFC-0029, RFC-0045, RFC-1487, RFC-1490, RFC-1491, RFC-1504, RFC-1509, RFC-1515, RFC-1528, RFC-1531, RFC-1532, RFC-1536, RFC-1537, RFC-1538, RFC-1543, RFC-1544, RFC-1545, RFC-1574, RFC-1580, RFC-1589, RFC-1597, RFC-1598, RFC-1599, RFC-1600, RFC-1602, RFC-1616, RFC-1619 </history>
  <item>RFC-0108: FLOW-INT-21 fallback fixHint names rfc.review.lint --target with the failing id</item>
</CHANGE_SUMMARY>
*/

import { evaluateImplementationApproval } from "../../rfc/implementation-approval-gate.ts";

import type {
  CommandRegistry,
  Diagnostic,
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeInvokeCommand,
  ForgeRuntimeContext,
  WorkspaceIO,
} from "../../../src/types.ts";
import { resolveIo } from "../../../src/utils/io.ts";
import { worktreeFreeze } from "../worktree-freeze.ts";
import { isDisposableCachePath } from "../disposable-cache.ts";
import { containsNodeModulesSegment, type IgnoredPathVerdict } from "../ignored-path-taxonomy.ts";
import { assertDurableStateSafeToRemove, type DurableStateRelocation } from "../durable-state.ts";
import { sweepSessionMemory, mergeCountersJournal, sweepDurableEvidence } from "../teardown-carryover.ts";
import { backfillFlowSessionStart, emitFlowSessionTerminalOnce } from "../../../src/telemetry/lifecycle.ts";
import { parseCanonicalMarker } from "../repo-kind.ts";
import { parseFlowBranch } from "../branch-name.ts";
import { ADOPTION_COMMIT_SUBJECT } from "../guard-files.ts";
import { EVIDENCE_REFUSED_PREFIX } from "../../../src/utils/verifier-git.ts";
import {
  AUTO_CLEAN_PASS_CLASSES,
  FOREIGN_PRIMARY_DIRT_HINT,
  SWEEP_COMMIT_SUBJECT,
  classifyDirtyPath,
  classifyDirtyTree,
  summarizeClasses,
} from "../dirty-classify.ts";
import {
  branchExists,
  currentBranch,
  git,
  gitCommit,
  isAncestor,
  requireGit,
  removeWorktreePreservingIgnored,
  scanIgnoredRemovalPaths,
  statusDirty,
  statusTracked,
  topLevel,
  worktreeAdd,
  worktreeList,
} from "../git.ts";
import {
  describeHeldLock,
  LockTimeoutError,
  withFlowLock,
  type HeldLockDiagnostic,
} from "../locks.ts";
import {
  appendJournal,
  readJournal,
  commonGitDir,
  FlowRegistrySchemaError,
  INTEGRATE_LOCK_RELATIVE_PATH,
  readRegistry,
  registryPath,
  updateRegistry,
  type FlowRegistryEntry,
} from "../registry.ts";
import { scanHalfAppliedTeardowns } from "../teardown-priority.ts";
import { runFlowScript, type FlowScriptResult } from "../scripts.ts";
import {
  deletePhaseVerdict,
  readPhaseVerdict,
  scriptIdentitySha256,
  writePhaseVerdict,
  type PhaseVerdictInputs,
  type ReusableIntegratePhase,
} from "../phase-verdicts.ts";
import { resolveIntegrationAuthority, type IntegrationAuthorityBinding, type IntegrationAuthorityResolver, type IntegrationAuthorityEvidence } from "../integration-authority.ts";
import {
  deltaChangedPaths,
  gateReportSteps,
  recordPreLockVerdict,
  resolveDeltaStepDomains,
  selectDeltaGateSteps,
  type DeltaGateSelection,
  type IntegrateGateMode,
} from "../pre-lock.ts";
import {
  postRebaseOwners,
  sortPostRebaseOwners,
  regenerateAfterRebase,
  type PostRebaseRegenResult,
} from "../post-rebase-regen.ts";
import { standaloneInvoke } from "../standalone-invoke.ts";
import { clearDeferredRegen, consumeDeferredRegen } from "../../core/archive-regen.ts";
import { preserveTaskFiles, taskFilesMatchArchive } from "../task-files.ts";
import { flowWorktreePath, primaryWorktree } from "../worktree-path.ts";
import { pruneReservationsForSession } from "../../rfc/next-id.ts";
import { loadForgeConfig } from "../../../src/config/forge-config.ts";
import { authorityRootResolutionForSync } from "../../../src/business/runtime.ts";
import { readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

export const INTEGRATE_LOCK_WAIT_MS = 30 * 60_000;
// Integrations have no fixed maximum duration. Only provably dead same-host
// holders are recoverable; an unverifiable holder times out, never age-breaks.
export const INTEGRATE_LOCK_STALE_MS = Number.POSITIVE_INFINITY;

/** RFC-1515 AC-4: the refused lock attempt reports who holds it. */
export type LockDiagnostic = HeldLockDiagnostic;

export interface FlowPhaseTiming {
  phase: string;
  attempt: number;
  durationMs: number;
  disposition: "completed" | "failed";
  /** RFC-0083: operator-facing outcome vocabulary (`refused` covers every failed/refused phase). */
  outcome?: "ok" | "refused";
  /** RFC-0083: true only when a persisted pass verdict was reused. */
  reused?: boolean;
  /** RFC-0083: original pass-verdict recording time on reused phases. */
  recordedAt?: string;
  /** RFC-0083: report artifact carried by the original or fresh verdict. */
  reportPath?: string | null;
  /** RFC-0083: frozen input fingerprint a reused verdict is bound to. */
  freezeFingerprint?: string;
  /** Refusal rule when the phase itself produced one. */
  ruleId?: string;
  /** RFC-0097: wait phases — what the wait observed (lock holder or foreign surface). */
  waitedFor?: string;
  /** RFC-0097: the budget the wait ran under. */
  budgetMs?: number;
  /** RFC-0097: how the wait ended — cleared, budget exhausted, or refused externally. */
  endedBy?: "cleared" | "budget" | "refused";
  /** RFC-0097: sub-phase attribution — entries carrying a parent are excluded
   * from the coverage sum because the parent span already covers their time. */
  parent?: string;
}

export interface FlowIntegrateData {
  phaseTimings?: FlowPhaseTiming[];
  /** RFC-0097: wall time no phase accounts for — coverage remainder, clamped ≥0. */
  unattributedMs?: number;
  /** RFC-0056: the structured predictive preflight surface — present on
   * dry-run envelopes; real integration reuses the same evaluation model. */
  preflight?: {
    evaluatedAt: string;
    inputGeneration: { headSha: string; statusFingerprint: string; base: string };
    gates: Array<{
      gate: string;
      verdict: "pass" | "refuse" | "warn" | "notEvaluated";
      ruleId?: string;
      message?: string;
      fixHint?: string;
      data?: unknown;
    }>;
  };
  /** RFC-0095: verdict-priming report inside a --dry-run --prime invocation —
   * skipped never refuses; primed carries the tuple and per-phase outcomes. */
  prime?: {
    status: "primed" | "skipped";
    reason?: string;
    gateMode?: string;
    freezeFingerprint?: string;
    branchTip?: string;
    rebaseBase?: string;
    regenerationOwners?: number;
    phases?: Array<{
      phase: string;
      outcome: "ok" | "reused" | "refused" | "not-run" | "uncacheable" | "not-persisted";
      durationMs?: number;
      ruleId?: string;
      reportPath?: string | null;
    }>;
  };
  /** RFC-0056 AC-4: post-rebase evidence input generation delta — which
   * inputs changed between the preflight evaluation and the frozen candidate. */
  evidenceInputDelta?: { changedInputs: string[]; before: string; after: string };
  freezeFingerprint?: string;
  frozenBranchTip?: string;
  branch: string | null;
  integrated: boolean;
  /** develop tip before this invocation. */
  developBefore: string | null;
  /** develop tip after this invocation (same as developBefore on resume/refusal). */
  developAfter: string | null;
  /** A rebase ran during this invocation. */
  rebased: boolean;
  gate: FlowScriptResult | null;
  /** RFC-0082/RFC-0034 teardown outcome. `hook` carries the consumer hook
   * result; removed ignored-path classes are explicit machine-readable data. */
  teardown?: {
    hook: FlowScriptResult | null;
    residentProcesses: Array<{ pid: number; command: string; stopped?: boolean }>;
    memorySwept: string[];
    durableEvidenceSwept: string[];
    countersJournalMerged: boolean;
    directoryRemoved: boolean;
    removed: { machineLocal: string[]; regenerable: string[] };
    durableStateRelocated: DurableStateRelocation[];
  };
  processScan?: import("../resident-processes.ts").ResidentProcessScan;
  cleanedUp: boolean;
  /** RFC-1515: forge-local state paths the cleanliness check tolerated this
   * run — journaled so "tolerated" is auditable, never a suppressed blocker. */
  toleratedState?: string[];
  /** RFC-1537: declared regenerable dirt tolerated this run — {path, class}
   * per classified path; journaled, never committed or silently absorbed. */
  toleratedDirt?: Array<{ path: string; class: string }>;
  /** RFC-1538: "already-integrated" when the branch's work is already in
   * develop and nothing remains to do — idempotent exit, no cleanup run. */
  disposition?: "already-integrated";
  /** RFC-1538: generated-file rebase conflicts auto-resolved via their owner
   * commands — journaled, never silently merged. */
  autoResolved?: string[];
  /** RFC-1598: autoResolved paths resolved by take-theirs on an uncheckable
   * side — correctness defers to the post-rebase regen fold. */
  autoResolveDeferred?: string[];
  /** RFC-1574: post-rebase regeneration of derived manifests (step 3c). */
  postRebaseRegen?: PostRebaseRegenResult;
  /** RFC-1538: which checkout's build ran the integration gate. */
  gateEngine?: "session" | "primary";
  /** RFC-1580: the primary install's correctness.gate verdict for this integration. */
  correctnessGate?: {
    status: string;
    bundlePath: string | null;
    acceptedWeakening: string | null;
    /** RFC-0089: branch-added RFCs admitted for CORR-03 by their independent review. */
    admittedBranchRfcs?: Array<{ rfcId: string; resolvedAt: string; review: string; refs: number }>;
  };
  /** RFC-0076: base-built trusted-seed evidence when the repository activates authoring runtime topology. */
  authorityEvidence?: IntegrationAuthorityEvidence;
  /** RFC-1531: worktree path --reattach created this run. */
  reattachedTo?: string;
  /** RFC-1531: reattach target a --dry-run reports without mutating. */
  wouldReattach?: string;
  /** RFC-0036: install artifacts under node_modules removed automatically
   * before the dirty verdict. Distinct from opt-in --auto-clean. */
  cleaned?: string[];
  /** RFC-1531: disposable-class paths --auto-clean deleted this run. */
  autoCleaned?: string[];
  /** RFC-1531: sha of the --autocommit sweep commit (SWEEP_COMMIT_SUBJECT). */
  autocommitSha?: string;
  /** RFC-1544: foreign-open-mission importer ids restored into the lockfile. */
  restoredImporters?: string[];
  /** RFC-1544: sha of the stale-importer prune commit, when one was written. */
  staleImporterCommitSha?: string;
  /** RFC-1515: holder payload when FLOW-INT-08 refused on a held lock. */
  lock?: LockDiagnostic;
  /** RFC-1589: how the integration gate ran — unset on the legacy
   * under-lock sequence (pre-lock machinery not engaged). */
  gateMode?: IntegrateGateMode;
  /** RFC-1589: wall time the integration lock was held this run — the
   * pre-lock comparison metric; unset on the legacy path. */
  lockHeldMs?: number;
  /** RFC-1589: Phase-A runs this integrate needed (1 unless develop moved
   * or the branch state went stale and the attempt was discarded). */
  preLockAttempts?: number;
  /** RFC-1589: the locked-delta step selection computed from the develop
   * delta — recorded for audit; the real gate's own RFC-1582 selection
   * decides which rows actually ran. */
  deltaSelection?: DeltaGateSelection;
  diagnostics: Diagnostic[];
}

/** RFC-1599 FLOW-INT-20: primary tracked dirt coexisting with a live
 * session — an audit warning on the pass path and beside FLOW-INT-03
 * refusals; never itself the refusal cause. */
function foreignDirtWarning(
  rows: Array<{ path: string; owningSession: string | null }>,
): Diagnostic {
  return {
    ruleId: "FLOW-INT-20",
    severity: "warning",
    message:
      `primary checkout carries ${rows.length} tracked mutation(s) while a live session exists: ` +
      rows
        .slice(0, 10)
        .map((f) => (f.owningSession !== null ? `${f.path} (${f.owningSession})` : f.path))
        .join(", ") +
      (rows.length > 10 ? ` (+${rows.length - 10} more)` : ""),
    fixHint: FOREIGN_PRIMARY_DIRT_HINT,
  };
}

// RFC-0097: module-level alias so the attempt scope can shadow `refuse` with
// a signpost-flushing variant while still delegating here.
const moduleRefuse = refuse;

function refuse(
  ruleId: string,
  message: string,
  fixHint: string,
  partial?: Partial<FlowIntegrateData>,
  diagData?: Record<string, unknown>,
): FlowIntegrateData {
  return {
    branch: partial?.branch ?? null,
    integrated: partial?.integrated ?? false,
    developBefore: partial?.developBefore ?? null,
    developAfter: partial?.developAfter ?? partial?.developBefore ?? null,
    rebased: partial?.rebased ?? false,
    gate: partial?.gate ?? null,
    cleanedUp: partial?.cleanedUp ?? false,
    ...(partial?.toleratedState !== undefined ? { toleratedState: partial.toleratedState } : {}),
    ...(partial?.toleratedDirt !== undefined ? { toleratedDirt: partial.toleratedDirt } : {}),
    ...(partial?.reattachedTo !== undefined ? { reattachedTo: partial.reattachedTo } : {}),
    ...(partial?.cleaned !== undefined ? { cleaned: partial.cleaned } : {}),
    ...(partial?.autoCleaned !== undefined ? { autoCleaned: partial.autoCleaned } : {}),
    ...(partial?.autocommitSha !== undefined ? { autocommitSha: partial.autocommitSha } : {}),
    ...(partial?.restoredImporters !== undefined
      ? { restoredImporters: partial.restoredImporters }
      : {}),
    ...(partial?.staleImporterCommitSha !== undefined
      ? { staleImporterCommitSha: partial.staleImporterCommitSha }
      : {}),
    ...(partial?.lock !== undefined ? { lock: partial.lock } : {}),
    diagnostics: [
      { ruleId, severity: "error", message, fixHint, ...(diagData ? { data: diagData } : {}) },
    ],
  };
}

/**
 * ADR-0128 (F-0188): FLOW-INT-02 always carries an actionable cause.
 * Unmerged paths are capped at 20 with a (+N more) tail; when the rebase
 * failed without unmerged paths the message names the cause instead —
 * the rebase stderr tail plus the worktree's porcelain status.
 */
async function rebaseConflictRefusal(
  branchWorktree: string,
  io: WorkspaceIO,
  rebase: { stderr?: string; stdout?: string },
  paths: string[],
  partial: Partial<FlowIntegrateData>,
  messageSuffix = "",
): Promise<FlowIntegrateData> {
  const porcelain = await git(branchWorktree, io, ["status", "--porcelain"]);
  const statusPorcelain = porcelain.stdout
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0)
    .slice(0, 20);
  const stderrLines = (rebase.stderr ?? rebase.stdout ?? "")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);
  const rebaseStderrTail = stderrLines.slice(-20);
  let message: string;
  let fixHint: string;
  if (paths.length > 0) {
    const shown = paths.slice(0, 20);
    const more = paths.length - shown.length;
    message = `rebase onto develop conflicts in: ${shown.join(", ")}${more > 0 ? ` (+${more} more)` : ""}${messageSuffix}`;
    fixHint =
      "resolve the listed conflicts in the session worktree, commit, and re-run flow.integrate";
  } else {
    const cause =
      rebaseStderrTail.length > 0
        ? `rebase stderr tail: ${rebaseStderrTail.join(" | ")}`
        : "no unmerged paths and empty rebase output";
    const dirt =
      statusPorcelain.length > 0
        ? `worktree status: ${statusPorcelain.join(" | ")}`
        : "worktree status: clean";
    message = `rebase onto develop failed without unmerged paths — ${cause} — ${dirt}${messageSuffix}`;
    fixHint = "clean the listed worktree state, then re-run flow.integrate";
  }
  return refuse("FLOW-INT-02", message, fixHint, partial, {
    conflictedPaths: paths,
    rebaseStderrTail,
    statusPorcelain,
  });
}

async function resolveEntry(
  repoRoot: string,
  io: WorkspaceIO,
  branch: string,
): Promise<{ common: string; entry: FlowRegistryEntry; openBranches: string[] } | { common: string; entry: null; openBranches: string[] }> {
  const common = await commonGitDir(io, repoRoot);
  const registry = await readRegistry(io, common);
  return {
    common,
    entry: registry.branches.find((b) => b.name === branch) ?? null,
    // RFC-0106: the open-branch surface travels with the resolution so a
    // non-session-branch refusal can name what IS open without a second read.
    openBranches: registry.branches.map((b) => b.name),
  };
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Lock-shaped machine-local paths block only when their recorded pid is live. */
async function liveMachineLocalVerdicts(
  worktree: string,
  items: IgnoredPathVerdict[],
): Promise<IgnoredPathVerdict[]> {
  const live: IgnoredPathVerdict[] = [];
  for (const item of items) {
    let raw = "";
    try {
      raw = await readFile(join(worktree, item.path), "utf8");
    } catch {
      continue;
    }
    const jsonPid = /"pid"\s*:\s*(\d+)/.exec(raw)?.[1];
    const numericPid = jsonPid ?? /^\s*(\d+)\s*$/.exec(raw)?.[1];
    if (numericPid === undefined) continue;
    const pid = Number(numericPid);
    if (Number.isInteger(pid) && pid > 0 && processAlive(pid)) {
      live.push({ ...item, detail: `live process holder pid ${pid}` });
    }
  }
  return live;
}

function groupedIgnoredDiagnostic(
  worktree: string,
  verdicts: IgnoredPathVerdict[],
): Diagnostic {
  const order: IgnoredPathVerdict["class"][] = ["durable-evidence", "machine-local", "regenerable", "protected"];
  const remedies: Record<IgnoredPathVerdict["class"], string> = {
    "durable-evidence": "carry the evidence into the primary checkout or archive it before removal",
    "machine-local": "stop the live process holder or remove the stale lock after proving it dead",
    regenerable: "allow cleanup because the output can be regenerated",
    protected: "preserve the data or explicitly remove it after inspection",
  };
  const groups = order
    .map((cls) => ({ cls, items: verdicts.filter((item) => item.class === cls) }))
    .filter((group) => group.items.length > 0);
  const summary = groups
    .map((group) => `${group.cls} (${group.items.length}): ${group.items.slice(0, 8).map((item) => item.path).join(", ")}${group.items.length > 8 ? ", …" : ""}`)
    .join("; ");
  return {
    ruleId: "FLOW-INT-04",
    severity: "error",
    message: `worktree ${worktree} contains ${verdicts.length} ignored path(s) at teardown — ${summary}`,
    fixHint: groups.map((group) => `${group.cls}: ${remedies[group.cls]}`).join("; ") + "; then retry cleanup — develop already moved",
    data: {
      total: verdicts.length,
      countsByClass: Object.fromEntries(groups.map((group) => [group.cls, group.items.length])),
      ignoredPaths: verdicts.map((item) => ({
        path: item.path,
        class: item.class,
        source: item.source,
        remedy: item.remedy,
        ...(item.detail !== undefined ? { detail: item.detail } : {}),
      })),
    },
  };
}

/** Step 6 — teardown, worktree removal, branch delete, registry, journal. */
async function cleanupIntegrated(
  primary: string,
  worktree: string | null,
  entry: FlowRegistryEntry,
  common: string,
  sha: string,
  io: WorkspaceIO,
  nowIso: string,
  journalEvent: "integrate" | "backmerge" = "integrate",
  journalBase?: string,
  journalToleratedDirt?: Array<{ path: string; class: string }>,
  journalAutoResolved?: string[],
  journalRemediation?: {
    reattachedTo?: string;
    cleaned?: string[];
    autoCleaned?: string[];
    autocommitSha?: string;
    restoredImporters?: string[];
    staleImporterCommitSha?: string;
  },
  journalGateReport?: string,
  journalGateMode?: { gateMode: string; lockHeldMs: number; preLockAttempts: number },
  expectedBranchTip?: string,
  allowDurableStateRemoval = false,
  journalTimings?: { phaseTimings: FlowPhaseTiming[]; unattributedMs: number },
): Promise<{ cleanedUp: boolean; diagnostics: Diagnostic[]; gate: FlowScriptResult | null; processScan?: import("../resident-processes.ts").ResidentProcessScan; machineLocalRemoved?: string[]; regenerableRemoved?: string[]; durableStateRelocated?: DurableStateRelocation[]; residentOutcomes?: Array<{ pid: number; command: string; stopped: boolean }>; memorySwept?: string[]; countersJournalMerged?: boolean; directoryRemoved?: boolean; durableEvidenceSwept?: string[] }> {
  let processScan: import("../resident-processes.ts").ResidentProcessScan | undefined;
  const toleratedPathsForJournal: string[] = [];
  const perform = async (): Promise<{ cleanedUp: boolean; diagnostics: Diagnostic[]; gate: FlowScriptResult | null; processScan?: import("../resident-processes.ts").ResidentProcessScan; machineLocalRemoved?: string[]; regenerableRemoved?: string[]; durableStateRelocated?: DurableStateRelocation[]; residentOutcomes?: Array<{ pid: number; command: string; stopped: boolean }>; memorySwept?: string[]; countersJournalMerged?: boolean; directoryRemoved?: boolean; durableEvidenceSwept?: string[] }> => {
  // RFC-0034 AC-1: the integration is a fact the moment the merge lands —
  // journal it with teardown "pending" before any teardown step runs, so a
  // teardown failure can never again make a landed branch read as refused.
  // The append is idempotent across cleanup retries: an existing event for
  // the same branch+sha+event type is not duplicated.
  try {
    const journal = await readJournal(io, common);
    const already = journal.some((event) =>
      event.event === journalEvent && event.branch === entry.name && event.sha === sha);
    if (!already) {
      await appendJournal(io, common, {
        at: nowIso,
        event: journalEvent,
        branch: entry.name,
        sha,
        detail: journalEvent === "backmerge" ? `back-merged into develop` : `integrated into develop`,
        teardown: "pending",
        base: journalBase,
        // RFC-0097: timings snapshot at journal time — the teardown phase
        // tail is still in flight and lands only on the run record.
        ...(journalTimings !== undefined
          ? {
              phaseTimings: journalTimings.phaseTimings.map((t) => ({ ...t })),
              unattributedMs: journalTimings.unattributedMs,
            }
          : {}),
        ...(journalToleratedDirt !== undefined && journalToleratedDirt.length > 0
          ? { toleratedDirt: journalToleratedDirt }
          : {}),
        ...(journalAutoResolved !== undefined && journalAutoResolved.length > 0
          ? { autoResolved: journalAutoResolved }
          : {}),
        ...(journalRemediation?.reattachedTo !== undefined
          ? { reattachedTo: journalRemediation.reattachedTo }
          : {}),
        ...(journalRemediation?.cleaned !== undefined && journalRemediation.cleaned.length > 0
          ? { cleaned: journalRemediation.cleaned }
          : {}),
        ...(journalRemediation?.autoCleaned !== undefined && journalRemediation.autoCleaned.length > 0
          ? { autoCleaned: journalRemediation.autoCleaned }
          : {}),
        ...(journalRemediation?.autocommitSha !== undefined
          ? { autocommitSha: journalRemediation.autocommitSha }
          : {}),
        ...(journalRemediation?.restoredImporters !== undefined &&
        journalRemediation.restoredImporters.length > 0
          ? { restoredImporters: journalRemediation.restoredImporters }
          : {}),
        ...(journalRemediation?.staleImporterCommitSha !== undefined
          ? { staleImporterCommitSha: journalRemediation.staleImporterCommitSha }
          : {}),
        ...(journalGateReport !== undefined ? { gateReport: journalGateReport } : {}),
        ...(journalGateMode !== undefined ? journalGateMode : {}),
      });
    }
  } catch (error) {
    return {
      cleanedUp: false,
      gate: null,
      diagnostics: [{
        ruleId: "FLOW-INT-04",
        severity: "error",
        message: `could not journal the landed integration before teardown: ${error instanceof Error ? error.message : String(error)}`,
        fixHint: "repair the journal surface and re-run flow.integrate — develop already moved and no teardown step ran yet",
      }],
    };
  }
  const branchExistsNow = await branchExists(primary, io, entry.name);
  const observedTip = branchExistsNow ? await git(primary, io, ["rev-parse", `refs/heads/${entry.name}`]) : null;
  if ((expectedBranchTip !== undefined && !branchExistsNow) || (branchExistsNow && (observedTip?.exitCode !== 0 || !observedTip.stdout.trim() || (expectedBranchTip !== undefined && observedTip.stdout.trim() !== expectedBranchTip)))) {
    return { cleanedUp: false, gate: null, diagnostics: [{ ruleId: "FLOW-INT-28", severity: "error", message: "session branch changed or became unreadable before cleanup; develop already moved", fixHint: "preserve and inspect the session branch before deciding cleanup" }] };
  }
  const cleanupTip = observedTip?.stdout.trim();
  // Session lifecycle evidence is emitted before every fallible teardown step:
  // integration is already a fact when cleanup runs, and an early FLOW-INT-04
  // return must never lose the finished boundary — exactly-once is guaranteed
  // by the idempotent emitters across cleanup retries.
  try {
    await backfillFlowSessionStart({
      io,
      cwd: primary,
      commonGitDir: common,
      branch: entry.name,
      branchKind: entry.kind,
      openedAt: entry.openedAt,
    });
    await emitFlowSessionTerminalOnce({
      io,
      cwd: primary,
      commonGitDir: common,
      branch: entry.name,
      branchKind: entry.kind,
      phase: "finished",
      outcome: "success",
      commandName: journalEvent === "backmerge" ? "flow.backmerge" : "flow.integrate",
      at: new Date(nowIso),
      openedAt: entry.openedAt,
    });
  } catch {
  }
  let teardownRan: FlowScriptResult | null = null;
  let machineLocalCandidates: string[] = [];
  let regenerableCandidates: string[] = [];
  let machineLocalRemoved: string[] = [];
  let regenerableRemoved: string[] = [];
  let durableStateRelocated: DurableStateRelocation[] = [];
  let durableOverrideMissionIds: string[] = [];
  const durableWarnings: Diagnostic[] = [];
  const residentOutcomes: Array<{ pid: number; command: string; stopped: boolean }> = [];
  let memorySwept: string[] = [];
  let countersJournalMerged = false;
  let durableEvidenceSwept: string[] = [];
  if (worktree !== null && (await io.exists(worktree))) {
    // RFC-0035: mission durable state is authoritative before any teardown
    // step. Closed missions relocate now; a refusal is WT-GATE-01 at every
    // removal call site, with the explicit operator override journalled later.
    const durableState = await assertDurableStateSafeToRemove(worktree, primary, io);
    durableStateRelocated = durableState.relocated;
    if (!durableState.safe) {
      const message = durableState.refusal?.message ?? "mission durable state is not safe to remove";
      const fixHint = durableState.refusal?.fixHint ?? "resolve the mission state before removal";
      if (!allowDurableStateRemoval) {
        return {
          cleanedUp: false,
          gate: null,
          diagnostics: [{ ruleId: "WT-GATE-01", severity: "error", message, fixHint }],
        };
      }
      durableOverrideMissionIds = durableState.missions.map((mission) => mission.id);
      durableWarnings.push({
        ruleId: "WT-GATE-01",
        severity: "warning",
        message: `${message} — removing anyway because --allow-durable-state-removal was passed`,
        fixHint: "the override is journalled; do not treat this as evidence preservation",
      });
    }
    // RFC-0034 step 1: stop resident processes rooted in the worktree —
    // the directory is about to be deleted, so they cannot continue
    // meaningfully; pid/command/outcome are recorded and surfaced.
    const {inspectResidentProcesses, stopResidentProcesses} = await import("../resident-processes.ts");
    processScan = await inspectResidentProcesses(worktree);
    const firstStop = await stopResidentProcesses(processScan);
    residentOutcomes.push(...firstStop);
    // RFC-0034 steps 2-3: carry session memory and check counters into the
    // primary checkout before removal; swept sources are dropped so the
    // durable-evidence scan below does not re-block the pending removal.
    const memory = await sweepSessionMemory(worktree, primary, io);
    memorySwept = memory.swept;
    const counters = await mergeCountersJournal(worktree, primary, io);
    countersJournalMerged = counters.merged;
    // RFC-0034: a directory git no longer registers as a worktree at this
    // path is a pure leftover shell — git-based scans and `git worktree
    // remove` cannot operate on it, so those steps skip to the leftover
    // removal below while the filesystem carry-over above still ran.
    if (entry.owner.kind === "task") {
      // Preserve BEFORE the first ignored-path scan, not only before the
      // teardown hook: the plugin hides .forge/task/ behind a self-ignoring
      // .gitignore (RFC-1509), so the payload is ignored-visible and scans as
      // default-protected — without an existing archive the match exclusion
      // can never apply and teardown deadlocks against its own preservation
      // step. Archival here is byte-exact idempotent and conflict-checked by
      // plan() either way, so the refusal shape for genuine conflicts is
      // unchanged; the post-hook re-verification still guards any payload
      // mutation after this point.
      try { await preserveTaskFiles(common, worktree, entry.owner.id, io); }
      catch (error) {
        return { cleanedUp: false, gate: null, diagnostics: [{ ruleId: "FLOW-INT-04", severity: "error", message: String(error), fixHint: "preserve the task payload and resolve the archive conflict before cleanup" }] };
      }
    }
    const liveRegistration = (await worktreeList(primary, io)).some((item) => item.path === worktree);
    if (liveRegistration) {
      let ignoredScan = await scanIgnoredRemovalPaths(
        worktree,
        false,
        entry.owner.kind === "task" ? join(common, "forge", "tasks", entry.owner.id) : undefined,
      );
      // F-0495/F-0065: generic durable-evidence carry-over — every durable
      // verdict the dedicated sweeps do not own (missions relocation, session
      // memory, the counters journal) is preserved into the primary checkout
      // before the blocking verdict below. Content files copy absence-checked
      // (the content-addressed CAS verification), jsonl journals line-merge;
      // a copy failure refuses cleanup fail-closed instead of losing evidence.
      const durableToSweep = ignoredScan.protected
        .filter((item) =>
          item.class === "durable-evidence" &&
          !item.path.startsWith("missions/") &&
          !item.path.startsWith(".agents/memory") &&
          item.path !== "docs/.index/checks/counters.jsonl")
        .map((item) => item.path);
      if (durableToSweep.length > 0) {
        try {
          const sweep = await sweepDurableEvidence(worktree, primary, durableToSweep, io);
          durableEvidenceSwept = [...sweep.copied, ...sweep.merged];
        } catch (error) {
          return {
            cleanedUp: false,
            gate: null,
            diagnostics: [{
              ruleId: "FLOW-INT-04",
              severity: "error",
              message: `durable-evidence carry-over failed before teardown: ${error instanceof Error ? error.message : String(error)}`,
              fixHint: "preserve the named evidence into the primary checkout by hand, then re-run flow.integrate — develop already moved",
            }],
          };
        }
        // The sweep changed the surface — re-scan so the blocking verdict
        // below evaluates post-carry-over state, never the pre-sweep one.
        ignoredScan = await scanIgnoredRemovalPaths(
          worktree,
          false,
          entry.owner.kind === "task" ? join(common, "forge", "tasks", entry.owner.id) : undefined,
        );
      }
      machineLocalCandidates = ignoredScan.machineLocal.map((item) => item.path);
      regenerableCandidates = ignoredScan.regenerable.map((item) => item.path);
      const liveMachineLocal = await liveMachineLocalVerdicts(worktree, ignoredScan.machineLocal);
      const guardManagedDurable = ignoredScan.protected.filter((item) => item.class === "durable-evidence" && item.path.startsWith("missions/"));
      const protectedVerdicts = [
        ...ignoredScan.protected.filter((item) => !guardManagedDurable.includes(item)),
        ...liveMachineLocal,
      ];
      if (protectedVerdicts.length > 0) {
        return {
          cleanedUp: false,
          gate: null,
          diagnostics: [groupedIgnoredDiagnostic(worktree, ignoredScan.verdicts.map((item) => liveMachineLocal.find((live) => live.path === item.path) ?? item))],
          // F-0495/F-0065: evidence already carried over must stay visible in
          // the refusal report — the operator reads which durable paths are
          // safe in the primary even though protected paths still block.
          ...(durableEvidenceSwept.length > 0 ? { durableEvidenceSwept } : {}),
        };
      }
    }
    // RFC-1509 Q-16: preserve BEFORE the teardown hook — a `git clean -fdx`
    // teardown would destroy .forge/task/ with the rest of the worktree.
    if (entry.owner.kind === "task") {
      try {
        await preserveTaskFiles(common, worktree, entry.owner.id, io);
      } catch (error) {
        return {
          cleanedUp: false,
          gate: null,
          diagnostics: [
            {
              ruleId: "FLOW-INT-04",
              severity: "error",
              message: `could not preserve .forge/task/ for ${entry.owner.id}: ${error instanceof Error ? error.message : String(error)}`,
              fixHint: `copy ${worktree}/.forge/task/ aside by hand, then re-run flow.integrate — develop already moved`,
            },
          ],
        };
      }
    }
    const teardown = await runFlowScript(io, "worktree-teardown", {
      primary,
      cwd: worktree,
      env: { FLOW_PRIMARY: primary, FLOW_BRANCH: entry.name, FLOW_ACTION: "integrate" },
    });
    teardownRan = teardown;
    if (teardown.status === "failed") {
      return {
        cleanedUp: false,
        gate: teardown,
        diagnostics: [
          {
            ruleId: "FLOW-INT-04",
            severity: "error",
            message: `hooks/worktree-teardown.sh refused cleanup (exit ${teardown.exitCode}): ${teardown.stderrTail}`,
            fixHint: `resolve what ${primary}/hooks/worktree-teardown.sh demands, then re-run flow.integrate — develop already moved`,
          },
        ],
      };
    }
    if (entry.owner.kind === "task" && await io.exists(join(worktree, ".forge/task")) &&
        !(await taskFilesMatchArchive(worktree, join(common, "forge", "tasks", entry.owner.id)))) {
      return { cleanedUp: false, gate: teardown, diagnostics: [{ ruleId: "FLOW-INT-04", severity: "error",
        message: "task payload changed after archival; worktree retained", fixHint: "preserve the changed task payload, then retry cleanup" }] };
    }
    // RFC-1515: `statusDirty` predicts `git worktree remove` — allowlisted
    // forge-local state is untracked-not-ignored, so a tolerated-only tree
    // still refuses removal. Delete the tolerated paths first (declared-
    // disposable state; task payloads are already preserved above); a
    // fresh check showing real entries leaves remove to report them.
    processScan = await inspectResidentProcesses(worktree);
    const afterHookStop = await stopResidentProcesses(processScan);
    residentOutcomes.push(...afterHookStop);
    // RFC-0034: a directory git no longer registers as a worktree at this
    // path is a pure leftover shell — `git worktree remove` cannot operate
    // on it (and would error), so removal skips straight to the leftover
    // branch below. This is the AC-9 resume shape: an already-integrated
    // rerun facing a recreated or never-registered directory.
    if (liveRegistration) {
      const residual = await statusDirty(worktree, io);
      if (residual.entries.length === 0 && residual.toleratedState.length > 0) {
        toleratedPathsForJournal.push(...residual.toleratedState);
        for (const rel of residual.toleratedState) {
          await rm(join(worktree, rel), { force: true, recursive: true });
        }
      }
      const remove = await removeWorktreePreservingIgnored(primary, io, worktree, false, false, entry.owner.kind === "task" ? join(common, "forge", "tasks", entry.owner.id) : undefined, allowDurableStateRemoval);
      processScan = remove.processScan ?? processScan;
      if (remove.exitCode !== 0) {
        return {
          cleanedUp: false,
          processScan,
          gate: teardown,
          diagnostics: [
            {
              ruleId: "FLOW-INT-04",
              severity: "error",
              message: `git worktree remove ${worktree} failed: ${remove.stderr.trim()}`,
              fixHint: `clear the blocker (dirty files, locks) and re-run flow.integrate to finish cleanup`,
            },
          ],
        };
      }
    }
    machineLocalRemoved = machineLocalCandidates;
    regenerableRemoved = regenerableCandidates;
    // RFC-0034 step 5/AC-5: a directory shell that survives `git worktree
    // remove` while no worktree is registered at that path is Forge's
    // leftover — remove it and warn (FLOW-INT-30) rather than leaving it
    // invisible to the operator. (The RFC table's FLOW-INT-23/24 ids were
    // taken by the RFC-0045 ownership contour after the draft — see the
    // module rules.)
    if (await io.exists(worktree)) {
      const registered = await worktreeList(primary, io);
      if (!registered.some((item) => item.path === worktree)) {
        try {
          await io.rm(worktree, { recursive: true });
          durableWarnings.push({
            ruleId: "FLOW-INT-30",
            severity: "warning",
            message: `worktree directory ${worktree} survived git worktree remove and was removed by Forge`,
            fixHint: "no action required; the directory was unregistered leftover state",
          });
        } catch (error) {
          return {
            cleanedUp: false,
            gate: teardownRan,
            processScan,
            diagnostics: [...durableWarnings, {
              ruleId: "FLOW-INT-04",
              severity: "error",
              message: `leftover worktree directory ${worktree} could not be removed: ${error instanceof Error ? error.message : String(error)}`,
              fixHint: "remove the unregistered directory by hand, then re-run flow.integrate — develop already moved",
            }],
          };
        }
      }
    }
  }
  if (branchExistsNow) {
    // RFC-1515: a vanished worktree leaves a stale `git worktree`
    // registration that pins the branch — prune it before deletion. Merged
    // state is already proven by isAncestor, so `-D` is the verified delete
    // (`-d` re-derives containment in the current worktree context, which
    // the F-0093 *.stale race corrupted).
    if (worktree !== null && !(await io.exists(worktree))) {
      await git(primary, io, ["worktree", "prune"]);
    }
    const remaining = await worktreeList(primary, io);
    if (remaining.some((item) => item.branch === entry.name)) {
      return { cleanedUp: false, gate: teardownRan, diagnostics: [{ ruleId: "FLOW-INT-04", severity: "error", message: `branch ${entry.name} is still checked out in a worktree`, fixHint: "inspect the remaining checkout before deciding cleanup" }] };
    }
    const del = await git(primary, io, ["update-ref", "-d", `refs/heads/${entry.name}`, cleanupTip!]);
    if (del.exitCode !== 0) {
      return {
        cleanedUp: false,
        gate: teardownRan,
        diagnostics: [
          {
            ruleId: "FLOW-INT-04",
            severity: "error",
            message: `conditional branch removal for ${entry.name} failed: ${del.stderr.trim()}`,
            fixHint: `verify ${entry.name} is merged into develop, then re-run flow.integrate`,
          },
        ],
      };
    }
  }
  try {
    await updateRegistry(io, common, (r) => ({
      ...r,
      branches: r.branches.filter((b) => b.name !== entry.name),
    }));
    if (durableStateRelocated.length > 0) {
      await appendJournal(io, common, {
        at: nowIso,
        event: "durable-state-relocated",
        branch: entry.name,
        sha,
        detail: `relocated closed mission state: ${durableStateRelocated.map((item) => item.id).join(", ")}`,
        missions: durableStateRelocated.map((item) => item.id),
        durableStateRelocated,
      });
    }
    if (durableOverrideMissionIds.length > 0) {
      await appendJournal(io, common, {
        at: nowIso,
        event: "durable-state-override",
        branch: entry.name,
        sha,
        detail: `operator allowed removal of durable mission state: ${durableOverrideMissionIds.join(", ")}`,
        missions: durableOverrideMissionIds,
      });
    }
  } catch (error) {
    if (error instanceof LockTimeoutError || error instanceof FlowRegistrySchemaError) {
      return {
        cleanedUp: false,
        gate: teardownRan,
        diagnostics: [
          {
            ruleId: "FLOW-07",
            severity: "error",
            message: error.message,
            fixHint: `repair or remove ${registryPath(common)} — develop already moved; re-run flow.integrate to finish cleanup`,
          },
        ],
      };
    }
    throw error;
  }
  // RFC-0034: cleanedUp equals directoryRemoved — the envelope's boolean
  // answers exactly whether the directory is gone.
  const directoryRemoved = worktree === null || !(await io.exists(worktree));
  const teardownWarnings = [...durableWarnings];
  if (residentOutcomes.length > 0) {
    const stoppedAll = residentOutcomes.every((outcome) => outcome.stopped);
    teardownWarnings.push({
      ruleId: "FLOW-INT-31",
      severity: "warning",
      message: `resident processes stopped before removal: ${residentOutcomes.map((outcome) => `${outcome.pid} (${outcome.command})${outcome.stopped ? "" : " — SIGKILL ignored, still running"}`).join(", ")}`,
      fixHint: stoppedAll
        ? "no action required; the processes were rooted in the deleted worktree"
        : "a process ignored SIGKILL and may still hold the deleted path as its working directory; inspect it by pid",
    });
  }
  return {
    cleanedUp: directoryRemoved,
    gate: teardownRan,
    diagnostics: teardownWarnings,
    processScan,
    machineLocalRemoved,
    regenerableRemoved,
    durableStateRelocated,
    residentOutcomes,
    memorySwept,
    countersJournalMerged,
    directoryRemoved,
    durableEvidenceSwept,
  };
  };
  const result = await perform();
  // RFC-0034 AC ordering step 2: the teardown outcome is journalled after
  // every attempt — completed or failed — so the journal always pairs the
  // pending integrate event with its resolution. A journal failure here
  // must not mask the teardown result; it surfaces as its own diagnostic.
  try {
    await appendJournal(io, common, {
      at: nowIso,
      event: "integrate-teardown",
      branch: entry.name,
      sha,
      detail: result.cleanedUp ? `teardown completed` : `teardown failed`,
      teardown: result.cleanedUp ? "completed" : "failed",
      ...(result.residentOutcomes !== undefined && result.residentOutcomes.length > 0
        ? { residentProcesses: result.residentOutcomes }
        : {}),
      ...(result.memorySwept !== undefined && result.memorySwept.length > 0
        ? { memorySwept: result.memorySwept }
        : {}),
      ...(result.durableEvidenceSwept !== undefined && result.durableEvidenceSwept.length > 0
        ? { durableEvidenceSwept: result.durableEvidenceSwept }
        : {}),
      countersJournalMerged: result.countersJournalMerged === true,
      directoryRemoved: result.directoryRemoved === true,
      ...(toleratedPathsForJournal.length > 0 ? { toleratedState: toleratedPathsForJournal } : {}),
    });
  } catch {
    // Journal bookkeeping never rewrites the teardown verdict.
  }
  return {...result, ...(processScan ? {processScan} : {})};
}

/**
 * RFC-0034 AC-9: an already-integrated branch whose worktree directory still
 * exists resumes the teardown sequence instead of reporting cleanedUp:true.
 * With no registry entry left, a minimal entry is synthesized — owner kind
 * defaults to session, so task-payload preservation stays fail-closed
 * through the protected-path scan.
 * Returns null when no leftover directory exists (nothing to resume).
 */
async function resumeAlreadyIntegratedTeardown(
  primary: string,
  branch: string,
  common: string,
  io: WorkspaceIO,
  allowDurableStateRemoval: boolean,
): Promise<Awaited<ReturnType<typeof cleanupIntegrated>> | null> {
  const worktrees = await worktreeList(primary, io);
  const registered = worktrees.find((w) => w.branch === branch)?.path ?? null;
  const candidate = registered ?? flowWorktreePath(primary, branch);
  if (!(await io.exists(candidate))) return null;
  const parsed = parseFlowBranch(branch);
  const developSha = (await git(primary, io, ["rev-parse", "develop"])).stdout.trim();
  const nowIso = new Date().toISOString();
  const synthesized: FlowRegistryEntry = {
    name: branch,
    kind: parsed?.kind === "fix" ? "session" : (parsed?.kind ?? "session"),
    base: "develop",
    baseSha: /^[0-9a-f]{40}$/.test(developSha) ? developSha : "0".repeat(40),
    worktree: candidate,
    owner: { kind: parsed?.kind === "task" ? "task" : "session", id: "teardown-resume" },
    brief: null,
    openedAt: nowIso,
    updatedAt: nowIso,
    held: null,
    port: null,
  };
  return cleanupIntegrated(
    primary,
    candidate,
    synthesized,
    common,
    developSha,
    io,
    nowIso,
    "integrate",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    allowDurableStateRemoval,
  );
}

/**
 * Core of flow.integrate — callable with an injected clock. Refusal paths
 * return diagnostics; `integrated`/`cleanedUp` report what really happened.
 * The exported wrapper journals every refusal (RFC-1537); this attempt body
 * stays pure.
 */
export async function integrateFlowBranch(
  repoRoot: string,
  io: WorkspaceIO,
  opts: Parameters<typeof integrateFlowBranchAttempt>[2],
): Promise<FlowIntegrateData> {
  const phaseTimings: FlowPhaseTiming[] = [];
  // RFC-0097: the startup phase accounts for runtime boot — process spawn to
  // handler entry — so the coverage wall can anchor at record start rather
  // than the first in-flow timestamp. process.uptime() is the only honest
  // measure of spawn-to-entry; every other delta in the flow is Date.now().
  phaseTimings.push({
    phase: "startup",
    attempt: 1,
    durationMs: Math.round(process.uptime() * 1000),
    disposition: "completed",
    outcome: "ok",
  });
  const enteredAt = Date.now();
  const startupMs = Math.round(process.uptime() * 1000);
  // RFC-0054: lifecycle recording observes the canonical integrate path —
  // best-effort, never a refusal source; dry-run records nothing.
  const lifecycleBranch = opts.branch;
  let lifecycleCommon: string | null = null;
  const preRecordingStart = Date.now();
  let preRecordingMs = 0;
  if (opts.dryRun !== true && lifecycleBranch !== null) {
    try {
      const { recordLifecycleBestEffort, lifecycleActor } = await import("../session-lifecycle.ts");
      lifecycleCommon = await commonGitDir(io, repoRoot);
      await recordLifecycleBestEffort(io, lifecycleCommon, {
        branch: lifecycleBranch,
        to: "integrating",
        actor: lifecycleActor(),
        detail: "flow.integrate started",
      });
    } catch {
      /* lifecycle is audit, not gate */
    }
  }
  // RFC-0097: coverage arithmetic — the wall is process lifetime (startup
  // plus in-flow time); sub-phases carrying a parent are already covered by
  // the parent span and stay out of the sum.
  const unattributed = (): number => {
    // Wall = startup + in-flow time. Anchoring at entry (not raw process
    // uptime) keeps the arithmetic honest for embedded callers whose process
    // outlives the invocation — cli-spawned runs are identical either way.
    const wall = startupMs + (Date.now() - enteredAt);
    const covered = phaseTimings.reduce(
      (acc, t) => (t.parent === undefined ? acc + t.durationMs : acc),
      0,
    );
    return Math.max(0, wall - covered);
  };
  let data: FlowIntegrateData;
  preRecordingMs = Date.now() - preRecordingStart;
  const attemptOpts = {
    ...opts,
    phaseTimings,
    timingAnchor: { enteredAt, startupMs },
  };
  try {
    data = await integrateFlowBranchAttempt(repoRoot, io, attemptOpts);
    // RFC-0097: close whatever consult segment the attempt tail left open.
    attemptOpts.signpostFlush?.();
  } catch (error) {
    attemptOpts.signpostFlush?.();
    // RFC-0097: a propagating error still carries the accumulated timings —
    // the run-record surface reads them off the error so coverage survives
    // exactly the failures where it matters most. The error rethrows unchanged.
    (error as { flowPhaseTimings?: FlowPhaseTiming[] }).flowPhaseTimings = phaseTimings;
    (error as { flowUnattributedMs?: number }).flowUnattributedMs = unattributed();
    throw error;
  }
  data.phaseTimings = phaseTimings;
  const recordingStart = Date.now();
  if (lifecycleCommon !== null && lifecycleBranch !== null) {
    try {
      const { recordLifecycleBestEffort, lifecycleActor } = await import("../session-lifecycle.ts");
      const hasError = data.diagnostics.some((d) => d.severity === "error");
      if (data.integrated === true) {
        await recordLifecycleBestEffort(io, lifecycleCommon, {
          branch: lifecycleBranch,
          to: "integrated",
          actor: lifecycleActor(),
          detail: "flow.integrate merged",
        });
      } else if (hasError) {
        await recordLifecycleBestEffort(io, lifecycleCommon, {
          branch: lifecycleBranch,
          to: "blocked",
          actor: lifecycleActor(),
          detail: `flow.integrate refused: ${data.diagnostics.find((d) => d.severity === "error")?.message.slice(0, 120) ?? "unknown"}`,
        });
      }
    } catch {
      /* lifecycle is audit, not gate */
    }
  }
  // RFC-0097: the recording phase is appended BEFORE the refusal journal
  // write so the journal snapshot carries it — otherwise the whole
  // lifecycle/journal bookkeeping span masquerades as unattributed time in
  // exactly the evidence meant to account for it. The entry's duration is
  // finalized after the write lands (the write itself is part of the phase).
  const recordingEntry = {
    phase: "recording",
    attempt: 1,
    durationMs: preRecordingMs + (Date.now() - recordingStart),
    disposition: "completed" as const,
    outcome: "ok" as const,
  };
  phaseTimings.push(recordingEntry);
  data.unattributedMs = unattributed();
  const error = data.diagnostics.find((d) => d.severity === "error");
  // RFC-0034: a landed merge is never a refusal — teardown failures journal
  // as integrate-teardown failed, so the refusal surface is for pre-merge
  // refusals only.
  if (error !== undefined && data.branch !== null && data.integrated !== true) {
    // Best-effort bookkeeping — a journal write failure never adds a refusal.
    try {
      const common = await commonGitDir(io, repoRoot);
      const sha =
        (
          await git(repoRoot, io, ["rev-parse", "--verify", "-q", `refs/heads/${data.branch}`])
        ).stdout.trim() || "unknown";
      await appendJournal(io, common, {
        event: "integrate-refusal",
        branch: data.branch,
        sha,
        detail: error.message,
        rule: error.ruleId,
        ...(data.toleratedState !== undefined ? { toleratedState: data.toleratedState } : {}),
        ...(data.toleratedDirt !== undefined ? { toleratedDirt: data.toleratedDirt } : {}),
        // RFC-1532: the refused attempt's report links here too — the journal
        // answers "which gate report belongs to this refusal" in one field.
        ...(data.gate?.reportPath ? { gateReport: data.gate.reportPath } : {}),
        // RFC-0097: the refusal journal carries the complete timing surface —
        // the attempt has ended, so nothing is still in flight.
        ...(data.phaseTimings !== undefined ? { phaseTimings: data.phaseTimings } : {}),
        ...(data.unattributedMs !== undefined ? { unattributedMs: data.unattributedMs } : {}),
      });
    } catch {
      /* journal is audit, not gate */
    }
  }
  // RFC-0097: finalize the phase — the journal write above is part of it.
  // In cold-start processes the dynamic imports here are material.
  recordingEntry.durationMs = preRecordingMs + (Date.now() - recordingStart);
  data.unattributedMs = unattributed();
  return data;
}

interface IntegrateAttemptOpts {
  branch: string | null;
  dryRun: boolean;
  /** RFC-0095: inside a dry-run, execute the three reusable verdict phases on
   * an up-to-date clean branch and persist their pass verdicts for the real
   * run to reuse (precondition failures skip, never refuse). */
  prime?: boolean;
  phaseTimings?: FlowPhaseTiming[];
  /** RFC-0097: coverage anchors captured at integrateFlowBranch entry —
   * in-flow wall derivation for embedded callers. */
  timingAnchor?: { enteredAt: number; startupMs: number };
  /** RFC-0097: the attempt publishes its segment flush here so the outer
   * wrapper can close coverage on every exit path, throws included. */
  signpostFlush?: () => void;
  now?: Date;
  onProgress?: (m: string) => void;
  /** Caller already holds the integration lock (flow.cut/fix releases). */
  lockHeld?: boolean;
  /** Test seam — shrink the lock-wait budget so a held lock refuses fast. */
  lockWaitMs?: number;
  /** Gate target — passed to the integration gate as FORGE_FLOW_TARGET. */
  target?: "develop" | "main";
  /** RFC-1528: kernel invoke port for the bounded preflight validators. */
  invoke?: ForgeInvokeCommand;
  /** RFC-1597 (F-0273): the workspace root `invoke` is bound to — defaults to
   * `repoRoot`. Owner commands that WRITE (rebase auto-resolve, post-rebase
   * regen) only use it when it equals the target worktree; an invoke bound
   * elsewhere lands generated output in the wrong checkout. Read-only
   * preflight validators keep the bound root regardless. */
  invokeRoot?: string;
  /** Test seam — overrides the standalone spawn adapter used when the invoke port is mis-bound (RFC-0045). */
  standaloneInvokeFactory?: typeof import("../standalone-invoke.ts").standaloneInvoke;
  /** RFC-1598 (F-0243): generator port bound to a checked-out conflict side.
   * The rebase auto-resolver materializes `theirs`/`ours` into a detached
   * side checkout and invokes owner commands THERE — never against the
   * mixed mid-rebase index — so a generator that resolves a module graph
   * sees a consistent tree. Production binds `standaloneInvoke`; tests pass
   * a stub factory bound to the side dir. */
  sideInvoke?: (sideDir: string) => ForgeInvokeCommand;
  /** RFC-1528: command registry for preflight resolvability. */
  commandRegistry?: CommandRegistry;
  /** RFC-1531: recreate a vanished registered worktree inside the lock. */
  reattach?: boolean;
  /** RFC-1531: delete disposable-classified dirty paths, then re-evaluate. */
  autoClean?: boolean;
  /** RFC-1531: sweep remaining dirty entries into a fixed-subject commit. */
  autocommit?: boolean;
  /** RFC-1543: seconds to wait for live foreign claim-holders on primary (default 600, 0 = fail-fast). */
  waitForeignSeconds?: number;
  /** RFC-1580: operator-accepted weakening reason (isolated weakening session only). */
  acceptWeakening?: string;
  /** RFC-0035: explicit operator override allowing mission durable state to be removed; journalled, never defaulted. */
  allowDurableStateRemoval?: boolean;
  /** RFC-0083: ignore persisted pass verdicts; fresh passing verdicts still replace them. */
  noPhaseReuse?: boolean;
  /** RFC-1589: run the expensive gate steps BEFORE acquiring integrate.lock
   * (FORGE_INTEGRATE_PRELOCK=1). Non-port entries only — port keeps the
   * under-lock sequence, as does a caller-held lock. */
  preLock?: boolean;
  /** RFC-1589 test seam — replace the develop-delta step selection. */
  deltaGateSelector?: (deltaPaths: string[]) => Promise<{ selected: string[]; total: number }>;
  /** RFC-0076 test seam — replace immutable base-authority resolution. */
  authorityResolver?: IntegrationAuthorityResolver;
  /** Internal flow.cut releases only: expectedTip pins the machine-generated release commit. */
  releaseAutomation?: { expectedTip: string };
}

/** Everything the unlocked gate phase produced that the locked tail or a
 * restart needs — the pre-lock verdict's coverage record. */
interface IntegrateGateState {
  branch: string;
  entry: FlowRegistryEntry;
  branchWorktree: string;
  /** develop tip when the sequence started (data.developBefore). */
  developBefore: string;
  /** The base the branch rebased onto and the gate diffed against (B0). */
  rebaseBase: string;
  /** Post-gate branch tip the recorded pre-lock verdict covers. */
  branchTip: string;
  freezeFingerprint: string;
  dirtyToleratedState: string[];
  toleratedDirt: Array<{ path: string; class: string }>;
  autoResolved: string[];
  /** RFC-1598: subset of autoResolved resolved by take-theirs on an
   * uncheckable side — defers correctness to the post-rebase regen fold. */
  autoResolveDeferred?: string[];
  postRebaseRegen?: PostRebaseRegenResult;
  manifestValidationDeferred: boolean;
  reattachedTo?: string;
  cleaned?: string[];
  autoCleaned?: string[];
  autocommitSha?: string;
  restoredImporters?: string[];
  staleImporterCommitSha?: string;
  gate: FlowScriptResult;
  engine: { source: "session" | "primary"; root: string };
  warnings: Diagnostic[];
  correctness: {
    status: string;
    bundlePath: string | null;
    acceptedWeakening: string | null;
    admittedBranchRfcs?: Array<{ rfcId: string; resolvedAt: string; review: string; refs: number }>;
  };
  /** RFC-0076: binding-time authority facts reused by locked verification reruns. */
  authorityBinding?: IntegrationAuthorityBinding;
}

/** The gate phase either produced a complete (refused/done) integrate data
 * or a ready state the merge tail or locked phase continues from. */
type GatePhaseResult = FlowIntegrateData | { kind: "ready"; state: IntegrateGateState };

/** RFC-1589: Phase-A attempts are bounded — two discards force locked-full. */
const MAX_PRELOCK_ATTEMPTS = 3;

type LockedPhaseResult =
  | { kind: "restart" }
  | {
      kind: "result";
      data: FlowIntegrateData;
      mode: IntegrateGateMode;
      lockHeldMs: number;
      deltaSelection?: DeltaGateSelection;
    };

async function integrateFlowBranchAttempt(
  repoRoot: string,
  io: WorkspaceIO,
  opts: IntegrateAttemptOpts,
): Promise<FlowIntegrateData> {
  const now = opts.now ?? new Date();
  let attemptNumber = 0;
  const measure = async <T>(
    phase: string,
    run: () => Promise<T>,
    failed: (result: T) => boolean = () => false,
    details: (result: T | undefined) => Partial<FlowPhaseTiming> = () => ({}),
  ): Promise<T> => {
    // RFC-0097: an open signpost segment suspends for the duration of a
    // measured phase and resumes after — segment spans never double-count
    // measured time, so coverage can sum both kinds of entries honestly.
    const suspended = suspendSegment();
    const start = Date.now();
    let result: T | undefined;
    let disposition: FlowPhaseTiming["disposition"] = "failed";
    try {
      result = await run();
      disposition = failed(result) ? "failed" : "completed";
      return result;
    } finally {
      opts.phaseTimings?.push({
        phase,
        attempt: attemptNumber,
        durationMs: Date.now() - start,
        disposition,
        outcome: disposition === "completed" ? "ok" : "refused",
        ...details(result),
      });
      resumeSegment(suspended);
    }
  };

  // RFC-0097: signpost segments attribute the straight-line consults between
  // measured phases without restructuring control flow — a segment opens at a
  // signpost, closes at the next one, and is flushed by any refusal exit.
  // Segments never overlap measured phases: the last pre-measure signpost
  // closes before measure("preflight") opens.
  let openSegment: { phase: string; startedAt: number } | null = null;
  const signpost = (phase: string | null): void => {
    const at = Date.now();
    if (openSegment !== null) {
      opts.phaseTimings?.push({
        phase: openSegment.phase,
        attempt: attemptNumber,
        durationMs: at - openSegment.startedAt,
        disposition: "completed",
        outcome: "ok",
      });
    }
    openSegment = phase === null ? null : { phase, startedAt: at };
  };
  // Suspension is shared by measure() and the verdict-cache lookup: both
  // count their own spans as phase time, so the enclosing segment must not.
  const suspendSegment = (): { phase: string; elapsedMs: number } | null => {
    if (openSegment === null) return null;
    const suspended = { phase: openSegment.phase, elapsedMs: Date.now() - openSegment.startedAt };
    openSegment = null;
    return suspended;
  };
  const resumeSegment = (suspended: { phase: string; elapsedMs: number } | null): void => {
    if (suspended !== null) {
      openSegment = { phase: suspended.phase, startedAt: Date.now() - suspended.elapsedMs };
    }
  };

  // Shadow the module-level refusal builder for the whole attempt scope:
  // every refusal exit flushes the open segment first, so attribution
  // survives the refusal paths where coverage matters most.
  const refuse = (
    ...args: Parameters<typeof moduleRefuse>
  ): ReturnType<typeof moduleRefuse> => {
    signpost(null);
    return moduleRefuse(...args);
  };

  // RFC-0097: the attempt preamble (registry/entry resolution before the gate
  // phase) is resolution work — the segment opens here, not inside the phase.
  signpost("resolve:registry");
  opts.signpostFlush = () => signpost(null);

  /** RFC-0083: reuse only a pass verdict keyed by the exact frozen tuple; otherwise execute and persist success. */
  const measuredVerdictPhase = async <T>(config: {
    phase: ReusableIntegratePhase;
    inputs: PhaseVerdictInputs;
    execute: () => Promise<T>;
    /** Whether the executed result is a successful verdict eligible for persistence. */
    passes: (result: T) => boolean;
    /** Whether the phase itself failed/refused; defaults to the inverse of passes. */
    fails?: (result: T) => boolean;
    reportPath: (result: T) => string | null | undefined;
    payload: (result: T) => unknown;
    restore: (payload: unknown) => T | null;
    cacheable?: boolean;
  }): Promise<T> => {
    const cacheable = config.cacheable !== false;
    if (!opts.noPhaseReuse && cacheable) {
      // RFC-0097: the lookup span is phase time on a hit — the enclosing
      // segment suspends BEFORE the await, or the wait lands in both the
      // segment and the phase entry. On a miss the lookup is consult glue
      // and the resumed segment absorbs it exactly once.
      const suspended = suspendSegment();
      const lookupStart = Date.now();
      const cached = await readPhaseVerdict(io, common, config.phase, config.inputs);
      if (cached !== null) {
        const restored = config.restore(cached.payload);
        if (restored !== null) {
          try {
            opts.phaseTimings?.push({
              phase: config.phase,
              attempt: attemptNumber,
              durationMs: Date.now() - lookupStart,
              disposition: "completed",
              outcome: "ok",
              reused: true,
              recordedAt: cached.recordedAt,
              freezeFingerprint: config.inputs.freezeFingerprint,
              ...(cached.reportPath !== undefined ? { reportPath: cached.reportPath } : {}),
            });
          } finally {
            resumeSegment(suspended);
          }
          opts.onProgress?.(`${config.phase}: reusing pass verdict recorded at ${cached.recordedAt}`);
          return restored;
        }
      }
      resumeSegment(suspended);
    }

    const executeStart = Date.now();
    const result = await measure(
      config.phase,
      config.execute,
      (value) => (config.fails ?? ((candidate: T) => !config.passes(candidate)))(value),
      (value) => ({
        reused: false,
        ...(value !== undefined ? { reportPath: config.reportPath(value) ?? null } : {}),
      }),
    );
    if (cacheable && config.passes(result)) {
      try {
        await writePhaseVerdict(io, common, {
          schema: "forge/phase-verdict@1",
          phase: config.phase,
          verdict: "pass",
          inputs: config.inputs,
          durationMs: Date.now() - executeStart,
          recordedAt: new Date().toISOString(),
          reportPath: config.reportPath(result) ?? null,
          payload: config.payload(result),
        });
      } catch (error) {
        opts.onProgress?.(`${config.phase}: pass verdict could not be persisted (${error instanceof Error ? error.message : String(error)})`);
      }
    }
    return result;
  };

  const branch = opts.branch ?? (await currentBranch(repoRoot, io));
  if (branch === null) {
    return refuse(
      "FLOW-INT-06",
      "no --branch given and the current worktree is not on a branch",
      "pass --branch auto/<kind>-<YYMMDD>-<NN>-<slug> explicitly",
    );
  }

  let resolved: Awaited<ReturnType<typeof resolveEntry>>;
  try {
    resolved = await resolveEntry(repoRoot, io, branch);
  } catch (error) {
    if (error instanceof FlowRegistrySchemaError) {
      return refuse(
        "FLOW-07",
        error.message,
        `repair or remove ${registryPath(await commonGitDir(io, repoRoot))}`,
      );
    }
    throw error;
  }
  const { common, entry, openBranches } = resolved;
  if (entry === null) {
    // The already-integrated idempotence below exists for flow session/task
    // branches only. A name outside the branch grammar — develop, main, or
    // any arbitrary ref — must never be whitewashed by containment: develop
    // is trivially an ancestor of itself, so without this gate every bare
    // invocation on a mainline checkout reported vacuous success.
    if (parseFlowBranch(branch) === null) {
      // RFC-0106: the refusal names what is actually open — a grammar template
      // alone left agents retrying the same wrong invocation (fleet journals
      // 2026-12: the most frequent refusal class, rising).
      const shown = openBranches.slice(0, 5);
      const fixHint = shown.length > 0
        ? `open flow branches in this repository: ${shown.map((name) => `${name} — integrate it with: forge flow.integrate --branch ${name}`).join("; ")}${openBranches.length > shown.length ? `; …and ${openBranches.length - shown.length} more` : ""}`
        : "no flow session is open in this repository — there is nothing to integrate; run flow.status to inspect the repository state";
      return refuse(
        "FLOW-INT-06",
        `${branch} is not a flow session/task branch`,
        fixHint,
        { branch },
        { openBranches },
      );
    }
    // RFC-1538: a second integrate after a successful one finds no entry —
    // report "already-integrated" (exit 0) instead of FLOW-INT-06 when the
    // journal proves the branch landed or develop already contains its tip.
    let contained = false;
    try {
      const journal = await readJournal(io, common);
      contained = journal.some(
        (e) => e.branch === branch && (e.event === "integrate" || e.event === "backmerge"),
      );
    } catch {
      contained = false;
    }
    if (!contained && (await branchExists(repoRoot, io, branch))) {
      const tip = (await git(repoRoot, io, ["rev-parse", branch])).stdout.trim();
      contained = await isAncestor(repoRoot, io, tip, "develop");
    }
    if (contained) {
      // RFC-0034 AC-9: verify the disk before reporting cleanedUp — a
      // surviving worktree directory resumes the teardown sequence.
      const primaryForResume = await primaryWorktree(io, repoRoot);
      const resumed = await resumeAlreadyIntegratedTeardown(
        primaryForResume, branch, common, io, opts.allowDurableStateRemoval === true,
      );
      if (resumed !== null) {
        return {
          branch,
          integrated: true,
          developBefore: null,
          developAfter: null,
          rebased: false,
          gate: null,
          teardown: {
            hook: resumed.gate,
            residentProcesses: resumed.residentOutcomes ?? [],
            memorySwept: resumed.memorySwept ?? [],
            durableEvidenceSwept: resumed.durableEvidenceSwept ?? [],
            countersJournalMerged: resumed.countersJournalMerged === true,
            directoryRemoved: resumed.directoryRemoved === true,
            removed: {
              machineLocal: resumed.machineLocalRemoved ?? [],
              regenerable: resumed.regenerableRemoved ?? [],
            },
            durableStateRelocated: resumed.durableStateRelocated ?? [],
          },
          cleanedUp: resumed.cleanedUp,
          disposition: "already-integrated",
          diagnostics: resumed.diagnostics,
        };
      }
      return {
        branch,
        integrated: true,
        developBefore: null,
        developAfter: null,
        rebased: false,
        gate: null,
        cleanedUp: true,
        disposition: "already-integrated",
        diagnostics: [],
      };
    }
    return refuse(
      "FLOW-INT-06",
      `${branch} is not a registered session/task branch`,
      "inspect flow.status; flow.open creates a new registered session, it does not register an existing branch. Preserve the orphan, replay its reviewed changes into a fresh session, and regenerate review/verification for the new candidate (docs/branch-model.md)",
      { branch },
    );
  }
  if (entry.kind === "fix") {
    return refuse(
      "FLOW-INT-06",
      `${branch} is a fix branch — fix branches integrate into main only through a fix release`,
      "run flow.cut inside the fix worktree (or --branch <fix branch>)",
      { branch },
    );
  }
  if (entry.held !== null) {
    return refuse(
      "FLOW-INT-11",
      `${branch} is held (${entry.held.riskCategory}): ${entry.held.reason}`,
      "run flow.unhold to return it to the normal integrate path",
      { branch },
    );
  }

  const primary = await primaryWorktree(io, repoRoot);
  const lockPath = join(common, INTEGRATE_LOCK_RELATIVE_PATH);

  // F-0202: a merged-but-uncleaned branch is a half-applied mutation and
  // outranks mutations that have not begun. A fresh integration that queues
  // for integrate.lock ahead of the owed cleanup retry multiplies the window
  // in which develop already carries the merged wave while the fleet reads
  // the half-applied session as still open — observed as a 296 s lock-wait
  // behind a foreign integration that had not even started. The completion
  // for the half-applied branch itself never trips this scan because its own
  // branch is excluded, and a journal-pending state with no surviving
  // physical remnant is de-facto complete rather than a fleet blockade.
  const halfApplied = await scanHalfAppliedTeardowns(primary, common, io);
  // A run whose target is itself half-applied IS completion work, not a
  // fresh mutation: it must never defer — otherwise two owed teardowns would
  // each wait on the other and the fleet deadlocks.
  const targetIsCompletion = halfApplied.some((h) => h.branch === branch);
  const foreignHalfApplied = targetIsCompletion
    ? []
    : halfApplied.filter((h) => h.branch !== branch);
  if (foreignHalfApplied.length > 0) {
    const debts = foreignHalfApplied
      .map((h) => `${h.branch} (${h.state}, remnants: ${h.remnants.join(", ")})`)
      .join("; ");
    return refuse(
      "FLOW-INT-32",
      `integration defers to ${foreignHalfApplied.length} half-applied teardown(s) still owed completion: ${debts} — a merged-but-uncleaned branch outranks integrations that have not begun`,
      `complete the owed teardown first with flow.integrate --branch ${foreignHalfApplied[0]!.branch} — the resume is idempotent and any agent may run it — then re-run this integration`,
      { branch },
      { halfApplied: foreignHalfApplied.map((h) => ({ branch: h.branch, sha: h.sha, state: h.state, remnants: h.remnants })) },
    );
  }

  if (opts.dryRun) {
    const live = await worktreeList(primary, io);
    const wtPath = live.find((w) => w.branch === branch)?.path ?? entry.worktree;
    if (wtPath === null || !(await io.exists(wtPath))) {
      // RFC-1531: report the reattach target --reattach would use — nothing
      // is created under --dry-run (AC-7).
      const wouldReattach =
        opts.reattach === true
          ? entry.worktree !== null && (await io.exists(dirname(entry.worktree)))
            ? entry.worktree
            : flowWorktreePath(primary, branch)
          : undefined;
      return {
        branch,
        integrated: false,
        developBefore: null,
        developAfter: null,
        rebased: false,
        gate: null,
        cleanedUp: false,
        ...(wouldReattach !== undefined ? { wouldReattach } : {}),
        diagnostics: [
          {
            ruleId: "FLOW-07",
            severity: "error",
            message:
              `registry entry for ${branch} names worktree ${wtPath}, which does not exist (vanished)` +
              (wouldReattach !== undefined
                ? ` — --reattach would recreate it at ${wouldReattach}`
                : ""),
            fixHint:
              "re-run with --reattach to recreate the worktree at its recorded path, or run flow.discard to drop the registry entry and force-delete the branch",
            data: { vanished: true, ...(wouldReattach !== undefined ? { wouldReattach } : {}) },
          },
        ],
      };
    }
    // RFC-0056: the dry-run IS the predictive preflight — one shared
    // evaluation object, pass/refuse/warn/notEvaluated per gate with stable
    // rule ids; real integration reuses the same model below instead of
    // rediscovering failures ad hoc.
    const { evaluateIntegrationPreflight, preflightRefusals } = await import("../integration-preflight.ts");
    // RFC-0090: the dry-run also evaluates the real preflight's content
    // validators (non-port entries only, as the real run) and the static
    // correctness gate from the primary install against the develop tip.
    const dryDeferManifest =
      entry.port === null &&
      opts.invoke?.manifestReceiptV1 === true &&
      (opts.invokeRoot ?? repoRoot) === wtPath &&
      (await postRebaseOwners(wtPath, io)).some((owner) => owner.command === "ecosystem.manifest.generate");
    const preflight = await evaluateIntegrationPreflight({
      worktree: wtPath,
      branch,
      io,
      base: "develop",
      sessionBase: entry.baseSha,
      mergeTopology: entry.port === null,
      ...(entry.port === null
        ? {
            contentValidation: {
              primary,
              invoke: opts.invoke,
              invokeRoot: opts.invokeRoot ?? repoRoot,
              commandRegistry: opts.commandRegistry,
              deferManifestValidation: dryDeferManifest,
              ...(opts.standaloneInvokeFactory !== undefined ? { standaloneInvokeFactory: opts.standaloneInvokeFactory } : {}),
            },
          }
        : {}),
      correctnessStatic: { primary },
    });
    const refusals = preflightRefusals(preflight);
    const dirtyGate = preflight.gates.find((g) => g.gate === "dirty-tree");
    const dirtyData = dirtyGate?.data as { entries?: Array<{ path: string; class: string }>; classes?: unknown; toleratedState?: string[] } | undefined;
    const classified = dirtyData?.entries ?? [];
    const disposable = classified.filter((c) => c.class === "disposable").map((c) => c.path);
    const toleratedState = dirtyData?.toleratedState ?? [];
    const diagnostics = [
      // Refusals first — predictive, before any mutating step.
      ...refusals.map((verdict) => ({
        ruleId: verdict.ruleId ?? "FLOW-INT-21",
        severity: "error" as const,
        message: verdict.message ?? "preflight refusal",
        ...(verdict.fixHint !== undefined ? { fixHint: verdict.fixHint } : {}),
        data: {
          predictive: true,
          gate: verdict.gate,
          ...(typeof verdict.data === "object" && verdict.data !== null ? verdict.data as Record<string, unknown> : {}),
          ...(verdict.gate === "dirty-tree" && opts.autoClean === true ? { wouldAutoClean: disposable } : {}),
          ...(verdict.gate === "dirty-tree" && opts.autocommit === true ? { wouldAutocommit: true } : {}),
        },
      })),
      // A warn-level dirty gate (disposable-only dirt) stays visible.
      ...(refusals.length === 0 && dirtyGate?.verdict === "warn"
        ? [{
            ruleId: "FLOW-INT-01",
            severity: "warning" as const,
            message: dirtyGate.message ?? "disposable dirt present",
            ...(dirtyGate.fixHint !== undefined ? { fixHint: dirtyGate.fixHint } : {}),
            data: {
              predictive: true,
              gate: "dirty-tree",
              ...(typeof dirtyGate.data === "object" && dirtyGate.data !== null ? dirtyGate.data as Record<string, unknown> : {}),
              ...(opts.autoClean === true ? { wouldAutoClean: disposable } : {}),
              ...(opts.autocommit === true ? { wouldAutocommit: true } : {}),
            },
          }]
        : []),
      // Warn-level verdicts of every other gate (teardown-safety's
      // FLOW-INT-04 prediction above all) stay visible — a warning the
      // dry-run suppresses is a refusal the real run discovers mid-flight
      // (F-0054 dry-run false confidence).
      ...preflight.gates
        .filter((g) => g.gate !== "dirty-tree" && g.verdict === "warn")
        .map((verdict) => ({
          ruleId: verdict.ruleId ?? "FLOW-INT-04",
          severity: "warning" as const,
          message: verdict.message ?? "preflight warning",
          ...(verdict.fixHint !== undefined ? { fixHint: verdict.fixHint } : {}),
          data: {
            predictive: true,
            gate: verdict.gate,
            ...(typeof verdict.data === "object" && verdict.data !== null ? verdict.data as Record<string, unknown> : {}),
          },
        })),
      // F-0494 self-sabotage predictor: while a mission workpiece exists in
      // the monorepo workspace, every pnpm spawn the preflight validators
      // make rewrites the tracked pnpm-lock.yaml — the run then refuses
      // FLOW-INT-02 on the dirt it produced itself. Read-only observation,
      // reported before any mutating step.
      ...(await (async () => {
        try {
          const missionsDir = join(wtPath, "missions");
          if (!(await io.exists(missionsDir))) return [];
          const entries = await io.readdir(missionsDir);
          const workpieces: string[] = [];
          for (const ent of entries) {
            if (!ent.isDirectory) continue;
            if (await io.exists(join(missionsDir, ent.name, "workpiece"))) {
              workpieces.push(`missions/${ent.name}/workpiece`);
            }
          }
          if (workpieces.length === 0) return [];
          return [{
            ruleId: "FLOW-INT-02",
            severity: "warning" as const,
            message:
              `${workpieces.length} mission workpiece(s) present (${workpieces.slice(0, 4).join(", ")}${workpieces.length > 4 ? ", …" : ""}) — ` +
              `pnpm-backed preflight validators will rewrite the tracked pnpm-lock.yaml and the rebase will refuse FLOW-INT-02 on the run's own dirt`,
            fixHint:
              "archive the closed missions before integrating (or restore pnpm-lock.yaml when the diff is pure importer/peer churn) — the workpiece importer is a workspace member by design, so any pnpm invocation rewrites the lockfile while it exists",
            data: { predictive: true, gate: "dirty-tree", missionWorkpieces: workpieces },
          }];
        } catch {
          return [];
        }
      })()),
    ];
    // RFC-0095: --prime executes the three reusable verdict phases through
    // the lexically in-scope measuredVerdictPhase closure — the same closure
    // the real run uses, so lookup, persistence and timing semantics cannot
    // diverge. Every precondition failure skips; priming never refuses.
    let primeReport: FlowIntegrateData["prime"];
    if (opts.prime === true) {
      const primePhases: NonNullable<FlowIntegrateData["prime"]>["phases"] = [];
      const skip = (reason: string): NonNullable<FlowIntegrateData["prime"]> => ({
        status: "skipped",
        reason,
        ...(primePhases.length > 0 ? { phases: primePhases } : {}),
      });
      primeReport = await (async (): Promise<NonNullable<FlowIntegrateData["prime"]>> => {
        if (entry.port !== null) {
          return skip("port entries have no reusable review-evidence phase — nothing to prime");
        }
        if (refusals.length > 0) {
          return skip(`preflight refusal present: ${refusals[0]!.ruleId ?? "see diagnostics"} (${refusals[0]!.gate} gate)`);
        }
        const developRes = await git(primary, io, ["rev-parse", "develop"]);
        const branchRes = await git(primary, io, ["rev-parse", branch]);
        if (developRes.exitCode !== 0 || branchRes.exitCode !== 0) {
          return skip("develop or branch tip unreadable");
        }
        const primeBase = developRes.stdout.trim();
        const primeTip = branchRes.stdout.trim();
        const ancestor = await git(primary, io, ["merge-base", "--is-ancestor", primeBase, primeTip]);
        if (ancestor.exitCode !== 0) {
          return skip(`develop moved: branch does not contain develop tip ${primeBase.slice(0, 12)}`);
        }
        // RFC-0095 review r1 F-04: the ancestor check alone does not predict
        // reaching the reusable phases — the real run refuses merge-topology
        // branches before rebase (FLOW-INT-21), so priming them is
        // deterministic waste. Mirror the cheap structural check exactly.
        const mergeCount = await git(wtPath, io, ["rev-list", "--merges", "--count", `${primeBase}..HEAD`]);
        // RFC-0095 review r2 F-11: unreadable topology evidence fails CLOSED —
        // the real run refuses exactly this case (FLOW-INT-21).
        if (mergeCount.exitCode !== 0) {
          return skip("branch topology evidence unreadable — the real run refuses this case before the reusable phases");
        }
        if (mergeCount.stdout.trim() !== "0") {
          return skip("branch contains merge commits — the real run refuses linearization before the reusable phases (FLOW-INT-21)");
        }
        // RFC-0095 review r1 F-03: the precondition is freeze-VISIBILITY, not
        // the remediation dirt class — a disposable-class scratch.log is still
        // hashed into the fingerprint, so any remediation of it invalidates
        // the primed tuple and the priming cost is wasted deterministically.
        // The freeze's own exclusion predicate is the only honest test.
        // RFC-0095 review r1 F-10: the scan must be fresh — the predictive
        // preflight's dirty-tree data is stale by the time priming reaches the
        // freeze (validators may self-dirty the worktree in between), so
        // re-scan the porcelain status here, immediately before use.
        // RFC-0095 review r3 F-03: the scan oracle is the SAME hardened
        // statusDirty the real dirty gate uses — raw porcelain is blind to
        // validator-planted self-hiding .gitignore rules (CX-142/CX-167/CX-r22),
        // and anything the scan misses but the freeze hashes is deterministic
        // priming waste when the real run refuses or remediation invalidates
        // the tuple. statusDirty throws on evidence refusal — fail-closed by
        // construction; the catch maps it to a skip, never a refusal.
        const scanFreezeVisibleDirt = async (): Promise<Array<{ path: string; class: string }> | null> => {
          let dirty: Awaited<ReturnType<typeof statusDirty>>;
          try {
            dirty = await statusDirty(wtPath, io);
          } catch {
            return null;
          }
          if (dirty.vanished) return null;
          // RFC-0095 review r2 F-03 residual: visibility must mirror the freeze
          // exactly. The freeze skips disposable-cache paths during the walk but
          // RE-INCLUDES tracked cache files — so an untracked (`??`) entry under
          // a cache path is invisible, while every tracked-state entry there
          // (modified, staged, deleted) is hashed and therefore visible.
          const classifiedScan = classifyDirtyTree(dirty.entries);
          return classifiedScan.filter((c, i) => {
            if (c.path === ".git") return false;
            const xy = dirty.entries[i]!.slice(0, 2);
            if (xy === "??" && isDisposableCachePath(c.path)) return false;
            return true;
          });
        };
        const freezeVisibleDirt = await scanFreezeVisibleDirt();
        if (freezeVisibleDirt === null) {
          return skip("worktree status evidence unreadable — priming would guess at the freeze boundary");
        }
        if (freezeVisibleDirt.length > 0) {
          const first = freezeVisibleDirt[0]!;
          return skip(
            `worktree dirty in freeze-visible paths: ${first.path} (${first.class})` +
            (freezeVisibleDirt.length > 1 ? ` +${freezeVisibleDirt.length - 1} more` : ""),
          );
        }
        let primeFingerprint: string;
        try {
          primeFingerprint = await worktreeFreeze(wtPath);
        } catch (error) {
          return skip(`worktree changed during freeze: ${error instanceof Error ? error.message : String(error)}`);
        }
        // RFC-0095 review r2 F-10 residual: persistent dirt created in the
        // scan-to-freeze window is invisible to the end-of-run fingerprint
        // recheck because BOTH hashes include it — only a second scan after
        // the freeze closes that window.
        const postFreezeDirt = await scanFreezeVisibleDirt();
        if (postFreezeDirt === null) {
          return skip("worktree status evidence unreadable after freeze — priming would guess at the freeze boundary");
        }
        if (postFreezeDirt.length > 0) {
          const first = postFreezeDirt[0]!;
          return skip(
            `worktree dirty in freeze-visible paths: ${first.path} (${first.class})` +
            (postFreezeDirt.length > 1 ? ` +${postFreezeDirt.length - 1} more` : ""),
          );
        }
        // RFC-0095 review r1 F-07: the real run computes owners with the
        // verification base — the count must predict what it will execute.
        const regenerationOwners = (await postRebaseOwners(wtPath, io, { verificationBase: primeBase })).length;
        // The input surface — resolved through the exact expressions the real
        // run evaluates inside integrateGatePhase (RFC-0095 design: divergence
        // here is the silent-failure mode, priming succeeds and never reuses).
        const primeGateMode: IntegrateGateMode | undefined =
          opts.preLock === true && entry.port === null && opts.lockHeld !== true ? "pre-lock" : undefined;
        const { resolveGateEngine } = await import("../gate-engine.ts");
        const engine = await resolveGateEngine(wtPath, primary, io);
        const authorityResult = await resolveIntegrationAuthority(io, {
          primary,
          baseSha: primeBase,
          candidateSha: primeTip,
          ...(opts.authorityResolver !== undefined ? { resolver: opts.authorityResolver } : {}),
          ...(opts.releaseAutomation !== undefined ? { releaseAutomation: "flow.cut" as const } : {}),
        });
        if (authorityResult.kind === "refusal") {
          return skip(`authority resolution refused: ${authorityResult.diagnostic.ruleId}`);
        }
        const authorityBinding = authorityResult.kind === "ready" ? authorityResult.binding : undefined;
        const hookAuthority = authorityRootResolutionForSync(primary);
        const gateScriptPath = join(hookAuthority.root, "hooks", "integration-gate.sh");
        const verdictInputBase = {
          freezeFingerprint: primeFingerprint,
          branchTip: primeTip,
          rebaseBase: primeBase,
        };

        // Phase 1 — review-evidence-gate (mirrors the real run, except
        // provenGeneratedPaths is empty: no regeneration ran here, and the
        // exemption set is monotone — a pass without it implies a pass with it).
        const {
          evaluateIntegrationReviewEvidence,
          REVIEW_EVIDENCE_GATE_SCRIPT_PATH,
        } = await import("../../rfc/review-evidence-gate.ts");
        let reviewsDir: string | null = null;
        try {
          reviewsDir = loadForgeConfig(wtPath).bindings?.paths?.reviewsDir ?? "docs/reviews";
        } catch {
          reviewsDir = null;
        }
        const reviewInputs = {
          ...verdictInputBase,
          gateScriptSha256: await scriptIdentitySha256(io, REVIEW_EVIDENCE_GATE_SCRIPT_PATH),
        };
        // RFC-0095 review r1 F-05/F-08: outcome truth comes from an execute
        // sentinel inside the closure call, not an existence precheck — a cache
        // hit never invokes execute, a restore-rejected payload re-executes and
        // is reported as the fresh execution it is. Persistence is re-verified
        // after the closure returns.
        let reviewExecuted = false;
        const reviewStart = Date.now();
        const reviewEvidence = await measuredVerdictPhase({
          phase: "review-evidence-gate",
          inputs: reviewInputs,
          execute: () => {
            reviewExecuted = true;
            return evaluateIntegrationReviewEvidence({
              workspaceRoot: wtPath,
              base: primeBase,
              head: primeTip,
              reviewsDir,
              provenGeneratedPaths: new Set<string>(),
            });
          },
          passes: (result) => result.failures.length === 0 && result.terminalViolations.length === 0,
          reportPath: () => null,
          payload: (result) => ({ required: result.required, requiredAdrs: result.requiredAdrs, unverifiable: result.unverifiable }),
          restore: (payload) => {
            if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
            const record = payload as { required?: unknown; unverifiable?: unknown };
            if (!Array.isArray(record.required) || record.required.some((id) => typeof id !== "string")) return null;
            const requiredAdrs = (record as { requiredAdrs?: unknown }).requiredAdrs;
            if (requiredAdrs !== undefined && (!Array.isArray(requiredAdrs) || requiredAdrs.some((id) => typeof id !== "string"))) return null;
            if (record.unverifiable !== false) return null;
            return {
              required: [...record.required],
              requiredAdrs: Array.isArray(requiredAdrs) ? [...requiredAdrs] : [],
              unverifiable: false,
              failures: [],
              terminalViolations: [],
            };
          },
        });
        if (reviewEvidence.terminalViolations.length > 0 || reviewEvidence.failures.length > 0) {
          primePhases.push({
            phase: "review-evidence-gate",
            outcome: "refused",
            ruleId: reviewEvidence.terminalViolations.length > 0 ? "FLOW-INT-22" : "FLOW-INT-21",
            durationMs: Date.now() - reviewStart,
          });
          return {
            status: "skipped",
            reason: `review-evidence-gate refused as the real run would (${reviewEvidence.terminalViolations.length > 0 ? "FLOW-INT-22" : "FLOW-INT-21"}); nothing persisted for it`,
            phases: primePhases,
          };
        }
        const reviewPersisted = (await readPhaseVerdict(io, common, "review-evidence-gate", reviewInputs)) !== null;
        primePhases.push({
          phase: "review-evidence-gate",
          outcome: !reviewExecuted ? "reused" : reviewPersisted ? "ok" : "not-persisted",
          durationMs: Date.now() - reviewStart,
        });

        // Phase 2 — repository-gate.
        const gateInputs = {
          ...verdictInputBase,
          gateScriptSha256: await scriptIdentitySha256(
            io,
            gateScriptPath,
            `mode=${primeGateMode ?? "legacy"};target=${opts.target ?? "develop"};engine=${engine.source}`,
          ),
        };
        let gateExecuted = false;
        const gateStart = Date.now();
        const gate = await measuredVerdictPhase({
          phase: "repository-gate",
          cacheable: hookAuthority.containmentProven,
          inputs: gateInputs,
          execute: () => {
            gateExecuted = true;
            return runFlowScript(io, "integration-gate", {
              primary,
              cwd: engine.root,
              env: {
                FLOW_PRIMARY: primary,
                FLOW_BRANCH: branch,
                FLOW_BASE_SHA: primeBase,
                FORGE_FLOW_TARGET: opts.target ?? "develop",
                ...(authorityBinding !== undefined ? authorityBinding.hookEnv : {}),
                ...(primeGateMode !== undefined ? { FORGE_GATE_MODE: primeGateMode } : {}),
              },
            });
          },
          passes: (result) => result.status !== "failed",
          reportPath: (result) => result.reportPath,
          payload: (result) => result,
          restore: (payload) => {
            if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
            const record = payload as Partial<FlowScriptResult>;
            if (record.status !== "done" && record.status !== "skipped") return null;
            if (!("exitCode" in record) || (record.exitCode !== null && typeof record.exitCode !== "number")) return null;
            if (typeof record.stderrTail !== "string" || typeof record.stdout !== "string") return null;
            if (record.reportPath !== undefined && record.reportPath !== null && typeof record.reportPath !== "string") return null;
            return {
              status: record.status,
              exitCode: record.exitCode,
              stderrTail: record.stderrTail,
              stdout: record.stdout,
              ...(record.reportPath !== undefined ? { reportPath: record.reportPath } : {}),
            };
          },
        });
        if (gate.status === "failed") {
          primePhases.push({
            phase: "repository-gate",
            outcome: "refused",
            ruleId: "FLOW-INT-05",
            durationMs: Date.now() - gateStart,
            ...(gate.reportPath !== undefined ? { reportPath: gate.reportPath } : {}),
          });
          return {
            status: "skipped",
            reason: `repository-gate refused as the real run would (FLOW-INT-05); nothing persisted for it`,
            phases: primePhases,
          };
        }
        const gatePersisted = (await readPhaseVerdict(io, common, "repository-gate", gateInputs)) !== null;
        primePhases.push({
          phase: "repository-gate",
          outcome: !gateExecuted ? "reused" : gatePersisted ? "ok" : hookAuthority.containmentProven ? "not-persisted" : "uncacheable",
          durationMs: Date.now() - gateStart,
          ...(gate.reportPath !== undefined ? { reportPath: gate.reportPath } : {}),
        });

        // Phase 3 — correctness-gate.
        const { runCorrectnessStep } = await import("../correctness-step.ts");
        const correctnessAuthority = authorityRootResolutionForSync(primary);
        const correctnessCliPath = authorityBinding?.correctnessCliPath ??
          join(correctnessAuthority.root, "node_modules", ".bin", "forge");
        const correctnessInputs = {
          ...verdictInputBase,
          gateScriptSha256: await scriptIdentitySha256(io, correctnessCliPath),
        };
        const correctnessCacheable = opts.acceptWeakening === undefined &&
          (authorityBinding !== undefined || correctnessAuthority.containmentProven);
        let correctnessExecuted = false;
        const correctnessStart = Date.now();
        const correctness = await measuredVerdictPhase({
          phase: "correctness-gate",
          cacheable: correctnessCacheable,
          inputs: correctnessInputs,
          execute: () => {
            correctnessExecuted = true;
            return runCorrectnessStep(io, {
              primary,
              worktree: wtPath,
              base: primeBase,
              ...(authorityBinding !== undefined ? { authorityCliPath: authorityBinding.correctnessCliPath } : {}),
              ...(opts.acceptWeakening ? { acceptWeakening: opts.acceptWeakening } : {}),
            });
          },
          passes: (result) => result.refusal === undefined && (result.status === "pass" || result.status === "exempt"),
          fails: (result) => result.refusal !== undefined,
          reportPath: (result) => result.bundlePath,
          payload: (result) => result,
          restore: (payload) => {
            if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
            const record = payload as {
              status?: unknown;
              bundlePath?: unknown;
              acceptedWeakening?: unknown;
              refusal?: unknown;
              warning?: unknown;
            };
            const status: "pass" | "exempt" | null = record.status === "pass" ? "pass" : record.status === "exempt" ? "exempt" : null;
            if (status === null) return null;
            if (record.refusal !== undefined) return null;
            if (!("bundlePath" in record) || (record.bundlePath !== null && typeof record.bundlePath !== "string")) return null;
            if (!("acceptedWeakening" in record) || (record.acceptedWeakening !== null && typeof record.acceptedWeakening !== "string")) return null;
            if (record.warning !== undefined && (record.warning === null || typeof record.warning !== "object" || Array.isArray(record.warning))) return null;
            return {
              status,
              bundlePath: typeof record.bundlePath === "string" ? record.bundlePath : null,
              acceptedWeakening: typeof record.acceptedWeakening === "string" ? record.acceptedWeakening : null,
              ...(record.warning !== undefined ? { warning: record.warning as Diagnostic } : {}),
            };
          },
        });
        if (correctness.refusal !== undefined || (correctness.status !== "pass" && correctness.status !== "exempt")) {
          primePhases.push({
            phase: "correctness-gate",
            outcome: "refused",
            ruleId: "FLOW-INT-18",
            durationMs: Date.now() - correctnessStart,
            ...(correctness.bundlePath !== undefined ? { reportPath: correctness.bundlePath } : {}),
          });
          return {
            status: "skipped",
            reason: `correctness-gate refused as the real run would (FLOW-INT-18); nothing persisted for it`,
            phases: primePhases,
          };
        }
        const correctnessPersisted = (await readPhaseVerdict(io, common, "correctness-gate", correctnessInputs)) !== null;
        primePhases.push({
          phase: "correctness-gate",
          outcome: !correctnessExecuted ? "reused" : correctnessPersisted ? "ok" : correctnessCacheable ? "not-persisted" : "uncacheable",
          durationMs: Date.now() - correctnessStart,
          ...(correctness.bundlePath !== undefined ? { reportPath: correctness.bundlePath } : {}),
        });

        // Mid-run re-check — mirrors the real run's FLOW-INT-28 freeze
        // recheck. The delete is store hygiene: a tuple-keyed entry under a
        // moved tuple is unreachable either way, but the store stays legible.
        const tipAfter = await git(primary, io, ["rev-parse", branch]);
        let moved = tipAfter.exitCode !== 0 || tipAfter.stdout.trim() !== primeTip;
        // RFC-0095 review r1 F-09: develop moving mid-prime strands the entries
        // under the old rebaseBase — unreachable forever; report honestly.
        const developAfter = await git(primary, io, ["rev-parse", "develop"]);
        const developMoved = developAfter.exitCode !== 0 || developAfter.stdout.trim() !== primeBase;
        if (!moved) {
          try {
            moved = (await worktreeFreeze(wtPath)) !== primeFingerprint;
          } catch {
            moved = true;
          }
        }
        if (moved || developMoved) {
          await deletePhaseVerdict(io, common, "review-evidence-gate", reviewInputs);
          await deletePhaseVerdict(io, common, "repository-gate", gateInputs);
          await deletePhaseVerdict(io, common, "correctness-gate", correctnessInputs);
          return {
            status: "skipped",
            reason: developMoved && !moved
              ? "develop moved during priming — the verdicts written above were deleted; they would be unreachable under the old rebaseBase anyway"
              : "branch changed during priming — the verdicts written above were deleted; they would be unreachable under the moved tuple anyway",
            phases: primePhases,
          };
        }
        // RFC-0095 review r1 F-05: top-level primed asserts persistence, not
        // mere execution — if every phase failed to persist (or is deliberately
        // uncacheable), nothing exists for the real run to reuse and the report
        // must say so.
        const persistedCount = primePhases.filter((p) => p.outcome === "ok" || p.outcome === "reused").length;
        if (persistedCount === 0) {
          return {
            status: "skipped",
            reason: "every phase passed but nothing was persisted — verdicts are uncacheable in this configuration or the store writes failed",
            phases: primePhases,
          };
        }
        return {
          status: "primed",
          ...(primeGateMode !== undefined ? { gateMode: primeGateMode } : { gateMode: "legacy" }),
          freezeFingerprint: primeFingerprint,
          branchTip: primeTip,
          rebaseBase: primeBase,
          regenerationOwners,
          phases: primePhases,
        };
      })();
      if (primeReport.status === "primed") {
        const persisted = primeReport.phases?.filter((p) => p.outcome === "ok" || p.outcome === "reused").length ?? 0;
        opts.onProgress?.(`prime: ${persisted} pass verdict(s) available for reuse under the frozen tuple`);
      } else {
        opts.onProgress?.(`prime: skipped — ${primeReport.reason ?? "unknown"}`);
      }
    }

    return {
      branch,
      integrated: false,
      developBefore: null,
      developAfter: null,
      rebased: false,
      gate: null,
      cleanedUp: false,
      ...(toleratedState.length > 0 ? { toleratedState } : {}),
      ...(primeReport !== undefined ? { prime: primeReport } : {}),
      // RFC-0056 AC-2: the structured gate surface — pass/refuse/warn/
      // notEvaluated with stable rule ids — rides the dry-run envelope.
      preflight: {
        evaluatedAt: preflight.evaluatedAt,
        inputGeneration: preflight.inputGeneration,
        gates: preflight.gates,
      },
      diagnostics,
    };
  }

  await io.mkdir(join(common, "forge"));

  // Steps 0–5 under the integration lock (or inside the caller's lock when
  // lockHeld — flow.cut holds it across the whole release).
  //
  // RFC-1589: the sequence is factored into integrateGatePhase (everything
  // up to and including the correctness gate) + integrateMergeTail (the
  // primary-clean check and fast-forward) so FORGE_INTEGRATE_PRELOCK can
  // run the expensive phase before acquiring integrate.lock and hold the
  // lock only for revalidation, a develop-delta gate, and the merge.
  const rebaseOnto = async (
    worktree: string,
    target: string,
    partial: { branch: string; developBefore: string },
  ): Promise<FlowIntegrateData | { autoResolved: string[]; autoResolveDeferred: string[] }> => {
    const autoResolved: string[] = [];
    const autoResolveDeferred: string[] = [];
    let rebase = await git(worktree, io, ["rebase", target]);
    let guard = 0;
    while (rebase.exitCode !== 0 && guard++ < 8) {
      const conflicts = await git(worktree, io, ["diff", "--name-only", "--diff-filter=U"]);
      const paths = conflicts.stdout
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      const { classifyRebaseConflicts } = await import("../preflight.ts");
      const verdict = await classifyRebaseConflicts(worktree, io, paths);
      const resolvable =
        paths.length > 0 &&
        verdict.nonGenerated.length === 0 &&
        verdict.owners.length === paths.length;
      if (!resolvable) {
        await git(worktree, io, ["rebase", "--abort"]);
        return rebaseConflictRefusal(
          worktree,
          io,
          rebase,
          paths,
          partial,
          verdict.owners.length > 0 ? " — mixed generated/non-generated conflict set" : "",
        );
      }
      // RFC-1598 (F-0243): run each owner generator inside a fully
      // checked-out side — never against the mixed mid-rebase index, where
      // a module-resolving generator loads a broken graph. `theirs`
      // (REBASE_HEAD, the branch commit being replayed) is preferred
      // because the branch's tooling produced the artifact; `ours` (the
      // rebase target tip) is the fallback. The side checkout lands inside
      // the worktree so `pnpm exec` resolves the worktree's install while
      // the checked-out pnpm-workspace.yaml keeps the spawned engine bound
      // to the side tree. A side the generator cannot run on falls through
      // to the next; a side whose generator ran and refused fails hard.
      const sideInvoke = (dir: string) =>
        opts.sideInvoke?.(dir) ??
        standaloneInvoke(
          io,
          dir,
          verdict.owners.map((o) => o.command),
        );
      let lastGenError: string | null = null;
      let resolved = false;
      const sides: Array<{ name: "theirs" | "ours"; ref: string }> = [
        { name: "theirs", ref: "REBASE_HEAD" },
        { name: "ours", ref: target },
      ];
      for (const side of sides) {
        const sha = await git(worktree, io, ["rev-parse", side.ref]);
        if (sha.exitCode !== 0) continue;
        const sideDir = join(worktree, `.flow-side-${side.name}-${guard}`);
        // A prior attempt may have left evidence here. Never remove an
        // existing side checkout without an explicit preservation decision.
        if (await io.exists(sideDir)) {
          throw new Error(`temporary worktree already exists and requires inspection: ${sideDir}`);
        }
        const add = await git(worktree, io, [
          "worktree",
          "add",
          "--detach",
          sideDir,
          sha.stdout.trim(),
        ]);
        if (add.exitCode !== 0) continue;
        try {
          const invoker = sideInvoke(sideDir);
          let sideFailed = false;
          const staged: string[] = [];
          for (const o of verdict.owners) {
            const regen = await invoker(o.command, o.flags);
            if (regen.ok === false || (regen.exitCode !== undefined && regen.exitCode !== 0)) {
              lastGenError = `${o.path}: ${o.command} — ${regen.summary ?? `exit ${regen.exitCode}`}`;
              sideFailed = true;
              break;
            }
            let regenerated: string;
            try {
              regenerated = await io.readFile(join(sideDir, o.path));
            } catch {
              lastGenError = `${o.path}: ${o.command} produced no output on the ${side.name} side`;
              sideFailed = true;
              break;
            }
            // RFC-1545 AC-4: a successful generator that left conflict
            // markers behind must not be committed — escalate like a
            // failure.
            if (/^(<{7}|={7}|>{7})/m.test(regenerated)) {
              lastGenError = `${o.path}: ${o.command} left conflict markers in the regenerated output`;
              sideFailed = true;
              break;
            }
            await io.writeFile(join(worktree, o.path), regenerated);
            await git(worktree, io, ["add", "--", o.path]);
            opts.onProgress?.(
              `conflict: ${o.path} — regenerated via ${o.command} on the ${side.name} side`,
            );
            staged.push(o.path);
          }
          if (!sideFailed) {
            autoResolved.push(...staged);
            resolved = true;
            break;
          }
        } finally {
          const removal = await removeWorktreePreservingIgnored(worktree, io, sideDir, true);
          if (removal.exitCode !== 0) throw new Error(`temporary worktree cleanup refused: ${removal.stderr}`);
        }
      }
      if (!resolved && lastGenError === null) {
        // Neither side could be checked out — take-theirs and defer
        // correctness to the post-rebase regen fold (RFC-1598 AC-4).
        for (const o of verdict.owners) {
          // `git checkout --theirs` is blocked by the agent-session git
          // wrapper — materialize the stage-3 (theirs) blob through the
          // read-only `git show` + io write instead (RFC-1545).
          const theirs = await git(worktree, io, ["show", `:3:${o.path}`]);
          if (theirs.exitCode === 0) {
            await io.writeFile(join(worktree, o.path), theirs.stdout);
          }
          await git(worktree, io, ["add", "--", o.path]);
          autoResolved.push(o.path);
          autoResolveDeferred.push(o.path);
        }
        opts.onProgress?.(
          `conflict: ${paths.join(", ")} — no side checkable; took theirs, deferring regeneration to post-rebase fold`,
        );
      }
      if (!resolved && lastGenError !== null) {
        await git(worktree, io, ["rebase", "--abort"]);
        return refuse(
          "FLOW-INT-02",
          `auto-resolve of generated conflict failed: ${lastGenError}`,
          "resolve the rebase inside the session worktree manually, commit, and re-run flow.integrate",
          partial,
        );
      }
      rebase = await git(worktree, io, ["-c", "core.editor=true", "rebase", "--continue"]);
    }
    if (rebase.exitCode !== 0) {
      const conflicts = await git(worktree, io, ["diff", "--name-only", "--diff-filter=U"]);
      const paths = conflicts.stdout
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      await git(worktree, io, ["rebase", "--abort"]);
      return rebaseConflictRefusal(worktree, io, rebase, paths, partial);
    }
    return { autoResolved, autoResolveDeferred };
  };

  const regenManifests = async (
    worktree: string,
    partial: { branch: string; developBefore: string; rebased: boolean; baseSha: string },
  ): Promise<PostRebaseRegenResult | FlowIntegrateData | null> => {
    const owners = await postRebaseOwners(worktree, io, { verificationBase: partial.baseSha });
    // RFC-1602: docs.archive defers its invalidated owner inventory into
    // .git/forge/deferred-regen.json — the fold sweeps it here so the
    // archive command returns in seconds. Deferred owners carry their
    // recorded flags; their full artifact path set joins the owned set.
    const deferred = await consumeDeferredRegen({ workspaceRoot: worktree });
    const extraOwnedPaths: string[] = [];
    if (deferred) {
      for (const owner of deferred.record.owners) {
        const ownedPaths = owner.artifactPaths.filter((p) => !p.includes("*"));
        extraOwnedPaths.push(...ownedPaths);
        if (!owners.some((o) => o.command === owner.command)) {
          owners.push({
            path: ownedPaths[0] ?? owner.command,
            command: owner.command,
            flags: owner.flags,
          });
        }
      }
      sortPostRebaseOwners(owners);
    }
    if (owners.length === 0) return null;
    // RFC-1597 (F-0273): the kernel invoke port runs owner commands at the
    // CALLER's workspace root — for flow.cut and any primary-side integrate
    // that root is the primary, so generated writes land there uncommitted
    // while the worktree fold sees no diff (and step (5) then refuses
    // FLOW-INT-03 on the heal's own collateral). The kernel invoke is used
    // only when the caller IS this worktree; otherwise the standalone spawn
    // targets the worktree directly — skipped when it cannot run there.
    const kernelBoundHere = opts.invoke !== undefined && (opts.invokeRoot ?? repoRoot) === worktree;
    const invoker = kernelBoundHere
      ? opts.invoke!
      : standaloneInvoke(io, worktree, [
          ...owners.map((o) => o.command),
          "ecosystem.manifest.validate",
        ]);
    // RFC-1574: the standalone fallback spawns `pnpm exec forge <owner>` in
    // the worktree — without an installed forge there it cannot run, and the
    // owners are skipped rather than refused.
    const notRunnable =
      !kernelBoundHere && !(await io.exists(join(worktree, "node_modules", ".bin", "forge")))
        ? new Set(owners.map((o) => o.command))
        : undefined;
    const regen = await regenerateAfterRebase({
      branchWorktree: worktree,
      io,
      invoke: invoker,
      owners,
      extraOwnedPaths,
      baseSha: partial.baseSha,
      onProgress: opts.onProgress,
      ...(notRunnable ? { notRunnable } : {}),
    });
    if ("refused" in regen) {
      return refuse("FLOW-INT-12", regen.message, regen.fixHint, partial);
    }
    // Consume the record only when every deferred owner actually ran — a
    // notRunnable-skipped owner keeps the record for a runnable fold.
    if (deferred) {
      const pending = deferred.record.owners.filter((o) => !regen.ran.includes(o.command));
      if (pending.length === 0) {
        clearDeferredRegen(deferred.file);
      } else {
        opts.onProgress?.(
          `deferred regen: ${pending.map((o) => o.command).join(", ")} skipped here — record kept for a runnable fold`,
        );
      }
    }
    return regen;
  };

  const integrateGatePhase = async (gateModeEnv?: IntegrateGateMode): Promise<GatePhaseResult> => {
    attemptNumber += 1;
    signpost("resolve:branch-topology");
    const developBefore = (await git(primary, io, ["rev-parse", "develop"])).stdout.trim();
    const hasBranch = await branchExists(primary, io, branch);

    // Rerun/resume: develop already contains the branch tip (or the
    // branch ref is gone) — nothing to move; clean up outside the lock.
    let resume = !hasBranch;
    let branchTip: string | null = null;
    if (hasBranch) {
      branchTip = (await git(primary, io, ["rev-parse", branch])).stdout.trim();
      resume = await isAncestor(primary, io, branchTip, "develop");
    }
    if (resume) {
      return {
        branch,
        integrated: true,
        developBefore,
        developAfter: developBefore,
        rebased: false,
        gate: null,
        cleanedUp: false,
        diagnostics: [],
      };
    }

    if (opts.releaseAutomation !== undefined && branchTip !== opts.releaseAutomation.expectedTip) {
      return refuse(
        "FLOW-INT-29",
        `release automation expected the machine-generated commit ${opts.releaseAutomation.expectedTip}, but ${branch} entered integration at ${branchTip ?? "an unreadable tip"}`,
        "discard the mutated release branch and re-run flow.cut; never hand-edit a release automation branch before integration",
        { branch, developBefore, rebased: false },
      );
    }

    // RFC-1538: post-lock revalidation — the registry observed pre-lock can
    // have changed while this run waited on the integration lock (F-0138:
    // a racing integrate's teardown deleted entry+worktree under us).
    const liveRegistry = await readRegistry(io, common);
    const liveEntry = liveRegistry.branches.find((b) => b.name === branch);
    if (liveEntry === undefined) {
      // Registration vanished mid-wait. Contained work already landed → the
      // winner completed; report idempotently. Otherwise mid-teardown.
      const liveBranch = await branchExists(primary, io, branch);
      const liveContained =
        liveBranch &&
        (await isAncestor(
          primary,
          io,
          (await git(primary, io, ["rev-parse", branch])).stdout.trim(),
          "develop",
        ));
      if (liveContained || !liveBranch) {
        // RFC-0034 AC-9: a surviving worktree directory means teardown is
        // unfinished — report the resume contract (cleanedUp:false, no
        // diagnostics) so the outer flow re-runs cleanup outside the lock
        // instead of claiming cleanedUp:true without looking at the disk.
        const worktreesNow = await worktreeList(primary, io);
        const leftoverPath =
          worktreesNow.find((w) => w.branch === branch)?.path ?? flowWorktreePath(primary, branch);
        if (await io.exists(leftoverPath)) {
          return {
            branch,
            integrated: true,
            developBefore,
            developAfter: developBefore,
            rebased: false,
            gate: null,
            cleanedUp: false,
            diagnostics: [],
          };
        }
        return {
          branch,
          integrated: true,
          developBefore,
          developAfter: developBefore,
          rebased: false,
          gate: null,
          cleanedUp: true,
          disposition: "already-integrated",
          diagnostics: [],
        };
      }
      return refuse(
        "FLOW-INT-15",
        `registry entry for ${branch} vanished while waiting on the integration lock, but the branch is not contained in develop (mid-teardown state)`,
        "run flow.status for the live view; recover the orphaned entry with flow.discard",
        { branch, developBefore },
      );
    }

    // (2) the branch worktree must exist and be clean.
    const worktrees = await worktreeList(primary, io);
    // `live` is the worktree git currently associates with the branch — a
    // STALE registration keeps naming the dead recorded path until pruned,
    // so `live !== null` does not prove the directory exists.
    const live = worktrees.find((w) => w.branch === branch)?.path ?? null;
    let branchWorktree = live ?? liveEntry.worktree;
    let reattachedTo: string | undefined;
    // Occupied: the recorded path exists on disk but git associates no live
    // worktree with the branch — a foreign tree squats there.
    const occupied =
      live === null && liveEntry.worktree !== null && (await io.exists(liveEntry.worktree));
    const vanished = !occupied && (branchWorktree === null || !(await io.exists(branchWorktree)));
    if (opts.reattach === true && occupied) {
      return refuse(
        "FLOW-INT-17",
        `registry worktree path ${liveEntry.worktree} exists on disk but is not a worktree of ${branch} (occupied)`,
        "remove or rename the occupant, then re-run flow.integrate --reattach",
        { branch, developBefore },
        { occupied: true },
      );
    }
    if (opts.reattach === true && vanished) {
      // RFC-1531 --reattach: recreate the vanished worktree inside the lock,
      // before the dirty/preflight checks. The recorded registry path is
      // preferred when its parent exists (operators learned that location);
      // the canonical <repo>@<branch> sibling is the fallback.
      const recorded = liveEntry.worktree;
      const target =
        recorded !== null && (await io.exists(dirname(recorded)))
          ? recorded
          : flowWorktreePath(primary, branch);
      // F-0093: a vanished worktree can leave a stale `git worktree`
      // registration that pins the branch — prune before adding (mirrors
      // cleanupIntegrated's ordering).
      await git(primary, io, ["worktree", "prune"]);
      const add = await worktreeAdd(primary, io, target, branch);
      if (add.exitCode !== 0) {
        return refuse(
          "FLOW-INT-17",
          `git worktree add ${target} ${branch} failed: ${add.stderr.trim()}`,
          "resolve the git error (stale registration? occupied path?) and re-run flow.integrate --reattach",
          { branch, developBefore },
        );
      }
      reattachedTo = target;
      branchWorktree = target;
      opts.onProgress?.(`reattached ${branch} at ${target}`);
    }
    if (branchWorktree === null || !(await io.exists(branchWorktree))) {
      return refuse(
        "FLOW-INT-15",
        `registry entry for ${branch} names worktree ${branchWorktree}, which does not exist (vanished mid-teardown state — the branch is not contained in develop)`,
        "re-run with --reattach to recreate the worktree, or run flow.status for the live view and flow.discard to drop the entry",
        { branch, developBefore },
        { vanished: true },
      );
    }
    signpost("dirty-consult");
    let dirty = await statusDirty(branchWorktree, io);
    if (dirty.toleratedState.length > 0) {
      opts.onProgress?.(`tolerated forge-local state: ${dirty.toleratedState.join(", ")}`);
    }

    // RFC-1544 AC-2: referent-aware importer-prune resolution — before any
    // remediation, so --autocommit can never sweep a foreign mission's live
    // importer into a commit. `foreign-open-mission` restores the committed
    // importer subtree (never a whole-file checkout — sibling lockfile diffs
    // keep their own classification); `importer-prune-stale` accepts the
    // prune as cleanup and commits it so dead residue stops churning.
    let restoredImporters: string[] | undefined;
    let staleImporterCommitSha: string | undefined;
    if (dirty.entries.some((line) => line.slice(3).trim() === "pnpm-lock.yaml")) {
      const { classifyDirt, resolveImporterReferents } = await import("../preflight.ts");
      const pruneVerdict = await classifyDirt(
        branchWorktree,
        io,
        dirty.entries,
        { runGit: git },
        [],
        (ids) => resolveImporterReferents(branchWorktree, io, ids),
      );
      const lockTolerated = pruneVerdict.tolerated.find((t) => t.path === "pnpm-lock.yaml");
      if (
        lockTolerated?.class === "foreign-open-mission" &&
        lockTolerated.missionIds !== undefined
      ) {
        // ADR-0130: write HEAD verbatim — the diff already classified as
        // importer churn end-to-end (strict prune, or prune + induced
        // `optional: true`/`packages:`/`snapshots:` additions via the
        // extended classifier), so the committed file is the canonical
        // state and a whole-file restore reverts exactly that churn. A
        // block splice would leave the induced additions behind, which
        // is what used to land in the sweep commit.
        const head = await git(branchWorktree, io, ["show", "HEAD:pnpm-lock.yaml"]);
        if (head.exitCode === 0) {
          await io.writeFile(join(branchWorktree, "pnpm-lock.yaml"), head.stdout);
          restoredImporters = lockTolerated.missionIds;
          opts.onProgress?.(
            `restored foreign mission importer(s): ${lockTolerated.missionIds.map((id) => `missions/${id}/workpiece`).join(", ")}`,
          );
          dirty = await statusDirty(branchWorktree, io);
        }
      } else if (lockTolerated?.class === "importer-prune-stale") {
        const add = await git(branchWorktree, io, ["add", "pnpm-lock.yaml"]);
        const commit =
          add.exitCode === 0
            ? await gitCommit(
                branchWorktree,
                io,
                ["commit", "-m", "chore(flow): prune stale mission importer"],
                "integrate",
              )
            : add;
        if (commit.exitCode === 0) {
          staleImporterCommitSha = (
            await git(branchWorktree, io, ["rev-parse", "HEAD"])
          ).stdout.trim();
          opts.onProgress?.(
            `committed stale importer prune ${staleImporterCommitSha.slice(0, 9)} (${(lockTolerated.missionIds ?? []).map((id) => `missions/${id}/workpiece`).join(", ")})`,
          );
          dirty = await statusDirty(branchWorktree, io);
        }
      }
    }

    // RFC-0036: install artifacts are not session work. Remove node_modules
    // debris before the dirty verdict and report it separately from opt-in
    // --auto-clean. A failed removal simply leaves the entry in the verdict,
    // which then refuses FLOW-INT-01 through the ordinary fail-closed path.
    let cleaned: string[] | undefined;
    if (dirty.entries.length > 0) {
      const installArtifacts = classifyDirtyTree(dirty.entries).filter(
        (entry) => entry.class === "disposable" && containsNodeModulesSegment(entry.path),
      );
      if (installArtifacts.length > 0) {
        cleaned = [];
        for (const entry of installArtifacts) {
          try {
            await rm(join(branchWorktree, entry.path), { force: true, recursive: true });
            cleaned.push(entry.path);
            opts.onProgress?.(`cleaned install artifact: ${entry.path}`);
          } catch (error) {
            opts.onProgress?.(
              `install artifact cleanup could not delete ${entry.path}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        dirty = await statusDirty(branchWorktree, io);
      }
    }

    // RFC-1531 remediation flags — before the dirty checks: --auto-clean
    // deletes ONLY disposable-class paths (closed allowlist — a work-class
    // member in the set deletes nothing and still refuses FLOW-INT-01, and
    // an importer-prune lockfile refuses too: restoring/committing it is a
    // content decision, AC-4), then --autocommit sweeps the remainder into
    // the fixed-subject commit. Remediation failures refuse FLOW-INT-17.
    let autoCleaned: string[] | undefined;
    let autocommitSha: string | undefined;
    if (dirty.entries.length > 0 && (opts.autoClean === true || opts.autocommit === true)) {
      const { classifyDirtyEntries } = await import("../preflight.ts");
      const classified = await classifyDirtyEntries(branchWorktree, io, dirty.entries);
      // Pass = AUTO_CLEAN_PASS_CLASSES (tolerated family incl. the RFC-1537
      // regenerable classes) or disposable. Blocker = work or importer-prune
      // — AC-4 names importer-prune a refusal class: restoring/committing a
      // lockfile is a content decision, never a cleanup step.
      const blocker = classified.filter(
        (c) => c.class !== "disposable" && !AUTO_CLEAN_PASS_CLASSES.includes(c.class),
      );
      if (opts.autoClean === true) {
        // A blocker refuses only when nothing downstream will commit it:
        // with --autocommit also set, work members sweep into the commit —
        // the RFC's composed order is clean → commit → integrate.
        if (blocker.length > 0 && opts.autocommit !== true) {
          return refuse(
            "FLOW-INT-01",
            `worktree ${branchWorktree} has ${blocker.length} uncommitted change(s) outside the disposable set: ${blocker
              .slice(0, 10)
              .map((b) => `${b.path} (${b.class})`)
              .join(", ")} — --auto-clean deletes nothing on a mixed set`,
            "commit or revert the work-class entries inside the session worktree, or re-run with --autocommit to sweep them into a commit",
            { branch, developBefore, toleratedState: dirty.toleratedState },
            {
              entries: classified,
              classes: summarizeClasses(classified),
              toleratedState: dirty.toleratedState,
            },
          );
        }
        const toDelete = classified.filter((c) => c.class === "disposable");
        autoCleaned = [];
        for (const entry of toDelete) {
          try {
            await rm(join(branchWorktree, entry.path), { force: true, recursive: true });
            autoCleaned.push(entry.path);
            opts.onProgress?.(`auto-clean: deleted ${entry.path}`);
          } catch (error) {
            return refuse(
              "FLOW-INT-17",
              `--auto-clean could not delete ${entry.path}: ${error instanceof Error ? error.message : String(error)}`,
              "delete the path manually inside the session worktree, then re-run flow.integrate",
              { branch, developBefore, autoCleaned },
            );
          }
        }
        dirty = await statusDirty(branchWorktree, io);
      }
      if (opts.autocommit === true && dirty.entries.length > 0) {
        // Stage exactly the remaining entry paths — never `git add -A`:
        // tolerated FORGE_STATE paths are journaled, never committed.
        const paths = dirty.entries.map((line) => line.slice(3).trim());
        const add = await git(branchWorktree, io, ["add", "-A", "--", ...paths]);
        if (add.exitCode !== 0) {
          return refuse(
            "FLOW-INT-17",
            `--autocommit staging failed: ${add.stderr.trim()}`,
            "inspect the session worktree state, then re-run flow.integrate",
            { branch, developBefore, autoCleaned },
          );
        }
        const commit = await gitCommit(
          branchWorktree,
          io,
          ["commit", "-m", SWEEP_COMMIT_SUBJECT],
          "integrate",
        );
        if (commit.exitCode !== 0) {
          return refuse(
            "FLOW-INT-17",
            `--autocommit commit failed: ${commit.stderr.trim()}`,
            "the staging stays for the operator to inspect — resolve and commit or reset inside the session worktree, then re-run",
            { branch, developBefore, autoCleaned },
          );
        }
        autocommitSha = (await git(branchWorktree, io, ["rev-parse", "HEAD"])).stdout.trim();
        opts.onProgress?.(
          `autocommit: swept ${paths.length} path(s) into ${autocommitSha.slice(0, 9)} (${SWEEP_COMMIT_SUBJECT})`,
        );
        dirty = await statusDirty(branchWorktree, io);
      }
    }
    // RFC-0056 AC-3: real integration reuses the same preflight evaluation
    // model as the dry-run rather than a divergent ad-hoc sequence — the
    // approval verdict comes out of the shared object, the input generation
    // is captured for the post-rebase delta report (AC-4), and the predictive
    // review verdict is visible before the rebase without hard-refusing on
    // evidence a rebase could still supply.
    signpost("resolve:preflight-assembly");
    const { evaluateIntegrationPreflight, preflightVerdictOf, evidenceInputGenerationDelta } = await import("../integration-preflight.ts");
    // Defensive degrade: when the preflight evidence surface itself is
    // unreadable the integrate sequence keeps its pre-RFC-0056 behavior —
    // downstream checks refuse with their own stable diagnostics rather than
    // crashing inside an evaluation that was never the gate.
    let preflight: Awaited<ReturnType<typeof evaluateIntegrationPreflight>>;
    try {
      preflight = await evaluateIntegrationPreflight({
        worktree: branchWorktree,
        branch,
        io,
        base: "develop",
        sessionBase: entry.baseSha,
        mergeTopology: entry.port === null,
      });
    } catch {
      preflight = {
        branch,
        evaluatedAt: new Date().toISOString(),
        inputGeneration: { headSha: "", statusFingerprint: "", base: "develop" },
        gates: [],
      };
    }
    const approvalGate = preflightVerdictOf(preflight, "implementation-approval");
    if (approvalGate?.verdict === "refuse") {
      const reused = (approvalGate.data as { diagnostics?: unknown[] } | undefined)?.diagnostics;
      if (Array.isArray(reused) && reused.length > 0) return { branch, integrated: false, developBefore, developAfter: null,
        rebased: false, gate: null, cleanedUp: false, diagnostics: reused as never };
    }
    // Approval parity only when the preflight itself degraded: the evaluated
    // verdict is the reused surface, the ad-hoc call the fallback — never
    // both (RFC-0056 AC-3).
    if (approvalGate === undefined) {
      const approval = await evaluateImplementationApproval({workspaceRoot: branchWorktree, base: "develop", head: "HEAD", sessionBase: entry.baseSha});
      if (approval.length) return { branch, integrated: false, developBefore, developAfter: null,
        rebased: false, gate: null, cleanedUp: false, diagnostics: approval };
    }
    // RFC-1537: declared regenerable dirt tolerated on this attempt —
    // surfaced in data + journaled on integrate/refusal, never committed.
    let toleratedDirt: Array<{ path: string; class: string }> = [];
    // RFC-1599: primary dirt rows with live-session attribution — warning
    // surfaced in the diagnostics collector below, never a refusal.
    let foreignDirt: Array<{ path: string; owningSession: string | null }> = [];
    // RFC-1528: bounded preflight — dirty-tree checks with lockfile
    // classification, then the four validators that used to fire only inside
    // the expensive integration gate. Non-port path only (port entries keep
    // their own FLOW-INT-09/10 semantics); first failure refuses before the
    // rebase and before the gate spawns.
    let manifestValidationDeferred = false;
    // RFC-0099 (F-0127): friction.validate deferred to the rebased candidate.
    let frictionValidationDeferred: import("../preflight.ts").PreRebaseDeferral | undefined;
    // RFC-0104: the preflight assembly proper ends here — evaluation, approval
    // and deferral consults are done. Everything after this signpost is
    // inter-measured-phase glue of the gate sequence, not assembly.
    signpost("resolve:gate-consults");
    if (entry.port === null) {
      manifestValidationDeferred =
        opts.invoke?.manifestReceiptV1 === true &&
        (opts.invokeRoot ?? repoRoot) === branchWorktree &&
        (await postRebaseOwners(branchWorktree, io)).some(
          (owner) => owner.command === "ecosystem.manifest.generate",
        );
      const { runIntegratePreflight } = await import("../preflight.ts");
      const preflight = await measure(
        "preflight",
        async () =>
          runIntegratePreflight({
            onSubPhase: (name, durationMs) => {
              opts.phaseTimings?.push({
                phase: `preflight:${name}`,
                attempt: attemptNumber,
                durationMs,
                disposition: "completed",
                outcome: "ok",
                parent: "preflight",
              });
            },
            onForeignWait: (info) => {
              opts.phaseTimings?.push({
                phase: "foreign-wait",
                attempt: attemptNumber,
                durationMs: info.waitedMs,
                disposition: "completed",
                outcome: "ok",
                ...(info.waitedFor !== undefined ? { waitedFor: info.waitedFor } : {}),
                budgetMs: info.budgetMs,
                endedBy: info.endedBy,
                parent: "preflight",
              });
            },
            primary,
            branchWorktree,
            branch,
            io,
            worktreeDirty: dirty,
            invoke: opts.invoke,
            invokeRoot: opts.invokeRoot ?? repoRoot,
            deferManifestValidation: manifestValidationDeferred,
            commandRegistry: opts.commandRegistry,
            waitForeignSeconds: opts.waitForeignSeconds,
            onProgress: opts.onProgress,
            standaloneInvokeFactory: opts.standaloneInvokeFactory,
          }),
        (result) => !result.ok,
      );
      toleratedDirt = preflight.tolerated;
      foreignDirt = preflight.foreignDirt ?? [];
      frictionValidationDeferred = preflight.frictionValidationDeferred;
      if (frictionValidationDeferred !== undefined) opts.onProgress?.(frictionValidationDeferred.message);
      for (const skipped of preflight.skipped) {
        opts.onProgress?.(
          skipped.reason === "no-invoke"
            ? `preflight: ${skipped.check} skipped — no invoke port (standalone CLI)`
            : `preflight: ${skipped.check} skipped — command not in the live inventory`,
        );
      }
      for (const t of preflight.tolerated) {
        opts.onProgress?.(`tolerated regenerable state: ${t.path} (${t.class})`);
      }
      if (!preflight.ok && preflight.refuse) {
        const refusal = refuse(
          preflight.refuse.ruleId,
          preflight.refuse.message,
          preflight.refuse.fixHint,
          {
            branch,
            developBefore,
            toleratedState: dirty.toleratedState,
            toleratedDirt: preflight.tolerated,
            reattachedTo,
            autoCleaned,
            autocommitSha,
            restoredImporters,
            staleImporterCommitSha,
          },
          preflight.refuse.data,
        );
        // RFC-1599: the same foreignDirt rows that warn on the pass path ride
        // a FLOW-INT-03 refusal as a warning diagnostic — attribution is
        // audit, never the refusal's cause.
        const refusalRows = preflight.refuse.data?.foreignDirt as
          Array<{ path: string; owningSession: string | null }> | undefined;
        if (refusalRows !== undefined && refusalRows.length > 0) {
          refusal.diagnostics.push(foreignDirtWarning(refusalRows));
        }
        return refusal;
      }
    } else if (dirty.entries.length > 0) {
      // Port path keeps its own refusal surface but the same regenerable
      // classes still tolerate (RFC-1537) — an importer-materializing port
      // worktree is no harder to integrate than a session one.
      const { classifyDirt } = await import("../preflight.ts");
      const verdict = await classifyDirt(branchWorktree, io, dirty.entries);
      toleratedDirt = verdict.tolerated;
      for (const t of verdict.tolerated) {
        opts.onProgress?.(`tolerated regenerable state: ${t.path} (${t.class})`);
      }
      if (verdict.unattributed.length > 0) {
        const entries = verdict.unattributed.map((line) => {
          const path = line.slice(3).trim();
          return { path, class: classifyDirtyPath(path) };
        });
        return refuse(
          "FLOW-INT-01",
          `worktree ${branchWorktree} has ${verdict.unattributed.length} uncommitted change(s): ${verdict.unattributed.slice(0, 10).join(", ")}` +
            (verdict.tolerated.length > 0
              ? ` — tolerated regenerable state: ${verdict.tolerated.map((t) => `${t.path} (${t.class})`).join(", ")}`
              : "") +
            (dirty.toleratedState.length > 0
              ? ` — tolerated forge-local state: ${dirty.toleratedState.join(", ")}`
              : ""),
          "commit or revert the uncommitted changes inside the session worktree, or remediate with --auto-clean / --autocommit, then re-run",
          {
            branch,
            developBefore,
            toleratedState: dirty.toleratedState,
            toleratedDirt: verdict.tolerated,
            reattachedTo,
            autoCleaned,
            autocommitSha,
            restoredImporters,
            staleImporterCommitSha,
          },
          {
            entries,
            classes: summarizeClasses(entries),
            toleratedState: dirty.toleratedState,
          },
        );
      }
    }

    // Port entries (RFC-1490): develop must not have moved since the port
    // opened, and the tip must be the fixed-message merge whose second
    // parent is port.mainSha. No rebase — that would linearize the merge.
    if (entry.port !== null) {
      if (developBefore !== entry.baseSha) {
        return refuse(
          "FLOW-INT-10",
          `develop moved to ${developBefore.slice(0, 9)} since the port branch opened (base ${entry.baseSha.slice(0, 9)})`,
          "run flow.backmerge --redo to reopen the port on the new develop tip",
          { branch, developBefore },
        );
      }
      const expectedSubject = `release ${entry.port.tags.join(", ")} → develop`;
      const parents = await git(branchWorktree, io, ["rev-list", "--parents", "-1", "HEAD"]);
      const parts = parents.stdout.trim().split(/\s+/);
      const subject = (await git(branchWorktree, io, ["log", "-1", "--format=%s"])).stdout.trim();
      if (parts.length !== 3 || parts[2] !== entry.port.mainSha || subject !== expectedSubject) {
        return refuse(
          "FLOW-INT-09",
          `port tip is not the back-merge commit — expected merge '${expectedSubject}' with second parent ${entry.port.mainSha.slice(0, 9)}`,
          "commit the resolved merge inside the port worktree with git commit --no-edit, or run flow.backmerge --redo",
          { branch, developBefore },
        );
      }
    }

    // (2d) RFC-1600 AC-3: duplicate-governance-id preflight — the branch's
    // new artifacts must not collide with ids develop already carries
    // (file families + rule literals). Refusal only, never auto-renumber;
    // port entries keep their merge shape and skip the scan.
    if (entry.port === null) {
      const { scanDuplicateGovernanceIds } = await import("../dup-id-scan.ts");
      const dups = await measure(
        "duplicate-id-scan",
        () => scanDuplicateGovernanceIds(primary, io, "develop", branch),
      );
      if (!dups.complete) {
        return refuse(
          "FLOW-INT-19",
          `duplicate governance-id evidence is unreadable on ${branch} — refusing fail-closed instead of treating a partial scan as clean`,
          "repair the git object/tree evidence for develop and the branch, then re-run flow.integrate",
          { branch, developBefore },
        );
      }
      const duplicates = [...dups.fileIds, ...dups.ruleIds];
      if (duplicates.length > 0) {
        return refuse(
          "FLOW-INT-19",
          `duplicate governance id(s) on ${branch}: ${duplicates
            .map((d) => `${d.id} (branch: ${d.onBranch}; develop: ${d.onDevelop})`)
            .join("; ")}`,
          "renumber the branch artifacts via the family's next-id, regenerate the index surfaces, then re-run flow.integrate — allocation races are prevented by forge/rfc-reservations.yaml",
          { branch, developBefore },
          { duplicates },
        );
      }
    }

    // (3) rebase onto the current develop — never for port entries.
    // RFC-1538: a conflict confined to generated artifacts resolves via its
    // owner command (checkout --theirs + regenerate + continue) — the
    // generated-file doctrine applied inside the rebase path; anything else
    // still refuses FLOW-INT-02 for a human.
    const rebaseBase = (await git(primary, io, ["rev-parse", "develop"])).stdout.trim();
    if (entry.port === null) {
      const mergeCount = await git(branchWorktree, io, [
        "rev-list",
        "--merges",
        "--count",
        `${rebaseBase}..HEAD`,
      ]);
      if (mergeCount.exitCode !== 0) {
        return refuse(
          "FLOW-INT-21",
          "the branch topology is unreadable — independent-review freshness cannot be proven before rebase",
          "repair the branch git evidence surface, then re-run flow.integrate",
          { branch, developBefore },
        );
      }
      if (mergeCount.stdout.trim() !== "0") {
        return refuse(
          "FLOW-INT-21",
          "the branch contains merge commits — rebasing would linearize merge-only semantic changes before review freshness could judge them",
          // RFC-0099 (review r1 N-2): the same escape the dry-run names.
          (await import("../../rfc/review-evidence-gate.ts")).dropMergeFixHint(
            (await git(branchWorktree, io, ["rev-list", "--merges", `${rebaseBase}..HEAD`])).stdout.split("\n").map((l) => l.trim()).filter(Boolean),
          ),
          { branch, developBefore },
        );
      }
    }
    let autoResolved: string[] = [];
    let autoResolveDeferred: string[] = [];
    if (entry.port === null) {
      const rebased = await measure(
        "rebase",
        () => rebaseOnto(branchWorktree, "develop", { branch, developBefore }),
        (result) => "diagnostics" in result,
      );
      if ("diagnostics" in rebased) return rebased;
      autoResolved = rebased.autoResolved;
      autoResolveDeferred = rebased.autoResolveDeferred;
    }

    // (3b) RFC-1574/RFC-0029: regenerate derived manifests immediately after
    // the rebase. Owner execution is the only evidence that can prove a
    // generated artifact mutation; the review-freshness gate therefore runs
    // after this step and receives exactly the paths re-rendered here.
    let postRebaseRegen: PostRebaseRegenResult | undefined;
    if (entry.port === null) {
      const regen = await measure(
        "regeneration",
        () =>
          regenManifests(branchWorktree, {
            branch,
            developBefore,
            rebased: true,
            baseSha: rebaseBase,
          }),
        (result) => result !== null && "diagnostics" in result,
      );
      if (regen !== null && "diagnostics" in regen) return regen;
      if (
        manifestValidationDeferred &&
        (regen === null || !regen.ran.includes("ecosystem.manifest.generate"))
      ) {
        return refuse(
          "FLOW-INT-12",
          "the deferred ecosystem manifest owner was unavailable after rebase",
          "restore the manifest owner and re-run flow.integrate",
          { branch, developBefore, rebased: true },
        );
      }
      postRebaseRegen = regen ?? undefined;
      // RFC-0099: the post-rebase half of the F-0127 deferral — the inherited
      // friction registry is judged again on the rebased candidate, at full
      // strength, before the freeze.
      if (frictionValidationDeferred !== undefined) {
        const { revalidateDeferredFrictions } = await import("../preflight.ts");
        const refusal = await revalidateDeferredFrictions({
          primary,
          branchWorktree,
          io,
          invoke: opts.invoke,
          invokeRoot: opts.invokeRoot ?? repoRoot,
          commandRegistry: opts.commandRegistry,
          ...(opts.standaloneInvokeFactory !== undefined ? { standaloneInvokeFactory: opts.standaloneInvokeFactory } : {}),
        });
        if (refusal !== null) {
          return refuse(refusal.ruleId, refusal.message, refusal.fixHint, { branch, developBefore, rebased: true }, refusal.data);
        }
      }
    }

    // RFC-0056 AC-4: the post-rebase evidence input generation is compared
    // against the preflight generation — the delta report names exactly which
    /// inputs changed between evaluation and the frozen candidate.
    let evidenceInputDelta: { changedInputs: string[]; before: string; after: string } | undefined;
    if (entry.port === null) {
      try {
        const delta = await evidenceInputGenerationDelta(io, branchWorktree, preflight.inputGeneration);
        if (delta.changed) {
          evidenceInputDelta = {
            changedInputs: delta.changedInputs,
            before: `${preflight.inputGeneration.headSha.slice(0, 12)}/${preflight.inputGeneration.statusFingerprint.slice(0, 12)}`,
            after: `${delta.after.headSha.slice(0, 12)}/${delta.after.statusFingerprint.slice(0, 12)}`,
          };
        }
      } catch {
        evidenceInputDelta = undefined;
      }
    }

    // Freeze after rebase/regeneration and before review and verification.
    let freezeFingerprint: string;
    let frozenTip: string;
    try {
      freezeFingerprint = await worktreeFreeze(branchWorktree);
      const tip = await git(primary, io, ["rev-parse", branch]);
      if (tip.exitCode !== 0) throw new Error("branch tip unreadable");
      frozenTip = tip.stdout.trim();
    } catch (error) {
      return refuse("FLOW-INT-28", `session freeze could not be established: ${error instanceof Error ? error.message : String(error)}`, "inspect the session and retry when its files are stable", { branch, developBefore });
    }

    const verdictInputBase = {
      freezeFingerprint,
      branchTip: frozenTip,
      rebaseBase,
    };

    const frozenApproval = await evaluateImplementationApproval({workspaceRoot: branchWorktree, base: rebaseBase, head: frozenTip, sessionBase: entry.baseSha});
    if (frozenApproval.length) return { branch, integrated: false, developBefore, developAfter: null,
      rebased: true, gate: null, cleanedUp: false, diagnostics: frozenApproval };

    // (3c) RFC-0029: an RFC implementation may not land before independent
    // review evidence closes. Generated artifacts are freshness-neutral only
    // for paths the owner commands in step (3b) actually re-rendered; a
    // self-consistent content hash in the file is not provenance.
    if (entry.port === null) {
      const {
        evaluateIntegrationReviewEvidence,
        REVIEW_EVIDENCE_GATE_SCRIPT_PATH,
        terminalViolationFixHint,
      } = await import("../../rfc/review-evidence-gate.ts");
      let reviewsDir: string | null = null;
      try {
        reviewsDir = loadForgeConfig(branchWorktree).bindings?.paths?.reviewsDir ?? "docs/reviews";
      } catch {
        reviewsDir = null;
      }
      const provenGeneratedPaths = new Set(postRebaseRegen?.provenPaths ?? []);
      const reviewEvidence = await measuredVerdictPhase({
        phase: "review-evidence-gate",
        inputs: {
          ...verdictInputBase,
          gateScriptSha256: await scriptIdentitySha256(io, REVIEW_EVIDENCE_GATE_SCRIPT_PATH),
        },
        execute: () =>
          evaluateIntegrationReviewEvidence({
            workspaceRoot: branchWorktree,
            base: rebaseBase,
            head: frozenTip,
            reviewsDir,
            provenGeneratedPaths,
          }),
        passes: (result) => result.failures.length === 0 && result.terminalViolations.length === 0,
        reportPath: () => null,
        payload: (result) => ({ required: result.required, requiredAdrs: result.requiredAdrs, unverifiable: result.unverifiable }),
        restore: (payload) => {
          if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
          const record = payload as { required?: unknown; unverifiable?: unknown };
          if (!Array.isArray(record.required) || record.required.some((id) => typeof id !== "string")) return null;
          const requiredAdrs = (record as { requiredAdrs?: unknown }).requiredAdrs;
          if (requiredAdrs !== undefined && (!Array.isArray(requiredAdrs) || requiredAdrs.some((id) => typeof id !== "string"))) return null;
          if (record.unverifiable !== false) return null;
          return {
            required: [...record.required],
            requiredAdrs: Array.isArray(requiredAdrs) ? [...requiredAdrs] : [],
            unverifiable: false,
            failures: [],
            terminalViolations: [],
          };
        },
      });
      if (reviewEvidence.terminalViolations.length > 0) {
        const first = reviewEvidence.terminalViolations[0]!;
        return refuse(
          "FLOW-INT-22",
          `${first.rfcId} is terminal; ${first.reason ?? "semantic mutation is not implementation-reviewable lifecycle bookkeeping"}`,
          terminalViolationFixHint(reviewEvidence.terminalViolations, reviewEvidence.inexactReverts, reviewEvidence.mergeCommits),
          { branch, developBefore, rebased: true },
          { terminalRfcs: reviewEvidence.terminalViolations },
        );
      }
      if (reviewEvidence.failures.length > 0) {
        const first = reviewEvidence.failures[0]!;
        // RFC-0056 AC-4: when the frozen candidate's evidence inputs differ
        // from the preflight evaluation generation, the refusal names the
        // changed inputs explicitly — evidence divergence is never silent.
        // F-0203: the delta is transparency, never the invalidation cause —
        // any non-empty rebase rewrites headSha by construction, and naming
        // the drift beside a capture-completeness refusal pattern-matches to
        // "the rebase invalidated the evidence" although committed review and
        // capture evidence binds content, not topology. The note says so
        // explicitly because the misreading has already cost a fleet-level
        // wrong diagnosis.
        const deltaNote = evidenceInputDelta !== undefined
          ? ` — evidence inputs changed since the pre-rebase evaluation: ${evidenceInputDelta.changedInputs.join(", ")} (${evidenceInputDelta.before} -> ${evidenceInputDelta.after}); the delta is informational (RFC-0056), not the refusal cause — capture completeness binds committed report content, which a rebase does not rewrite`
          : "";
        return refuse(
          "FLOW-INT-21",
          `${first.message}${deltaNote}`,
          first.fixHint ?? `obtain closable independent review evidence through the close-time review workflow — fo-review dispatches through rfc.review.dispatch with the configured default model — then close the session and re-run flow.integrate; prove the committed binding beforehand with forge rfc.review.lint --target ${first.rfcId ?? first.adrId ?? "<id>"}`,
          { branch, developBefore, rebased: true },
          {
            requiredReviews: reviewEvidence.required, requiredAdrReviews: reviewEvidence.requiredAdrs,
            failures: reviewEvidence.failures,
            ...(evidenceInputDelta !== undefined ? { evidenceInputDelta } : {}),
          },
        );
      }
    }

    // (4) integration gate — the primary's script, executed by the session
    // engine's build when the worktree carries one (RFC-1538): the code
    // under review judges itself; the checks it faces stay primary-owned.
    const { resolveGateEngine } = await import("../gate-engine.ts");
    const engine = await resolveGateEngine(branchWorktree, primary, io);
    const warnings: Diagnostic[] = [];
    if (foreignDirt.length > 0) {
      warnings.push(foreignDirtWarning(foreignDirt));
    }
    if (
      engine.source === "primary" &&
      (await io.exists(join(primary, "hooks", "integration-gate.sh")))
    ) {
      warnings.push({
        ruleId: "FLOW-INT-16",
        severity: "warning",
        message: `no session engine build under ${branchWorktree} — the integration gate runs the primary engine`,
        fixHint:
          "run pnpm install inside the session worktree to have its own build judged; the F-0137 self-referential escape is a backport worktree",
      });
    }
    const authorityResult = await resolveIntegrationAuthority(io, {
      primary,
      baseSha: rebaseBase,
      candidateSha: frozenTip,
      ...(opts.authorityResolver !== undefined ? { resolver: opts.authorityResolver } : {}),
      ...(opts.releaseAutomation !== undefined ? { releaseAutomation: "flow.cut" as const } : {}),
    });
    if (authorityResult.kind === "refusal") {
      return refuse(
        authorityResult.diagnostic.ruleId,
        authorityResult.diagnostic.message,
        authorityResult.diagnostic.fixHint ?? "repair the authoring authority surface and re-run flow.integrate",
        { branch, developBefore, rebased: entry.port === null },
      );
    }
    const authorityBinding = authorityResult.kind === "ready" ? authorityResult.binding : undefined;

    opts.onProgress?.(`gate engine: ${engine.source} (${engine.root})`);
    const hookAuthority = authorityRootResolutionForSync(primary);
    const gateScriptPath = join(hookAuthority.root, "hooks", "integration-gate.sh");
    const gate = await measuredVerdictPhase({
      phase: "repository-gate",
      cacheable: hookAuthority.containmentProven,
      inputs: {
        ...verdictInputBase,
        gateScriptSha256: await scriptIdentitySha256(
          io,
          gateScriptPath,
          `mode=${gateModeEnv ?? "legacy"};target=${opts.target ?? "develop"};engine=${engine.source}`,
        ),
      },
      execute: () =>
        runFlowScript(io, "integration-gate", {
          primary,
          cwd: engine.root,
          env: {
            FLOW_PRIMARY: primary,
            FLOW_BRANCH: branch,
            FLOW_BASE_SHA: rebaseBase,
            FORGE_FLOW_TARGET: opts.target ?? "develop",
            ...(authorityBinding !== undefined ? authorityBinding.hookEnv : {}),
            ...(gateModeEnv !== undefined ? { FORGE_GATE_MODE: gateModeEnv } : {}),
          },
        }),
      passes: (result) => result.status !== "failed",
      reportPath: (result) => result.reportPath,
      payload: (result) => result,
      restore: (payload) => {
        if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
        const record = payload as Partial<FlowScriptResult>;
        if (record.status !== "done" && record.status !== "skipped") return null;
        if (!("exitCode" in record) || (record.exitCode !== null && typeof record.exitCode !== "number")) return null;
        if (typeof record.stderrTail !== "string" || typeof record.stdout !== "string") return null;
        if (record.reportPath !== undefined && record.reportPath !== null && typeof record.reportPath !== "string") return null;
        return {
          status: record.status,
          exitCode: record.exitCode,
          stderrTail: record.stderrTail,
          stdout: record.stdout,
          ...(record.reportPath !== undefined ? { reportPath: record.reportPath } : {}),
        };
      },
    });
    if (gate.status === "failed") {
      return refuse(
        "FLOW-INT-05",
        `hooks/integration-gate.sh refused the integration (exit ${gate.exitCode}): ${gate.stderrTail}`,
        `fix what ${primary}/hooks/integration-gate.sh demands, then re-run`,
        { branch, developBefore, rebased: entry.port === null, gate },
        // RFC-1532 AC-4: name the persisted report so the fixing agent reads
        // full check rows instead of re-running the gate.
        gate.reportPath ? { reportPath: gate.reportPath } : undefined,
      );
    }

    // (4b) RFC-1580: correctness gate from the PRIMARY install, judging the
    // session worktree against the develop tip it integrates into.
    const { runCorrectnessStep } = await import("../correctness-step.ts");
    const correctnessAuthority = authorityRootResolutionForSync(primary);
    const correctnessCliPath = authorityBinding?.correctnessCliPath ??
      join(correctnessAuthority.root, "node_modules", ".bin", "forge");
    const correctness = await measuredVerdictPhase({
      phase: "correctness-gate",
      cacheable: opts.acceptWeakening === undefined &&
        (authorityBinding !== undefined || correctnessAuthority.containmentProven),
      inputs: {
        ...verdictInputBase,
        gateScriptSha256: await scriptIdentitySha256(io, correctnessCliPath),
      },
      execute: () =>
        runCorrectnessStep(io, {
          primary,
          worktree: branchWorktree,
          base: rebaseBase,
          ...(authorityBinding !== undefined ? { authorityCliPath: authorityBinding.correctnessCliPath } : {}),
          ...(opts.acceptWeakening ? { acceptWeakening: opts.acceptWeakening } : {}),
        }),
      passes: (result) => result.refusal === undefined && (result.status === "pass" || result.status === "exempt"),
      fails: (result) => result.refusal !== undefined,
      reportPath: (result) => result.bundlePath,
      payload: (result) => result,
      restore: (payload) => {
        if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
        const record = payload as {
          status?: unknown;
          bundlePath?: unknown;
          acceptedWeakening?: unknown;
          refusal?: unknown;
          warning?: unknown;
        };
        const status: "pass" | "exempt" | null = record.status === "pass" ? "pass" : record.status === "exempt" ? "exempt" : null;
        if (status === null) return null;
        if (record.refusal !== undefined) return null;
        if (!("bundlePath" in record) || (record.bundlePath !== null && typeof record.bundlePath !== "string")) return null;
        if (!("acceptedWeakening" in record) || (record.acceptedWeakening !== null && typeof record.acceptedWeakening !== "string")) return null;
        if (record.warning !== undefined && (record.warning === null || typeof record.warning !== "object" || Array.isArray(record.warning))) return null;
        return {
          status,
          bundlePath: typeof record.bundlePath === "string" ? record.bundlePath : null,
          acceptedWeakening: typeof record.acceptedWeakening === "string" ? record.acceptedWeakening : null,
          ...(record.warning !== undefined ? { warning: record.warning as Diagnostic } : {}),
        };
      },
    });
    if (correctness.refusal) {
      return refuse(
        "FLOW-INT-18",
        correctness.refusal.message,
        correctness.refusal.fixHint,
        { branch, developBefore, rebased: entry.port === null, gate },
        correctness.bundlePath ? { bundlePath: correctness.bundlePath } : undefined,
      );
    }
    if (correctness.warning) warnings.push(correctness.warning);
    // RFC-0102: when the shadow refuses, the integration output names the
    // counterfactual explicitly — labeled shadow, never a failure.
    const shadowNote =
      correctness.shadowEnforce?.verdict === "refuse"
        ? ` — shadow-enforce: WOULD REFUSE [${correctness.shadowEnforce.refusingViolations.map((v) => v.rule).join(", ")}] (${correctness.shadowEnforce.scope === "static" ? "static scope" : "counterfactual"}, no effect)`
        : "";
    opts.onProgress?.(
      `correctness gate: ${correctness.status}${correctness.bundlePath ? ` (${correctness.bundlePath})` : ""}${shadowNote}`,
    );

    try {
      const currentTip = await git(primary, io, ["rev-parse", branch]);
      if (currentTip.exitCode !== 0 || currentTip.stdout.trim() !== frozenTip || await worktreeFreeze(branchWorktree) !== freezeFingerprint) {
        return refuse("FLOW-INT-28", "session changed after freeze during review or verification", "stop concurrent writers, inspect changes, and rerun review and integration", { branch, developBefore });
      }
    } catch (error) {
      return refuse("FLOW-INT-28", `session freeze could not be rechecked: ${error instanceof Error ? error.message : String(error)}`, "inspect the session and retry when its files are stable", { branch, developBefore });
    }

    const state: IntegrateGateState = {
      branch,
      entry,
      branchWorktree,
      developBefore,
      rebaseBase,
      branchTip: frozenTip,
      freezeFingerprint,
      dirtyToleratedState: dirty.toleratedState,
      toleratedDirt,
      autoResolved,
      manifestValidationDeferred,
      ...(autoResolveDeferred.length > 0 ? { autoResolveDeferred } : {}),
      ...(postRebaseRegen !== undefined ? { postRebaseRegen } : {}),
      ...(reattachedTo !== undefined ? { reattachedTo } : {}),
      ...(cleaned !== undefined ? { cleaned } : {}),
      ...(autoCleaned !== undefined ? { autoCleaned } : {}),
      ...(autocommitSha !== undefined ? { autocommitSha } : {}),
      ...(restoredImporters !== undefined ? { restoredImporters } : {}),
      ...(staleImporterCommitSha !== undefined ? { staleImporterCommitSha } : {}),
      gate,
      engine,
      warnings,
      correctness: {
        status: correctness.status,
        bundlePath: correctness.bundlePath,
        acceptedWeakening: correctness.acceptedWeakening,
        ...(correctness.admittedBranchRfcs !== undefined ? { admittedBranchRfcs: correctness.admittedBranchRfcs } : {}),
      },
      ...(authorityBinding !== undefined ? { authorityBinding } : {}),
    };
    return { kind: "ready", state };
  };

  // (5) primary must sit clean on develop, then fast-forward — the locked
  // tail shared by the legacy sequence and the pre-lock Phase B.
  const integrateMergeTail = async (
    s: IntegrateGateState,
    extras?: {
      gateMode?: IntegrateGateMode;
      lockHeldMs?: number;
      preLockAttempts?: number;
      deltaSelection?: DeltaGateSelection;
    },
  ): Promise<FlowIntegrateData> => {
    const {
      branch,
      entry,
      branchWorktree,
      developBefore,
      gate,
      engine,
      warnings,
      autoResolved,
      autoResolveDeferred,
      postRebaseRegen,
      reattachedTo,
      cleaned,
      autoCleaned,
      autocommitSha,
      restoredImporters,
      staleImporterCommitSha,
      correctness,
    } = s;
    let toleratedDirt = [...s.toleratedDirt];
    // (5) primary must sit clean on develop, then fast-forward. Mid-gate
    // importer churn from another session's open mission tolerates here too
    // (RFC-1537) — the same classifier the preflight ran.
    try {
      const tip = await git(primary, io, ["rev-parse", branch]);
      if (tip.exitCode !== 0 || tip.stdout.trim() !== s.branchTip || await worktreeFreeze(branchWorktree) !== s.freezeFingerprint) {
        return refuse("FLOW-INT-28", "session changed after freeze before integration", "stop concurrent writers, inspect changes, and rerun review and integration", { branch, developBefore });
      }
    } catch (error) {
      return refuse("FLOW-INT-28", `session freeze could not be rechecked before integration: ${error instanceof Error ? error.message : String(error)}`, "inspect the session and retry", { branch, developBefore });
    }
    const primaryBranch = await currentBranch(primary, io);
    const primaryDirty = await statusTracked(primary, io);
    if (primaryBranch !== "develop" || primaryDirty.entries.length > 0) {
      let unattributed = primaryDirty.entries;
      if (primaryDirty.entries.length > 0) {
        const { classifyDirt } = await import("../preflight.ts");
        const verdict = await classifyDirt(primary, io, primaryDirty.entries);
        unattributed = verdict.unattributed;
        if (verdict.tolerated.length > 0) {
          toleratedDirt = [...toleratedDirt, ...verdict.tolerated];
          for (const t of verdict.tolerated) {
            opts.onProgress?.(`tolerated regenerable state on primary: ${t.path} (${t.class})`);
          }
        }
      }
      if (primaryBranch !== "develop" || unattributed.length > 0) {
        return refuse(
          "FLOW-INT-03",
          primaryBranch !== "develop"
            ? `primary worktree is on ${primaryBranch ?? "detached HEAD"}, not develop`
            : `primary worktree has ${unattributed.length} uncommitted change(s)`,
          "switch the primary to develop and commit or revert its tracked changes, then re-run — the branch stays rebased",
          {
            branch,
            developBefore,
            rebased: entry.port === null,
            gate,
            ...(toleratedDirt.length > 0 ? { toleratedDirt } : {}),
          },
        );
      }
    }
    const developNow = (await git(primary, io, ["rev-parse", "develop"])).stdout.trim();
    if (!(await isAncestor(primary, io, developNow, branch))) {
      return refuse(
        "FLOW-INT-07",
        `develop moved to ${developNow.slice(0, 9)} after the rebase despite the integration lock`,
        "re-run flow.integrate — it rebases onto the new develop tip",
        { branch, developBefore, rebased: entry.port === null, gate },
      );
    }
    let mergeTip = s.branchTip;
    if (correctness.acceptedWeakening) {
      // RFC-1580: the accepted weakening is recorded on the integration itself.
      const { CORRECTNESS_WEAKENING_TRAILER } = await import("../correctness-step.ts");
      const trailer = await git(branchWorktree, io, [
        "commit",
        "--allow-empty",
        "-m",
        `flow: accept correctness weakening\n\n${CORRECTNESS_WEAKENING_TRAILER}: ${correctness.acceptedWeakening.replace(/\s+/g, " ").trim()}`,
      ]);
      if (trailer.exitCode !== 0) {
        return refuse(
          "FLOW-INT-18",
          `could not record ${CORRECTNESS_WEAKENING_TRAILER} on the branch: ${trailer.stderr.trim()}`,
          "commit the trailer by hand in the session worktree, then re-run",
          { branch, developBefore, rebased: entry.port === null, gate },
        );
      }
      const created = await git(branchWorktree, io, ["rev-parse", "HEAD"]);
      const parent = await git(branchWorktree, io, ["rev-parse", "HEAD^"]);
      if (created.exitCode !== 0 || parent.exitCode !== 0 || parent.stdout.trim() !== s.branchTip) {
        return refuse("FLOW-INT-28", "session branch changed while recording the accepted weakening", "inspect the branch and rerun verification", { branch, developBefore });
      }
      mergeTip = created.stdout.trim();
    }
    // RFC-0045 item 9 round-1: ownership authenticity at the merge point.
    // Two transitions never enter develop through session integration:
    // (a) the managed hook bytes — hooks/flow-guard.sh and the three hook
    //     entry points are install/upgrade-owned artifacts; branch-authored
    //     hook bytes would execute under the absolute primary pin exactly
    //     because the pin is trustworthy, so their provenance must be the
    //     owned regeneration path, never branch content;
    // (b) the governed→exempt transition — a forge.generated.yaml appearing
    //     where develop carries none flips the repository out of branch-model
    //     enforcement; that is an operator-scope adoption decision, never a
    //     session side effect. (Marker removal or modification on an already
    //     exempt repository tightens or preserves enforcement and stays free.)
    // Round-6 F2: rename detection MUST stay off — with it, --name-only
    // reports only the rename destination, so renaming an owned hook out of
    // hooks/ would erase the source path from the evidence entirely.
    const integrateDiff = await git(primary, io, ["diff", "--name-only", "--no-renames", "develop", branch]);
    // Round-2 F3: the ownership evidence is mandatory — a diff that cannot be
    // established never reads as a clean branch. Fail closed.
    if (integrateDiff.exitCode !== 0) {
      return refuse(
        "FLOW-INT-24",
        `the ownership diff develop..${branch} could not be established: ${integrateDiff.stderr.trim()} — integration cannot proceed without authenticating what the branch carries`,
        "investigate the git error (corrupt ref? missing object?) and re-run; the merge is refused while ownership evidence is unavailable",
        { branch, developBefore, rebased: entry.port === null, gate },
      );
    }
    {
      const touched = integrateDiff.stdout.split("\n").map((l) => l.trim()).filter((l) => l.length > 0);
      const OWNED_HOOK_PATHS = ["hooks/flow-guard.sh", "hooks/pre-commit", "hooks/pre-merge-commit", "hooks/pre-push"];
      const hookHits = touched.filter((f) => OWNED_HOOK_PATHS.includes(f));
      if (hookHits.length > 0) {
        return refuse(
          "FLOW-INT-22",
          `the branch modifies install-owned hook bytes: ${hookHits.join(", ")} — hook content enters develop only through flow.install/upgrade regeneration, never session branches`,
          "drop the hook-file changes from the branch; regenerate hooks with flow.install after integrating the asset/source change they derive from",
          { branch, developBefore, rebased: entry.port === null, gate },
        );
      }
      // Round-5: install-owned vocabulary is reserved at the merge point,
      // not only install-owned paths. The adoption signal keys on a commit
      // SUBJECT substring-search across develop's history — a session could
      // otherwise forge adoption evidence with an ordinary commit carrying
      // the subject and bypass the FLOW-ADOPT-01 leveling protection on a
      // later install. `--grep` matching is substring-based, so substring
      // scanning here covers exactly the detection class.
      // Round-6 F1: the forgery scan must use the detection's own primitive
      // — rev-list --grep matches the FULL commit message, not only the
      // subject, so a %-only scan would miss body-carried vocabulary. Same
      // grep, same range semantics: anything the adoption check would later
      // accept is exactly what this scan refuses.
      const integrateLog = await git(primary, io, ["rev-list", "-1", `--grep=${ADOPTION_COMMIT_SUBJECT}`, `develop..${branch}`]);
      if (integrateLog.exitCode !== 0) {
        return refuse(
          "FLOW-INT-24",
          `the ownership log develop..${branch} could not be established: ${integrateLog.stderr.trim()} — integration cannot proceed without authenticating what the branch carries`,
          "investigate the git error (corrupt ref? missing object?) and re-run; the merge is refused while ownership evidence is unavailable",
          { branch, developBefore, rebased: entry.port === null, gate },
        );
      }
      if (integrateLog.stdout.trim().length > 0) {
        return refuse(
          "FLOW-INT-27",
          `the branch carries a commit whose subject contains the install-owned adoption vocabulary '${ADOPTION_COMMIT_SUBJECT}' — adoption evidence enters develop only through flow.install itself, never session branches`,
          "reword the commit to drop the reserved subject; the adoption commit is created by flow.install directly on develop",
          { branch, developBefore, rebased: entry.port === null, gate },
        );
      }
      if (touched.includes("forge.generated.yaml")) {
        // Round-2 F1: the transition refusal keys on whether develop ALREADY
        // carries a canonically valid marker — a present-but-malformed marker
        // exempts nothing, so replacing it with a valid one IS the
        // governed→exempt transition and refuses exactly like an introduction.
        const developMarker = await git(primary, io, ["show", "develop:forge.generated.yaml"]);
        const developAlreadyExempt =
          developMarker.exitCode === 0 && parseCanonicalMarker(developMarker.stdout) !== null;
        if (!developAlreadyExempt) {
          return refuse(
            "FLOW-INT-23",
            "the branch introduces or validates forge.generated.yaml where develop carries no valid exemption — the governed→exempt transition is an operator-scope adoption decision, never session scope",
            "drop the marker from the branch; if the repository is genuinely generator-owned, the operator adopts that explicitly at control-plane scope",
            { branch, developBefore, rebased: entry.port === null, gate },
          );
        }
      }
    }
    const merge = await git(primary, io, ["merge", "--ff-only", mergeTip]);
    if (merge.exitCode !== 0) {
      return refuse(
        "FLOW-INT-07",
        `git merge --ff-only ${branch} failed: ${merge.stderr.trim()}`,
        "develop diverged from the rebased base — re-run flow.integrate to rebase again",
        { branch, developBefore, rebased: entry.port === null, gate },
      );
    }
    const developAfter = (await git(primary, io, ["rev-parse", "develop"])).stdout.trim();
    // Record the landed revision before teardown can remove the checkout or
    // registration. This is merge evidence, not a completed gate-run verdict.
    try {
      await appendJournal(io, common, { at: new Date().toISOString(), event: "integrate-merged",
        branch, sha: developAfter, base: developBefore, detail: "merge landed; cleanup pending",
        ...(gate?.reportPath ? { gateReport: gate.reportPath } : {}) });
    } catch (error) {
      return { branch, integrated: true, developBefore, developAfter, rebased: entry.port === null,
        gate, cleanedUp: false, diagnostics: [{ruleId: "FLOW-INT-04", severity: "error",
          message: `merge landed but merge evidence could not be journaled: ${String(error)}`,
          fixHint: "preserve the checkout and registry; repair the journal and retry cleanup"}] };
    }
    return {
      branch,
      integrated: true,
      freezeFingerprint: s.freezeFingerprint,
      frozenBranchTip: mergeTip,
      developBefore,
      developAfter,
      rebased: entry.port === null,
      gate,
      cleanedUp: false,
      ...(s.dirtyToleratedState.length > 0 ? { toleratedState: s.dirtyToleratedState } : {}),
      ...(toleratedDirt.length > 0 ? { toleratedDirt } : {}),
      ...(autoResolved.length > 0 ? { autoResolved } : {}),
      ...(autoResolveDeferred !== undefined && autoResolveDeferred.length > 0
        ? { autoResolveDeferred }
        : {}),
      ...(postRebaseRegen !== undefined ? { postRebaseRegen } : {}),
      ...(reattachedTo !== undefined ? { reattachedTo } : {}),
      ...(cleaned !== undefined && cleaned.length > 0 ? { cleaned } : {}),
      ...(autoCleaned !== undefined && autoCleaned.length > 0 ? { autoCleaned } : {}),
      ...(autocommitSha !== undefined ? { autocommitSha } : {}),
      ...(restoredImporters !== undefined && restoredImporters.length > 0
        ? { restoredImporters }
        : {}),
      ...(staleImporterCommitSha !== undefined ? { staleImporterCommitSha } : {}),
      gateEngine: engine.source,
      correctnessGate: {
        status: correctness.status,
        bundlePath: correctness.bundlePath,
        acceptedWeakening: correctness.acceptedWeakening,
        ...(correctness.admittedBranchRfcs !== undefined ? { admittedBranchRfcs: correctness.admittedBranchRfcs } : {}),
      },
      ...(s.authorityBinding !== undefined ? { authorityEvidence: s.authorityBinding.evidence } : {}),
      ...(extras?.gateMode !== undefined ? { gateMode: extras.gateMode } : {}),
      ...(extras?.lockHeldMs !== undefined ? { lockHeldMs: extras.lockHeldMs } : {}),
      ...(extras?.preLockAttempts !== undefined ? { preLockAttempts: extras.preLockAttempts } : {}),
      ...(extras?.deltaSelection !== undefined ? { deltaSelection: extras.deltaSelection } : {}),
      diagnostics: warnings,
    };
  };

  // RFC-1616 follow-up: the gate phase's consult preamble (rev-parse /
  // branchExists / worktreeList / statusDirty) is judged evidence — a
  // foreign write landing mid-consult refuses the same transient class the
  // preflight's foreign-dirt wait already rides out. The phase is rerun-safe
  // by construction (integratePreLock loops it, and every mutation inside is
  // idempotent under re-validation), so a consult refusal retries the phase
  // while the flux cap holds — a surface that stays unprovable past it is
  // structural, not merely churning, and still throws.
  const GATE_PHASE_FLUX_MS = 30_000;
  const integrateGatePhaseRidingFlux = async (
    gateModeEnv?: IntegrateGateMode,
  ): Promise<GatePhaseResult> => {
    const fluxDeadline = Date.now() + GATE_PHASE_FLUX_MS;
    for (;;) {
      try {
        // RFC-0097: the finally flushes whatever consult segment is still open
        // at any phase exit — success, refusal, or throw alike.
        try {
          return await integrateGatePhase(gateModeEnv);
        } finally {
          signpost(null);
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!msg.includes(EVIDENCE_REFUSED_PREFIX) || Date.now() >= fluxDeadline) {
          throw e;
        }
        opts.onProgress?.(
          `primary surface unprovable mid-read — retrying the gate phase consult (up to ${Math.ceil((fluxDeadline - Date.now()) / 1000)}s)`,
        );
        const fluxSleepStart = Date.now();
        await new Promise((r) =>
          setTimeout(r, Math.min(5_000, Math.max(0, fluxDeadline - Date.now()))),
        );
        opts.phaseTimings?.push({
          phase: "flux-retry",
          attempt: attemptNumber,
          durationMs: Date.now() - fluxSleepStart,
          disposition: "completed",
          outcome: "ok",
          budgetMs: GATE_PHASE_FLUX_MS,
          endedBy: "cleared",
        });
      }
    }
  };

  const integrateInner = async (): Promise<FlowIntegrateData> => {
    const phase = await integrateGatePhaseRidingFlux();
    if (!("state" in phase)) return phase;
    return measure(
      "finalization",
      () => integrateMergeTail(phase.state),
      (result) => result.diagnostics.some((diagnostic) => diagnostic.severity === "error"),
    );
  };

  /** RFC-1589 Phase B — inside integrate.lock: revalidate the Phase-A
   * verdict's coverage, read B1, and either fast-forward on the still-fresh
   * verdict (pre-lock), run the develop-delta selection under the lock
   * (locked-delta), or run the complete gate (locked-full) once the attempt
   * budget is spent. A "restart" result releases the lock and discards the
   * attempt — the caller re-runs Phase A against the moved develop. */
  const integrateLockedPhase = async (
    s: IntegrateGateState,
    attempt: number,
  ): Promise<LockedPhaseResult> => {
    const lockStart = Date.now();
    const out = (
      mode: IntegrateGateMode,
      data: FlowIntegrateData,
      deltaSelection?: DeltaGateSelection,
    ): LockedPhaseResult => ({
      kind: "result",
      mode,
      data,
      lockHeldMs: Date.now() - lockStart,
      ...(deltaSelection !== undefined ? { deltaSelection } : {}),
    });

    // RFC-1538 revalidation — the registry/worktree observed before the
    // lock wait can have moved while Phase A ran unlocked.
    const liveRegistry = await readRegistry(io, common);
    const liveEntry = liveRegistry.branches.find((b) => b.name === branch);
    if (liveEntry === undefined) {
      const liveBranch = await branchExists(primary, io, branch);
      const liveContained =
        liveBranch &&
        (await isAncestor(
          primary,
          io,
          (await git(primary, io, ["rev-parse", branch])).stdout.trim(),
          "develop",
        ));
      if (liveContained || !liveBranch) {
        return out("pre-lock", {
          branch,
          integrated: true,
          developBefore: s.developBefore,
          developAfter: s.developBefore,
          rebased: false,
          gate: null,
          cleanedUp: true,
          disposition: "already-integrated",
          diagnostics: [],
        });
      }
      return out(
        "pre-lock",
        refuse(
          "FLOW-INT-15",
          `registry entry for ${branch} vanished while waiting on the integration lock, but the branch is not contained in develop (mid-teardown state)`,
          "run flow.status for the live view; recover the orphaned entry with flow.discard",
          { branch, developBefore: s.developBefore },
        ),
      );
    }
    if (!(await io.exists(s.branchWorktree))) {
      return out(
        "pre-lock",
        refuse(
          "FLOW-INT-15",
          `registry entry for ${branch} names worktree ${s.branchWorktree}, which does not exist (vanished mid-wait state — the branch is not contained in develop)`,
          "re-run with --reattach to recreate the worktree, or run flow.status for the live view and flow.discard to drop the entry",
          { branch, developBefore: s.developBefore },
          { vanished: true },
        ),
      );
    }

    // The recorded verdict binds an exact branch tip and a clean worktree —
    // new commits or fresh dirt mean Phase A's gate no longer covers the
    // tree; the attempt is discarded (or, on the last attempt, the full
    // gate re-runs under the lock to cover the moved state honestly).
    const tipNow = (await git(primary, io, ["rev-parse", branch])).stdout.trim();
    const dirtyNow = await statusDirty(s.branchWorktree, io);
    const tipMoved = tipNow !== s.branchTip;
    const dirtArrived = dirtyNow.entries.length > 0;
    if ((tipMoved || dirtArrived) && attempt < MAX_PRELOCK_ATTEMPTS) {
      opts.onProgress?.(
        `pre-lock attempt ${attempt}: ${tipMoved ? "branch tip" : "worktree"} moved during the lock wait — discarding and restarting Phase A`,
      );
      return { kind: "restart" };
    }
    if (dirtArrived) {
      return out(
        "pre-lock",
        refuse(
          "FLOW-INT-01",
          `worktree ${s.branchWorktree} has ${dirtyNow.entries.length} uncommitted change(s) that arrived during the lock wait`,
          "commit or revert the uncommitted changes inside the session worktree, then re-run",
          { branch, developBefore: s.developBefore },
        ),
      );
    }

    const b1 = (await git(primary, io, ["rev-parse", "develop"])).stdout.trim();
    let mode: IntegrateGateMode;
    let deltaSelection: DeltaGateSelection | undefined;
    if (b1 === s.rebaseBase && !tipMoved) {
      mode = "pre-lock";
      opts.onProgress?.(
        `pre-lock verdict still fresh (develop unmoved at ${b1.slice(0, 9)}) — no under-lock gate`,
      );
    } else {
      if (b1 !== s.rebaseBase) {
        // Develop moved between the Phase-A verdict and the lock — rebase
        // and regenerate onto B1 before the delta selection runs.
        const rebased = await measure(
          "rebase",
          () =>
            rebaseOnto(s.branchWorktree, b1, {
              branch,
              developBefore: s.developBefore,
            }),
          (result) => "diagnostics" in result,
        );
        if ("diagnostics" in rebased) return out("locked-delta", rebased);
        s.autoResolved.push(...rebased.autoResolved);
        if (rebased.autoResolveDeferred.length > 0) {
          (s.autoResolveDeferred ??= []).push(...rebased.autoResolveDeferred);
        }
        const regen = await measure(
          "regeneration",
          () =>
            regenManifests(s.branchWorktree, {
              branch,
              developBefore: s.developBefore,
              rebased: true,
              baseSha: b1,
            }),
          (result) => result !== null && "diagnostics" in result,
        );
        if (regen !== null && "diagnostics" in regen) return out("locked-delta", regen);
        if (
          s.manifestValidationDeferred &&
          (regen === null || !regen.ran.includes("ecosystem.manifest.generate"))
        ) {
          return out(
            "locked-delta",
            refuse(
              "FLOW-INT-12",
              "the deferred ecosystem manifest owner was unavailable after rebase",
              "restore the manifest owner and re-run flow.integrate",
              { branch, developBefore: s.developBefore, rebased: true },
            ),
          );
        }
        if (regen !== null) s.postRebaseRegen = regen;
      }
      if (attempt >= MAX_PRELOCK_ATTEMPTS) {
        mode = "locked-full";
      } else {
        const deltaRead =
          b1 !== s.rebaseBase ? await deltaChangedPaths(io, primary, s.rebaseBase, b1) : [];
        if (deltaRead === null) {
          // The delta enumeration is unverifiable — a narrower locked
          // gate would run on fabricated dirt; run the full gate
          // (CX-174).
          mode = "locked-full";
        } else {
          deltaSelection =
            opts.deltaGateSelector !== undefined
              ? await opts.deltaGateSelector(deltaRead)
              : selectDeltaGateSteps(deltaRead, await resolveDeltaStepDomains(io, primary));
          if (deltaSelection.selected.length * 2 > deltaSelection.total) {
            opts.onProgress?.(
              `pre-lock attempt ${attempt}: develop delta selects ${deltaSelection.selected.length}/${deltaSelection.total} gate steps — discarding and restarting Phase A against ${b1.slice(0, 9)}`,
            );
            return { kind: "restart" };
          }
          mode = "locked-delta";
        }
      }
      let lockedFreeze: string;
      let lockedTip: string;
      try {
        lockedFreeze = await worktreeFreeze(s.branchWorktree);
        const tip = await git(primary, io, ["rev-parse", branch]);
        if (tip.exitCode !== 0) throw new Error("branch tip unreadable");
        lockedTip = tip.stdout.trim();
      }
      catch (error) { return out(mode, refuse("FLOW-INT-28", `session freeze could not be established: ${error instanceof Error ? error.message : String(error)}`, "inspect the session and retry", { branch, developBefore: s.developBefore })); }
      // Under the lock the gate runs with FLOW_BASE_SHA = the recorded B0:
      // on the judged worktree the gate's own RFC-1582 selection runs over
      // ours ∪ delta — a superset of the delta selection + always rows,
      // never under-selected, always judged on the tree that will land.
      const gate = await measure(
        "repository-gate",
        () =>
          runFlowScript(io, "integration-gate", {
            primary,
            cwd: s.engine.root,
            env: {
              FLOW_PRIMARY: primary,
              FLOW_BRANCH: branch,
              FLOW_BASE_SHA: s.rebaseBase,
              FORGE_FLOW_TARGET: opts.target ?? "develop",
              ...(s.authorityBinding !== undefined ? s.authorityBinding.hookEnv : {}),
              FORGE_GATE_MODE: mode,
              ...(mode === "locked-full" ? { FLOW_GATE_FULL: "1" } : {}),
            },
          }),
        (result) => result.status === "failed",
      );
      if (gate.status === "failed") {
        return out(
          mode,
          refuse(
            "FLOW-INT-05",
            `hooks/integration-gate.sh refused the ${mode} integration gate (exit ${gate.exitCode}): ${gate.stderrTail}`,
            `fix what ${primary}/hooks/integration-gate.sh demands, then re-run`,
            { branch, developBefore: s.developBefore, rebased: true, gate },
            gate.reportPath ? { reportPath: gate.reportPath } : undefined,
          ),
        );
      }
      s.gate = gate;
      const { runCorrectnessStep } = await import("../correctness-step.ts");
      const correctness = await measure(
        "correctness-gate",
        () =>
          runCorrectnessStep(io, {
            primary,
            worktree: s.branchWorktree,
            base: b1,
            ...(s.authorityBinding !== undefined ? { authorityCliPath: s.authorityBinding.correctnessCliPath } : {}),
            ...(opts.acceptWeakening ? { acceptWeakening: opts.acceptWeakening } : {}),
          }),
        (result) => Boolean(result.refusal),
      );
      if (correctness.refusal) {
        return out(
          mode,
          refuse(
            "FLOW-INT-18",
            correctness.refusal.message,
            correctness.refusal.fixHint,
            { branch, developBefore: s.developBefore, rebased: true, gate },
            correctness.bundlePath ? { bundlePath: correctness.bundlePath } : undefined,
          ),
        );
      }
      if (correctness.warning) s.warnings.push(correctness.warning);
      opts.onProgress?.(
        `correctness gate (${mode}): ${correctness.status}${correctness.bundlePath ? ` (${correctness.bundlePath})` : ""}`,
      );
      s.correctness = {
        status: correctness.status,
        bundlePath: correctness.bundlePath,
        acceptedWeakening: correctness.acceptedWeakening,
      };
      try {
        const tip = await git(primary, io, ["rev-parse", branch]);
        if (tip.exitCode !== 0 || tip.stdout.trim() !== lockedTip || await worktreeFreeze(s.branchWorktree) !== lockedFreeze) return out(mode, refuse("FLOW-INT-28", "session changed after freeze during locked verification", "stop concurrent writers, inspect changes, and rerun integration", { branch, developBefore: s.developBefore }));
      } catch (error) { return out(mode, refuse("FLOW-INT-28", `session freeze could not be rechecked: ${error instanceof Error ? error.message : String(error)}`, "inspect the session and retry", { branch, developBefore: s.developBefore })); }
      s.freezeFingerprint = lockedFreeze;
      s.branchTip = lockedTip;
    }
    const data = await measure(
      "finalization",
      () => integrateMergeTail(s),
      (result) => result.diagnostics.some((diagnostic) => diagnostic.severity === "error"),
    );
    return out(mode, data, deltaSelection);
  };

  /** RFC-1589 Phase A→B attempts: the gate phase runs unlocked and records
   * a `pre-lock` verdict; the locked phase either lands it or discards the
   * attempt (bounded — the last attempt runs locked-full). */
  const integratePreLock = async (): Promise<FlowIntegrateData> => {
    for (let attempt = 1; attempt <= MAX_PRELOCK_ATTEMPTS; attempt++) {
      const phase = await integrateGatePhaseRidingFlux("pre-lock");
      if (!("state" in phase)) return phase;
      const s = phase.state;
      await recordPreLockVerdict(io, common, {
        branch,
        branchTip: s.branchTip,
        base: s.rebaseBase,
        steps: await gateReportSteps(io, primary, s.gate.reportPath),
        ...(s.gate.reportPath ? { reportPath: s.gate.reportPath } : {}),
      });
      const locked = await withFlowLock(
        lockPath,
        lockOpts,
        () => integrateLockedPhase(s, attempt),
        io,
      );
      if (locked.kind === "restart") continue;
      return {
        ...locked.data,
        gateMode: locked.mode,
        lockHeldMs: locked.lockHeldMs,
        preLockAttempts: attempt,
        ...(locked.deltaSelection !== undefined ? { deltaSelection: locked.deltaSelection } : {}),
      };
    }
    // Unreachable — the last attempt never returns "restart".
    throw new Error("pre-lock integrate exhausted attempts without a result");
  };

  const lockOpts = {
    waitMs: opts.lockWaitMs ?? INTEGRATE_LOCK_WAIT_MS,
    onAcquired: (info: {
      waitedMs: number;
      holder?: { pid: number; host?: string; at: string; bootId?: string; command?: string };
    }) => {
      // RFC-0097: the wait is the lock-wait phase's time — shrink any open
      // consult segment by the same span so coverage never double-counts.
      const openSegAcq = openSegment as { phase: string; startedAt: number } | null;
      if (openSegAcq !== null) openSegAcq.startedAt += info.waitedMs;
      opts.phaseTimings?.push({
        phase: "lock-wait",
        attempt: attemptNumber,
        durationMs: info.waitedMs,
        disposition: "completed",
        outcome: "ok",
        ...(info.holder !== undefined
          ? {
              waitedFor: `pid ${info.holder.pid}${info.holder.host !== undefined ? ` on ${info.holder.host}` : ""} since ${info.holder.at}`,
            }
          : {}),
        budgetMs: opts.lockWaitMs ?? INTEGRATE_LOCK_WAIT_MS,
        endedBy: "cleared" as const,
      });
    },
    staleMs: INTEGRATE_LOCK_STALE_MS,
    heartbeatMs: 30_000,
    progressEveryMs: 60_000,
    onProgress: opts.onProgress,
    onStale: (l: { reason: string; pid?: number; host?: string; at: string; ageMs: number }) =>
      opts.onProgress?.(
        l.reason === "dead-holder"
          ? `broke dead-holder integration lock (pid ${l.pid ?? "?"} on ${l.host ?? "?"}, held since ${l.at})`
          : `broke stale integration lock (held since ${l.at}, ${Math.round(l.ageMs / 60000)} min old)`,
      ),
  };

  let inner: FlowIntegrateData;
  try {
    const usePreLock = opts.preLock === true && entry.port === null && opts.lockHeld !== true;
    inner = usePreLock
      ? await integratePreLock()
      : opts.lockHeld === true
        ? await integrateInner()
        : await withFlowLock(lockPath, lockOpts, integrateInner, io);
  } catch (error) {
    if (error instanceof LockTimeoutError) {
      // RFC-0097: same exclusion on the refusal path — the consumed budget
      // belongs to the lock-wait entry, not to the open consult segment.
      // (The cast defeats CFA narrowing — segments mutate through closures.)
      const openSeg = openSegment as { phase: string; startedAt: number } | null;
      if (openSeg !== null) openSeg.startedAt += error.waitedMs;
      opts.phaseTimings?.push({
        phase: "lock-wait",
        attempt: attemptNumber,
        durationMs: error.waitedMs,
        disposition: "failed",
        outcome: "refused",
        ...(error.holder !== undefined
          ? {
              waitedFor: `pid ${error.holder.pid}${error.holder.host !== undefined ? ` on ${error.holder.host}` : ""} since ${error.holder.at}`,
            }
          : {}),
        budgetMs: lockOpts.waitMs,
        endedBy: (error.waitedMs >= lockOpts.waitMs ? "budget" : "refused") as "budget" | "refused",
      });
      // RFC-1515 AC-4: a refused attempt reports the holder on the first
      // try — the lock payload names pid/host/at/heldMs plus a disposition
      // computed by the same dead-holder classifier withFlowLock uses.
      const holder = error.holder;
      const lock: LockDiagnostic | undefined =
        holder === undefined ? undefined : describeHeldLock(holder, INTEGRATE_LOCK_STALE_MS);
      return refuse(
        "FLOW-INT-08",
        lock === undefined
          ? `integration lock ${error.lockPath} is held by another integration (holder unknown)`
          : `integration lock ${error.lockPath} is held by pid ${lock.pid} on ${lock.host ?? "unknown host"} since ${lock.at} (${lock.disposition})`,
        `waited ${lockOpts.waitMs} ms; run forge flow.peers to inspect the holder or forge flow.status to inspect live sessions; retry after the holder finishes, or set --wait-lock <seconds> (0 refuses immediately)`,
        { branch, lock },
      );
    }
    if (error instanceof FlowRegistrySchemaError) {
      return refuse("FLOW-07", error.message, `repair or remove ${registryPath(common)}`, {
        branch,
      });
    }
    throw error;
  }

  // RFC-0097: the post-merge revalidation consults (freeze recheck, worktree
  // resolution) are a coverage segment; measure("teardown") suspends it.
  signpost("resolve:finalization-prep");
  // Only error-severity diagnostics are refusals — warnings (e.g. the
  // FLOW-INT-16 primary-engine notice) must not skip cleanup and journaling.
  if (!inner.integrated || inner.diagnostics.some((d) => d.severity === "error")) return inner;

  // (6) cleanup — outside the lock; every git call runs with -C primary.
  // RFC-1536: prune this session's own id reservations once the branch
  // landed — other sessions' entries stay untouched.
  const worktrees = await worktreeList(primary, io);
  const branchWorktree = worktrees.find((w) => w.branch === branch)?.path ?? entry.worktree;
  if (branchWorktree !== null && inner.freezeFingerprint !== undefined) {
    try {
      if (await worktreeFreeze(branchWorktree) !== inner.freezeFingerprint) {
        return { ...inner, cleanedUp: false, diagnostics: [...inner.diagnostics, { ruleId: "FLOW-INT-28", severity: "error", message: "session changed after freeze before cleanup; develop already moved", fixHint: "preserve and inspect the session changes before deciding cleanup" }] };
      }
    } catch (error) {
      return { ...inner, cleanedUp: false, diagnostics: [...inner.diagnostics, { ruleId: "FLOW-INT-28", severity: "error", message: `session freeze could not be rechecked before cleanup; develop already moved: ${error instanceof Error ? error.message : String(error)}`, fixHint: "preserve and inspect the session before deciding cleanup" }] };
    }
  }
  const cleanup = await measure(
    "teardown",
    () => cleanupIntegrated(
      primary,
      branchWorktree,
      entry,
      common,
      inner.developAfter ?? inner.developBefore ?? "",
      io,
      now.toISOString(),
      entry.port !== null ? "backmerge" : "integrate",
      inner.developBefore ?? undefined,
      inner.toleratedDirt,
      inner.autoResolved,
      {
        reattachedTo: inner.reattachedTo,
        cleaned: inner.cleaned,
        autoCleaned: inner.autoCleaned,
        autocommitSha: inner.autocommitSha,
        restoredImporters: inner.restoredImporters,
        staleImporterCommitSha: inner.staleImporterCommitSha,
      },
      inner.gate?.reportPath ?? undefined,
      inner.gateMode !== undefined &&
        inner.lockHeldMs !== undefined &&
        inner.preLockAttempts !== undefined
        ? {
            gateMode: inner.gateMode,
            lockHeldMs: inner.lockHeldMs,
            preLockAttempts: inner.preLockAttempts,
          }
        : undefined,
      inner.frozenBranchTip,
      opts.allowDurableStateRemoval === true,
      {
        phaseTimings: opts.phaseTimings ?? [],
        unattributedMs: Math.max(
          0,
          (opts.timingAnchor !== undefined
            ? opts.timingAnchor.startupMs + (Date.now() - opts.timingAnchor.enteredAt)
            : Math.round(process.uptime() * 1000)) -
            (opts.phaseTimings ?? []).reduce(
              (acc, t) => (t.parent === undefined ? acc + t.durationMs : acc),
              0,
            ),
        ),
      },
    ),
    (result) => !result.cleanedUp,
    (result) => {
      const refusal = result?.diagnostics.find((diagnostic) => diagnostic.severity === "error");
      return refusal === undefined ? {} : { ruleId: refusal.ruleId };
    },
  );
  if (cleanup.cleanedUp) await pruneReservationsForSession(io, primary, branch);
  return {
    ...inner,
    gate: inner.gate,
    teardown: {
      hook: cleanup.gate,
      residentProcesses: cleanup.residentOutcomes ?? [],
      memorySwept: cleanup.memorySwept ?? [],
      durableEvidenceSwept: cleanup.durableEvidenceSwept ?? [],
      countersJournalMerged: cleanup.countersJournalMerged === true,
      directoryRemoved: cleanup.directoryRemoved === true,
      removed: {
        machineLocal: cleanup.machineLocalRemoved ?? [],
        regenerable: cleanup.regenerableRemoved ?? [],
      },
      durableStateRelocated: cleanup.durableStateRelocated ?? [],
    },
    processScan: cleanup.processScan,
    cleanedUp: cleanup.cleanedUp,
    // Integration warnings (FLOW-INT-16, FLOW-INT-18) survive the cleanup report.
    diagnostics: [
      ...inner.diagnostics.filter((d) => d.severity !== "error"),
      ...cleanup.diagnostics,
    ],
  };
}

export async function runFlowIntegrate(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<FlowIntegrateData>> {
  const { workspaceRoot, logger, outputFormat } = context;
  const io = resolveIo(context.io);
  await requireGit(io);

  const repoRoot = await topLevel(workspaceRoot, io);
  if (repoRoot === null) {
    throw new Error("flow.integrate must run inside a git repository");
  }

  const branchFlag = input.flags["branch"];
  const waitLockFlag = input.flags["wait-lock"];
  const waitLockSeconds = waitLockFlag === undefined ? undefined : Number(waitLockFlag);
  if (waitLockSeconds !== undefined && (!Number.isFinite(waitLockSeconds) || waitLockSeconds < 0 || String(waitLockFlag).trim() === "")) {
    throw new Error("flow.integrate --wait-lock requires a finite nonnegative number of seconds");
  }
  // RFC-0095 AC-6: --prime is valid only together with --dry-run — a usage
  // error is a programmer error and throws, exactly as --wait-lock above.
  if (input.flags["prime"] === true && !(context.dryRun || input.flags["dry-run"] === true)) {
    throw new Error("flow.integrate --prime requires --dry-run; priming persists verdicts for a later real run and never integrates");
  }
  const data = await integrateFlowBranch(repoRoot, io, {
    branch: typeof branchFlag === "string" ? branchFlag : null,
    dryRun: context.dryRun || input.flags["dry-run"] === true,
    prime: input.flags["prime"] === true,
    onProgress: (m) => logger.info(`  ${m}`),
    invoke: context.invoke,
    commandRegistry: context.commandRegistry,
    ...(waitLockSeconds !== undefined ? { lockWaitMs: waitLockSeconds * 1000 } : {}),
    reattach: input.flags["reattach"] === true,
    autoClean: input.flags["auto-clean"] === true,
    allowDurableStateRemoval: input.flags["allow-durable-state-removal"] === true,
    autocommit: input.flags["autocommit"] === true,
    ...(typeof input.flags["accept-weakening"] === "string" &&
    input.flags["accept-weakening"].trim()
      ? { acceptWeakening: input.flags["accept-weakening"] }
      : {}),
    waitForeignSeconds:
      typeof input.flags["wait-foreign"] === "string" ||
      typeof input.flags["wait-foreign"] === "number"
        ? Number(input.flags["wait-foreign"])
        : undefined,
    // RFC-1589: FORGE_INTEGRATE_PRELOCK=1 moves the gate outside the lock;
    // --gate-under-lock is the operator escape hatch back to the old
    // sequence while the comparison runs.
    preLock:
      input.flags["gate-under-lock"] === true ? false : process.env.FORGE_INTEGRATE_PRELOCK === "1",
    noPhaseReuse: input.flags["no-phase-reuse"] === true,
  });

  const refused = data.diagnostics.find((d) => d.severity === "error");
  const preview = context.dryRun || input.flags["dry-run"] === true;
  if (outputFormat === "pretty") {
    if (refused) {
      logger.error(`flow.integrate refused: ${refused.message}`);
    } else {
      logger.section(preview ? "flow.integrate preview" : "flow.integrate");
      logger.info(`  branch:    ${data.branch}`);
      logger.info(`  integrated: ${data.integrated}${data.rebased ? " (rebased)" : ""}`);
      if (!preview) {
        logger.info(
          `  develop:   ${data.developBefore?.slice(0, 9)} → ${data.developAfter?.slice(0, 9)}`,
        );
      }
      logger.info(`  cleanedUp: ${data.cleanedUp}`);
      if (data.gateMode !== undefined) {
        logger.info(
          `  gate mode:  ${data.gateMode}${data.lockHeldMs !== undefined ? ` (lock held ${Math.round(data.lockHeldMs / 1000)}s, attempt ${data.preLockAttempts ?? 1})` : ""}`,
        );
      }
      if (data.toleratedDirt !== undefined && data.toleratedDirt.length > 0) {
        logger.info(
          `  tolerated: ${data.toleratedDirt.map((t) => `${t.path} (${t.class})`).join(", ")}`,
        );
      }
      if (data.toleratedState !== undefined && data.toleratedState.length > 0) {
        logger.info(`  tolerated forge state: ${data.toleratedState.join(", ")}`);
      }
      if (data.reattachedTo !== undefined) {
        logger.info(`  reattached: ${data.reattachedTo}`);
      }
      if (data.cleaned !== undefined && data.cleaned.length > 0) {
        logger.info(`  cleaned: ${data.cleaned.join(", ")}`);
      }
      if (data.autoCleaned !== undefined && data.autoCleaned.length > 0) {
        logger.info(`  auto-cleaned: ${data.autoCleaned.join(", ")}`);
      }
      if (data.autocommitSha !== undefined) {
        logger.info(`  autocommit: ${data.autocommitSha.slice(0, 9)} (${SWEEP_COMMIT_SUBJECT})`);
      }
    }
    // RFC-0097: the accounted wall in one compact line — top-level phases
    // aggregated by name (repeat entries sum), zero-duration entries and
    // sub-phases skipped, the coverage remainder named at the tail. Prints on
    // refusals too — the wait-versus-work question matters most exactly there.
    if (data.phaseTimings !== undefined && data.phaseTimings.length > 0) {
      const totals = new Map<string, number>();
      for (const t of data.phaseTimings) {
        if (t.parent !== undefined || t.durationMs <= 0) continue;
        totals.set(t.phase, (totals.get(t.phase) ?? 0) + t.durationMs);
      }
      const parts = [...totals.entries()].map(
        ([phase, ms]) => `${phase} ${(ms / 1000).toFixed(1)}s`,
      );
      if (data.unattributedMs !== undefined && data.unattributedMs > 0) {
        parts.push(`unattributed ${(data.unattributedMs / 1000).toFixed(1)}s`);
      }
      logger.info(`  timings:   ${parts.join(" · ")}`);
    }
  }

  return {
    data,
    exitCode: refused ? 1 : 0,
    summary: refused
      ? `[flow.integrate] refused: ${refused.ruleId} ${refused.message}`
      : preview
        ? `[flow.integrate] preview: would integrate ${data.branch}; integration and cleanup have not run`
        : `[flow.integrate] ${data.branch} integrated (${data.developBefore?.slice(0, 9)} → ${data.developAfter?.slice(0, 9)}), cleanup ${data.cleanedUp ? "done" : "pending"}`,
    nextSteps: refused
      ? []
      : [
          {
            action: preview
              ? "rerun flow.integrate without --dry-run to integrate the session"
              : data.cleanedUp
                ? "the session worktree is removed — continue in the primary checkout on develop"
                : "integration completed; inspect and resolve the pending worktree cleanup",
            kind: "required",
          },
        ],
  };
}
