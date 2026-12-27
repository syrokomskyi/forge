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
<CHANGE_SUMMARY><item>RFC-0099: merge-topology gate first; pre-rebase verdicts caused by develop moving carry data.preRebase and name the rebase escape; deferred friction.validate warns predictively</item><item>RFC-0090 review r1 F-3/F-6: unreadable content-validation targets refuse; correctness-static data names the judging binary</item><item>RFC-0090: content-validation and correctness-static gates — the real preflight's validator arm and correctness.gate --static evaluated predictively; FLOW-INT-02 warning when the dry-run dirties the worktree</item><item>RFC-0088: FLOW-INT-22 fixHint names the offending commit and its remedy; verified-revert clearing surfaces as a warn verdict</item><item>durable-evidence paths predict carry-over instead of refusal — predicted refusers are the unrecognized protected paths outside the durable class (F-0495/F-0065)</item><item>teardown-safety is honestly observable pre-mutation — the read-only ignored-path scan predicts the FLOW-INT-04 classification in the dry-run (F-0054)</item><item>RFC-0056: structured predictive preflight evaluation model</item></CHANGE_SUMMARY>
*/

import { parse as parseYaml } from "yaml";

import type { CommandRegistry, ForgeInvokeCommand, WorkspaceIO } from "../../src/types.ts";
import { evaluateImplementationApproval } from "../rfc/implementation-approval-gate.ts";
import { dropMergeFixHint, evaluateIntegrationReviewEvidence, terminalViolationFixHint } from "../rfc/review-evidence-gate.ts";
import { canonicalReviewFilename } from "../rfc/handlers/implement-stamp-deviations.ts";
import { loadForgeConfig } from "../../src/config/forge-config.ts";
import { closeStatusFingerprint } from "./session-lifecycle.ts";
import { git, gitEvidence, statusDirty } from "./git.ts";
import { classifyDirtyTree, summarizeClasses } from "./dirty-classify.ts";

export type PreflightVerdict = "pass" | "refuse" | "warn" | "notEvaluated";

