/*
<MODULE_CONTRACT>
<purpose>RFC-0056 — predictive evidence-aware integration preflight. Every gate
that can be evaluated before mutation is evaluated once here, producing a
structured pass/refuse/warn/notEvaluated verdict surface with stable rule ids;
checks that inherently depend on rebase or gate execution report notEvaluated
honestly. flow.integrate --dry-run renders this object; real integration reuses
the same evaluation rather than rediscovering failures ad hoc, and reports
explicitly when post-rebase evidence inputs differ from the preflight input
generation.</purpose>
<non-goals>
  <item>No gate weakening — notEvaluated is an honesty surface, never a pass.</item>
  <item>The bounded validator chain of RFC-1528 keeps its own ordering inside the integrate sequence; this model binds its verdict when the chain already ran.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0088: FLOW-INT-22 fixHint names the offending commit and its remedy; verified-revert clearing surfaces as a warn verdict</item><item>durable-evidence paths predict carry-over instead of refusal — predicted refusers are the unrecognized protected paths outside the durable class (F-0495/F-0065)</item><item>teardown-safety is honestly observable pre-mutation — the read-only ignored-path scan predicts the FLOW-INT-04 classification in the dry-run (F-0054)</item><item>RFC-0056: structured predictive preflight evaluation model</item></CHANGE_SUMMARY>
*/

import type { WorkspaceIO } from "../../src/types.ts";
import { evaluateImplementationApproval } from "../rfc/implementation-approval-gate.ts";
import { evaluateIntegrationReviewEvidence, terminalViolationFixHint } from "../rfc/review-evidence-gate.ts";
import { loadForgeConfig } from "../../src/config/forge-config.ts";
import { closeStatusFingerprint } from "./session-lifecycle.ts";
import { statusDirty } from "./git.ts";
import { classifyDirtyTree, summarizeClasses } from "./dirty-classify.ts";

export type PreflightVerdict = "pass" | "refuse" | "warn" | "notEvaluated";

/** The closed gate vocabulary of the predictive preflight model (RFC-0056 AC-2). */
export const PREFLIGHT_GATES = [
  "registration",
  "dirty-tree",
  "implementation-approval",
  "review-evidence",
  "projection-freshness",
  "foreign-operations",
  "teardown-safety",
  "rebase-outcome",
  "repository-gate",
  "correctness-gate",
] as const;
export type PreflightGate = (typeof PREFLIGHT_GATES)[number];

export interface PreflightGateVerdict {
  gate: PreflightGate;
  verdict: PreflightVerdict;
  /** Stable rule id for refusals/warnings — the same id the mutating path uses. */
  ruleId?: string;
  message?: string;
  fixHint?: string;
  data?: unknown;
}

/** The exact input tuple the evaluation bound — RFC-0056 AC-4 generation. */
export interface PreflightInputGeneration {
  headSha: string;
  statusFingerprint: string;
  base: string;
}

export interface IntegrationPreflightEvaluation {
  branch: string;
  evaluatedAt: string;
  inputGeneration: PreflightInputGeneration;
  gates: PreflightGateVerdict[];
}

export function preflightVerdictOf(evaluation: IntegrationPreflightEvaluation, gate: PreflightGate): PreflightGateVerdict | undefined {
  return evaluation.gates.find((g) => g.gate === gate);
}

export function preflightRefusals(evaluation: IntegrationPreflightEvaluation): PreflightGateVerdict[] {
  return evaluation.gates.filter((g) => g.verdict === "refuse");
}

const MUTATION_BOUND_GATES: PreflightGate[] = ["rebase-outcome", "repository-gate", "correctness-gate"];

/** Evaluate every pre-mutation-observable gate over the current branch delta.
 * Gates that inherently depend on the rebase or on gate execution are reported
 * notEvaluated — honest absence, never a silent skip (RFC-0056 AC-2). */