/** The closed gate vocabulary of the predictive preflight model (RFC-0056 AC-2). */
export const PREFLIGHT_GATES = [
  "registration",
  "dirty-tree",
  "merge-topology",
  "implementation-approval",
  "review-evidence",
  "content-validation",
  "correctness-static",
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

/**
 * RFC-0099 (review r1 F-1, r2 F-2/F-3): the subset of `ids` named by the
 * `rfcIds`/`adrIds` of a canonical review report — by the evidence gate's own
 * recognizer — that develop added or changed since the fork. Unreadable input
 * covers nothing (the refusal stands).
 */
async function developReviewCoverage(
  worktree: string,
  preRebase: { fork: string; developTip: string },
  reviewsDir: string,
  ids: ReadonlySet<string>,
): Promise<Set<string>> {
  const covered = new Set<string>();
  const normalizedReviewsDir = reviewsDir.replace(/\/+$/, "");
  const changed = await gitEvidence(worktree, ["diff", "--name-only", "--diff-filter=AM", preRebase.fork, preRebase.developTip, "--", reviewsDir]);
  if (changed.exitCode !== 0) return covered;
  for (const path of changed.stdout.split("\n").map((l) => l.trim()).filter((l) => canonicalReviewFilename(l, normalizedReviewsDir))) {
    const blob = await gitEvidence(worktree, ["show", `${preRebase.developTip}:${path}`]);
    if (blob.exitCode !== 0) continue;
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(blob.stdout);
    if (fm === null) continue;
    let parsed: unknown;
    try {
      parsed = parseYaml(fm[1]!);
    } catch {
      continue;
    }
    if (parsed === null || typeof parsed !== "object") continue;
    const record = parsed as { rfcIds?: unknown; adrIds?: unknown };
    const named = [record.rfcIds, record.adrIds].flatMap((v) => (Array.isArray(v) ? v : [])).map((v) => String(v).toUpperCase());
    for (const id of named) if (ids.has(id)) covered.add(id);
  }
  return covered;
}

/** Lines of `a` absent from `b` (porcelain status comparison). */
function diffLines(a: string, b: string): string[] {
  const other = new Set(b.split("\n").filter((l) => l.trim() !== ""));
  return a.split("\n").filter((l) => l.trim() !== "" && !other.has(l));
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
  /** RFC-0099: judge merge topology (FLOW-INT-21) — false for back-merge ports, whose tip is a merge by design. */
  mergeTopology?: boolean;
  /**
   * RFC-0090: evaluate the content validators (FLOW-INT-12/13/14) exactly as
   * the real preflight does. The real run omits it — its own bounded
   * preflight runs the same function — so validators never run twice.
   */
  contentValidation?: {
    primary: string;
    invoke?: ForgeInvokeCommand;
    invokeRoot?: string;
    commandRegistry?: CommandRegistry;
    deferManifestValidation?: boolean;
    standaloneInvokeFactory?: Parameters<typeof import("./preflight.ts").bindContentInvoke>[0]["standaloneInvokeFactory"];
  };
  /** RFC-0090: run `correctness.gate --static` from the authority install against the develop tip. */
  correctnessStatic?: { primary: string; authorityCliPath?: string };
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

  // RFC-0099: develop-moved discriminator — every pre-rebase verdict whose
  // cause may exist only because develop moved names the judged surface.
  const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
  const forkRes = await gitEvidence(input.worktree, ["merge-base", base, "HEAD"]);
  const tipRes = await gitEvidence(input.worktree, ["rev-parse", "--verify", `${base}^{commit}`]);
  const forkSha = forkRes.exitCode === 0 ? forkRes.stdout.trim() : "";
  const developTip = tipRes.exitCode === 0 ? tipRes.stdout.trim() : "";
  const preRebase =
    SHA.test(forkSha) && SHA.test(developTip) && forkSha !== developTip ? { fork: forkSha, developTip } : undefined;
  const preRebaseNote =
    preRebase === undefined
      ? ""
      : ` — judged on the un-rebased branch: develop moved from ${preRebase.fork.slice(0, 12)} to ${preRebase.developTip.slice(0, 12)} since the fork; the real integrate rebases first and judges again`;

  // RFC-0099: merge topology — the exact structural check the real run
  // applies before its rebase (FLOW-INT-21), reported before the review and
  // terminal gates so the dry-run surfaces the merge refusal (and its escape)
  // instead of steering the operator toward a revert of the merge.
  if (input.mergeTopology === false) {
    gates.push({ gate: "merge-topology", verdict: "notEvaluated", message: "back-merge port: the tip is a merge by design" });
  } else {
    const merges = await gitEvidence(input.worktree, ["rev-list", "--merges", `${base}..HEAD`]);
    const mergeShas = merges.exitCode === 0 ? merges.stdout.split("\n").map((l) => l.trim()).filter(Boolean) : [];
    if (merges.exitCode !== 0) {
      gates.push({
        gate: "merge-topology",
        verdict: "refuse",
        ruleId: "FLOW-INT-21",
        message: "the branch topology is unreadable — independent-review freshness cannot be proven before rebase",
        fixHint: "repair the branch git evidence surface, then re-run flow.integrate",
      });
    } else if (mergeShas.length > 0) {
      gates.push({
        gate: "merge-topology",
        verdict: "refuse",
        ruleId: "FLOW-INT-21",
        message:
          "the branch contains merge commits — rebasing would linearize merge-only semantic changes before review freshness could judge them" +
          ` (${mergeShas.map((sha) => sha.slice(0, 12)).join(", ")})`,
        fixHint: dropMergeFixHint(mergeShas),
        data: { mergeCommits: mergeShas },
      });
    } else {
      gates.push({ gate: "merge-topology", verdict: "pass" });
    }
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
        fixHint: terminalViolationFixHint(review.terminalViolations, review.inexactReverts, review.mergeCommits),
        data: {
          ...(preRebase !== undefined ? { preRebase } : {}),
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
      // RFC-0099: when develop's own delta since the fork adds or changes
      // canonical review reports binding every id this refusal names, the rebase
      // may supply what is missing here — the dry-run warns predictively
      // instead of hard-refusing; the real run judges the rebased candidate at
      // full strength (step 3c). An unrelated file under reviewsDir is not
      // evidence (review r1 F-1).
      const failingIds = new Set(review.failures.flatMap((f) => [f.rfcId, f.adrId]).filter((id): id is string => typeof id === "string"));
      // Every refused id must be covered — one uncovered id still refuses the
      // real run, so partial coverage keeps the refusal (review r2 F-2).
      const coveredIds =
        preRebase !== undefined && reviewsDir !== null
          ? await developReviewCoverage(input.worktree, preRebase, reviewsDir, failingIds)
          : new Set<string>();
      const rebaseSuppliesEvidence = failingIds.size > 0 && [...failingIds].every((id) => coveredIds.has(id));
      gates.push({
        gate: "review-evidence",
        verdict: rebaseSuppliesEvidence ? "warn" : "refuse",
        ruleId: "FLOW-INT-21",
        message:
          `${first.message}${preRebaseNote}` +
          (rebaseSuppliesEvidence ? `; develop added or changed a review report binding ${[...failingIds].join(", ")} since the fork, so the rebase may supply this evidence` : ""),
        fixHint:
          (preRebase !== undefined
            ? "flow.integrate rebases onto develop by itself and re-judges review evidence on the rebased candidate (or rebase the session branch onto develop and re-run the dry-run); if the refusal names an RFC the branch itself changed, "
            : "") +
          "obtain closable independent review evidence through the close-time review workflow — fo-review dispatches through rfc.review.dispatch with the configured default model — then close the session and re-run flow.integrate",
        data: {
          ...(preRebase !== undefined ? { preRebase } : {}),
          ...(rebaseSuppliesEvidence ? { rebaseMaySupplyEvidence: true } : {}),
          requiredReviews: review.required,
          requiredAdrReviews: review.requiredAdrs,
          failures: review.failures,
        },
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

  // content-validation (RFC-0090) — the real preflight's validator arm,
  // shared verbatim; the dry-run must not dirty the worktree (FLOW-INT-02).
  if (input.contentValidation !== undefined) {
    const cv = input.contentValidation;
    const porcelain = async () => {
      const r = await gitEvidence(input.worktree, ["status", "--porcelain=v1", "--untracked-files=all"]);
      return r.exitCode === 0 ? r.stdout : null;
    };
    try {
      const before = await porcelain();
      const { bindContentInvoke, evaluateContentValidators } = await import("./preflight.ts");
      const binding = await bindContentInvoke({
        primary: cv.primary,
        branchWorktree: input.worktree,
        io,
        invoke: cv.invoke,
        invokeRoot: cv.invokeRoot,
        commandRegistry: cv.commandRegistry,
        standaloneInvokeFactory: cv.standaloneInvokeFactory,
      });
      const content =
        binding.refuse !== undefined
          ? { refuse: binding.refuse, checked: [] as string[], skipped: [], deferred: [] as string[], targets: undefined }
          : await evaluateContentValidators({
              primary: cv.primary,
              branch: input.branch,
              io,
              contentInvoke: binding.contentInvoke,
              commandNames: binding.commandNames,
              deferManifestValidation: cv.deferManifestValidation,
              runGit: git,
            });
      const after = await porcelain();
      const changedPaths =
        before === null || after === null
          ? []
          : [...new Set([...diffLines(before, after), ...diffLines(after, before)])].map((line) => line.slice(3).trim()).sort();
      const data = {
        checked: content.checked,
        skipped: content.skipped,
        notEvaluated: content.deferred.map((check) => ({
          check,
          reason:
            check === "friction.validate"
              ? "deferred: re-run on the rebased candidate by the real run (RFC-0099)"
              : "deferred to post-rebase regeneration by the real run",
        })),
        ...(content.targets !== undefined
          ? { targets: content.targets.ids, dependents: content.targets.dependents }
          : {}),
        ...(changedPaths.length > 0 ? { worktreeChanged: changedPaths } : {}),
      };
      const deferral = (content as { frictionValidationDeferred?: import("./preflight.ts").PreRebaseDeferral }).frictionValidationDeferred;
      if (content.refuse === undefined && deferral !== undefined) {
        // RFC-0099 (F-0127): the refusal is the fork point's registry, which
        // the rebase replaces — predictive warning, never a hard refusal here.
        gates.push({
          gate: "content-validation",
          verdict: "warn",
          ruleId: deferral.ruleId,
          message: deferral.message,
          fixHint: deferral.fixHint,
          data: { ...data, preRebase: { fork: deferral.fork, developTip: deferral.developTip }, deferredToRebase: ["friction.validate"] },
        });
      } else if (content.refuse !== undefined) {
        gates.push({
          gate: "content-validation",
          verdict: "refuse",
          ruleId: content.refuse.ruleId,
          message: content.refuse.message,
          fixHint: content.refuse.fixHint,
          data: { ...data, ...(content.refuse.data ?? {}) },
        });
      } else if (changedPaths.length > 0) {
        gates.push({
          gate: "content-validation",
          verdict: "warn",
          ruleId: "FLOW-INT-02",
          message: `the dry-run validators changed the worktree status: ${changedPaths.slice(0, 10).join(", ")}${changedPaths.length > 10 ? ", …" : ""}`,
          fixHint: "the real run refuses FLOW-INT-02 on a self-dirtied worktree — find the validator that writes these paths and make it read-only",
          data,
        });
      } else {
        gates.push({ gate: "content-validation", verdict: "pass", data });
      }
    } catch (error) {
      gates.push({
        gate: "content-validation",
        verdict: "notEvaluated",
        message: `the content validators could not be evaluated: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  } else {
    gates.push({ gate: "content-validation", verdict: "notEvaluated", message: "evaluated by the bounded integration preflight of the real run" });
  }

  // correctness-static (RFC-0090) — the gate without oracles, from the
  // authority install, judged against the current develop tip.
  if (input.correctnessStatic !== undefined) {
    const developSha = (await gitEvidence(input.worktree, ["rev-parse", "--verify", `${base}^{commit}`])).stdout.trim();
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(developSha)) {
      gates.push({ gate: "correctness-static", verdict: "notEvaluated", message: `${base} does not resolve — the static correctness gate needs the develop tip` });
    } else {
      const { runCorrectnessStep } = await import("./correctness-step.ts");
      const step = await runCorrectnessStep(io, {
        primary: input.correctnessStatic.primary,
        worktree: input.worktree,
        base: developSha,
        static: true,
        ...(input.correctnessStatic.authorityCliPath !== undefined ? { authorityCliPath: input.correctnessStatic.authorityCliPath } : {}),
      });
      // Review r1 F-6: the dry-run never builds the RFC-0076 base authority
      // (that writes the authority cache); it names which binary judged.
      const { detectAuthoringRuntime } = await import("./session-topology.ts");
      const authoring = input.correctnessStatic.authorityCliPath === undefined && detectAuthoringRuntime(input.correctnessStatic.primary).active;
      const data = {
        base: developSha,
        oracles: "notEvaluated",
        note: `predictive for develop ${developSha}; re-evaluated after rebase`,
        judgedBy: input.correctnessStatic.authorityCliPath ?? "primary-install",
        ...(authoring
          ? { authorityNote: "authoring runtime active: the real run judges with the base-built authority (RFC-0076), not the primary install" }
          : {}),
        ...(step.admittedBranchRfcs !== undefined ? { admittedBranchRfcs: step.admittedBranchRfcs } : {}),
        // RFC-0102: the static pass's PARTIAL shadow — scope "static" means
        // only the static-derivable subset was visible; CORR-GATE-04/05/07
        // need executed oracles and are structurally absent here.
        ...(step.shadowEnforce !== undefined ? { shadowEnforce: step.shadowEnforce } : {}),
      };
      const firstRule = (v: { rule: string; message: string }) => /^(CORR-\d+)\b/.exec(v.message)?.[1] ?? v.rule;
      if (step.staticUnsupported === true) {
        gates.push({ gate: "correctness-static", verdict: "notEvaluated", message: "the authority forge predates correctness.gate --static (RFC-0090)", data });
      } else if (step.status === "not-run") {
        gates.push(
          step.refusal !== undefined
            ? { gate: "correctness-static", verdict: "refuse", ruleId: "FLOW-INT-18", message: step.refusal.message, fixHint: step.refusal.fixHint, data }
            : { gate: "correctness-static", verdict: "notEvaluated", message: step.warning?.message ?? "the correctness gate did not run", data },
        );
      } else if (step.status === "fail") {
        const first = (step.violations ?? []).find((v) => v.severity === "error");
        gates.push({
          gate: "correctness-static",
          verdict: "refuse",
          ruleId: first !== undefined ? firstRule(first) : "FLOW-INT-18",
          message: step.refusal?.message ?? "correctness.gate --static refused",
          fixHint: step.refusal?.fixHint ?? "fix the named manifest entries, commit, then re-run",
          data,
        });
      } else {
        const warning = (step.violations ?? []).find((v) => v.severity === "warning");
        gates.push(
          warning !== undefined
            ? { gate: "correctness-static", verdict: "warn", ruleId: firstRule(warning), message: `correctness.gate --static: ${warning.message}`, data }
            : { gate: "correctness-static", verdict: "pass", message: step.status === "exempt" ? "correctness.mode is exempt" : undefined, data },
        );
      }
    }
  } else {
    gates.push({ gate: "correctness-static", verdict: "notEvaluated", message: "the real run executes the full correctness gate after the rebase" });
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