export async function evaluateIntegrationPreflight(input: {
  worktree: string;
  branch: string;
  io: WorkspaceIO;
  base?: string;
  /** Registry-recorded session base — passed through to the approval gate so
   * real integration reuses the identical verdict shape (RFC-0056 AC-3). */
  sessionBase?: string | null;
  /** When false, expensive/non-observable gates degrade to notEvaluated. */
  evaluateReviewEvidence?: boolean;
  now?: Date;
}): Promise<IntegrationPreflightEvaluation> {
  const io = input.io;
  const base = input.base ?? "develop";
  const gates: PreflightGateVerdict[] = [];
  const generation = await closeStatusFingerprint(io, input.worktree);

  // registration consistency is proven by the caller having resolved the
  // entry and worktree — reaching evaluation at all is the pass evidence.
  gates.push({ gate: "registration", verdict: "pass" });

  // dirty-tree classes — observable, non-mutating.
  const dirty = await statusDirty(input.worktree, io);
  const classified = classifyDirtyTree(dirty.entries);
  if (dirty.entries.length === 0) {
    gates.push({ gate: "dirty-tree", verdict: "pass" });
  } else {
    const blocker = classified.filter((c) => c.class !== "disposable");
    gates.push({
      gate: "dirty-tree",
      verdict: blocker.length > 0 ? "refuse" : "warn",
      ruleId: "FLOW-INT-01",
      message: `worktree ${input.worktree} has ${dirty.entries.length} uncommitted change(s)`,
      fixHint:
        "commit or revert the uncommitted changes inside the session worktree, or remediate with --auto-clean / --autocommit, then re-run",
      data: { entries: classified, classes: summarizeClasses(classified), toleratedState: dirty.toleratedState },
    });
  }

  // implementation approval — observable.
  const approval = await evaluateImplementationApproval({
    workspaceRoot: input.worktree,
    base,
    head: "HEAD",
    ...(input.sessionBase != null ? { sessionBase: input.sessionBase } : {}),
  });
  if (approval.length === 0) {
    gates.push({ gate: "implementation-approval", verdict: "pass" });
  } else {
    const first = approval[0]!;
    gates.push({
      gate: "implementation-approval",
      verdict: "refuse",
      ruleId: first.ruleId,
      message: first.message,
      ...(first.fixHint !== undefined ? { fixHint: first.fixHint } : {}),
      // The full diagnostic set rides the verdict so real integration reuses
      // this evaluation object literally instead of re-running the gate.
      data: { diagnostics: approval },
    });
  }

  // independent-review binding — observable whenever the required RFC set is
  // already known (RFC-0056 design: absence must be visible before rebase).
  if (input.evaluateReviewEvidence !== false) {
    let reviewsDir: string | null = null;
    try {
      reviewsDir = loadForgeConfig(input.worktree).bindings?.paths?.reviewsDir ?? "docs/reviews";
    } catch {
      reviewsDir = null;
    }
    const review = await evaluateIntegrationReviewEvidence({
      workspaceRoot: input.worktree,
      base,
      head: "HEAD",
      reviewsDir,
    });
    if (review.terminalViolations.length > 0) {
      const first = review.terminalViolations[0]!;
      gates.push({
        gate: "review-evidence",
        verdict: "refuse",
        ruleId: "FLOW-INT-22",
        message: `${first.rfcId} is terminal; ${first.reason ?? "semantic mutation is not implementation-reviewable lifecycle bookkeeping"}`,
        fixHint: terminalViolationFixHint(review.terminalViolations, review.inexactReverts),
        data: {
          terminalRfcs: review.terminalViolations,
          ...(review.terminalReverted !== undefined && review.terminalReverted.length > 0 ? { terminalReverted: review.terminalReverted } : {}),
        },
      });
    } else if (review.unverifiable === true) {
      gates.push({
        gate: "review-evidence",
        verdict: "notEvaluated",
        message: "the branch delta could not be read — independent-review requirements are unprovable pre-rebase",
      });
    } else if (review.failures.length > 0) {
      const first = review.failures[0]!;
      gates.push({
        gate: "review-evidence",
        verdict: "refuse",
        ruleId: "FLOW-INT-21",
        message: first.message,
        fixHint:
          "obtain closable independent review evidence through the close-time review workflow — fo-review dispatches through rfc.review.dispatch with the configured default model — then close the session and re-run flow.integrate",
        data: { requiredReviews: review.required, requiredAdrReviews: review.requiredAdrs, failures: review.failures },
      });
    } else if (review.terminalReverted !== undefined && review.terminalReverted.length > 0) {
      // RFC-0088: a cleared terminal violation is non-blocking but never
      // silent — the dry-run renders this verdict as a FLOW-INT-22 warning.
      const first = review.terminalReverted[0]!;
      gates.push({
        gate: "review-evidence",
        verdict: "warn",
        ruleId: "FLOW-INT-22",
        message: `${first.rfcId}: ${first.reason ?? "terminal violation cleared by a verified revert"}`,
        data: { requiredReviews: review.required, requiredAdrReviews: review.requiredAdrs, terminalReverted: review.terminalReverted },
      });
    } else {
      gates.push({ gate: "review-evidence", verdict: "pass", data: { requiredReviews: review.required, requiredAdrReviews: review.requiredAdrs } });
    }
  } else {
    gates.push({ gate: "review-evidence", verdict: "notEvaluated", message: "review evidence evaluation disabled by the caller" });
  }

  // teardown-safety — the ignored-path removal scan is read-only evidence
  // (`git status --ignored` plus the declared taxonomy), so the FLOW-INT-04
  // classification IS honestly observable pre-mutation: the dry-run predicts
  // the cleanup refusal instead of letting the real run discover it after
  // the merge has already landed (F-0054 dry-run false confidence). Two
  // honest boundaries ride the data: the scan is pre-sweep by construction
  // (session memory/counters/task payloads the pipeline carries over itself
  // still appear as protected entries), and machine-local verdicts here do
  // not yet reflect live-process upgrades the real teardown applies.
  try {
    const { scanIgnoredRemovalPaths } = await import("./git.ts");
    const scan = await scanIgnoredRemovalPaths(input.worktree, false);
    const countsByClass: Record<string, number> = {};
    for (const item of scan.verdicts) countsByClass[item.class] = (countsByClass[item.class] ?? 0) + 1;
    const sample = (items: readonly { path: string }[]) =>
      items.slice(0, 8).map((item) => item.path).join(", ") + (items.length > 8 ? ", …" : "");
    const scanData = {
      total: scan.verdicts.length,
      countsByClass,
      protected: scan.protected.slice(0, 40).map((item) => ({ path: item.path, class: item.class, remedy: item.remedy })),
      machineLocal: scan.machineLocal.slice(0, 20).map((item) => item.path),
      regenerable: scan.regenerable.slice(0, 20).map((item) => item.path),
      preSweep: true,
    };
    // F-0495/F-0065: the durable-evidence class no longer predicts a refusal —
    // the real teardown carries it into the primary before the blocking
    // verdict (generic sweep for non-mission shapes, relocation for mission
    // state, dedicated sweeps for memory/counters). The honest predicted
    // refusers are the protected paths outside that class — unrecognized
    // evidence the fail-safe default still defends. The sweep itself can
    // still fail closed on an evidence conflict with divergent primary
    // bytes; that comparison needs primary state and stays a declared
    // boundary of the prediction.
    const carryOver = scan.protected.filter((item) => item.class === "durable-evidence");
    const predictedRefusers = scan.protected.filter((item) => item.class !== "durable-evidence");
    const scanDataWithCarryOver = {
      ...scanData,
      carryOver: carryOver.slice(0, 40).map((item) => item.path),
      predictedRefusers: predictedRefusers.length,
    };
    if (predictedRefusers.length > 0) {
      gates.push({
        gate: "teardown-safety",
        verdict: "warn",
        ruleId: "FLOW-INT-04",
        message:
          `${predictedRefusers.length} protected ignored path(s) would refuse worktree cleanup at teardown: ${sample(predictedRefusers)}` +
          (carryOver.length > 0
            ? ` — ${carryOver.length} durable-evidence path(s) carry over into the primary automatically`
            : "") +
          ` — machine-local/regenerable classes clear automatically`,
        fixHint:
          "preserve or archive the unrecognized evidence before the real run, or the merge lands but cleanup refuses FLOW-INT-04 — durable-evidence paths the pipeline carries over itself need no action unless the primary already carries divergent bytes",
        data: scanDataWithCarryOver,
      });
    } else if (carryOver.length > 0) {
      gates.push({
        gate: "teardown-safety",
        verdict: "pass",
        message:
          `${carryOver.length} durable-evidence path(s) carry over into the primary at teardown, ` +
          `${scan.machineLocal.length} machine-local + ${scan.regenerable.length} regenerable auto-clear`,
        data: scanDataWithCarryOver,
      });
    } else {
      gates.push({
        gate: "teardown-safety",
        verdict: "pass",
        message: `${scan.machineLocal.length} machine-local + ${scan.regenerable.length} regenerable ignored path(s), all auto-cleared at teardown`,
        data: scanDataWithCarryOver,
      });
    }
  } catch {
    gates.push({
      gate: "teardown-safety",
      verdict: "notEvaluated",
      message: "the ignored-path evidence surface is unreadable — teardown classification unprovable pre-mutation",
    });
  }

  // projection freshness and foreign operation claims need the
  // integration-lock context (registry scans, owner regeneration) — not
  // honestly observable in a bare pre-mutation evaluation.
  for (const gate of ["projection-freshness", "foreign-operations"] as const) {
    gates.push({ gate, verdict: "notEvaluated", message: "requires the integration sequence context — evaluated inside flow.integrate" });
  }
  // rebase and gate execution are inherently post-mutation.
  for (const gate of MUTATION_BOUND_GATES) {
    gates.push({ gate, verdict: "notEvaluated", message: "depends on rebase or gate execution — never evaluated pre-mutation" });
  }

  return {
    branch: input.branch,
    evaluatedAt: (input.now ?? new Date()).toISOString(),
    inputGeneration: { headSha: generation.headSha, statusFingerprint: generation.statusFingerprint, base },
    gates,
  };
}

/** RFC-0056 AC-4 — compare the preflight input generation against post-rebase
 * inputs and report exactly which generation elements changed. */
export async function evidenceInputGenerationDelta(
  io: WorkspaceIO,
  worktree: string,
  before: PreflightInputGeneration,
): Promise<{ changed: boolean; changedInputs: string[]; after: PreflightInputGeneration }> {
  const current = await closeStatusFingerprint(io, worktree);
  const after: PreflightInputGeneration = {
    headSha: current.headSha,
    statusFingerprint: current.statusFingerprint,
    base: before.base,
  };
  const changedInputs: string[] = [];
  if (after.headSha !== before.headSha) changedInputs.push("head");
  if (after.statusFingerprint !== before.statusFingerprint) changedInputs.push("status-fingerprint");
  return { changed: changedInputs.length > 0, changedInputs, after };
}
