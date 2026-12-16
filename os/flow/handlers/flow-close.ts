/*
<MODULE_CONTRACT>
<purpose>RFC-0055 — governed flow.close orchestration: --prepare captures the close
manifest and emits the machine-readable close plan (dirty inventory, evidence
gaps, integration prediction, teardown prediction); --apply revalidates the
manifest before any mutation, requires explicit work-class dirty disposition,
refuses the ready-to-integrate transition while closable review evidence is
missing (RFC-0081 AC-5), and invokes the canonical flow.integrate machinery.
Failure leaves resumable frozen/blocked state — never a silent half-close.</purpose>
<non-goals>
  <item>No auto-commit of work-class dirty files — commit/park/leave-dirty are deliberate operator dispositions.</item>
  <item>No gate weakening — integrate itself remains the only merge path.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0055/RFC-0081: close orchestration with close-time review enforcement</item></CHANGE_SUMMARY>
*/

import type { ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../../../src/types.ts";
import { resolveIo } from "../../../src/utils/io.ts";
import type { Diagnostic, WorkspaceIO } from "../../../src/types.ts";
import { requireGit } from "../git.ts";
import { resolveFlowCommandTarget } from "../business-targeting.ts";
import { commonGitDir, readRegistry } from "../registry.ts";
import {
  captureCloseManifest,
  evaluateCloseManifest,
  lifecycleActor,
  readLifecycle,
  transitionLifecycle,
} from "../session-lifecycle.ts";
import { evaluateIntegrationPreflight } from "../integration-preflight.ts";
import { evaluateIndependentReviewGate } from "../../rfc/handlers/implement-stamp-deviations.ts";
import { detectRfcImplementationIds } from "../../rfc/review-evidence-gate.ts";
import { createOriginGit } from "../../rfc/verification-origin.ts";
import { loadForgeConfig } from "../../../src/config/forge-config.ts";
import { statusDirty } from "../git.ts";
import { classifyDirtyTree } from "../dirty-classify.ts";
import { integrateFlowBranch } from "./flow-integrate.ts";

export interface FlowClosePlan {
  branch: string;
  state: string;
  dirtyInventory: Array<{ path: string; class: string }>;
  workClassDirty: string[];
  evidenceRequirements: Array<{ rfcId: string; kind: string }>;
  evidenceGaps: Array<{ rfcId: string; message: string }>;
  integrationPrediction: unknown;
  teardownPrediction: { worktree: string; exists: boolean };
  notes: string[];
}

export interface FlowCloseData {
  branch: string | null;
  phase: "prepare" | "apply";
  state: string | null;
  plan?: FlowClosePlan;
  integrated?: boolean;
  diagnostics: Diagnostic[];
}

function refuseData(branch: string | null, phase: "prepare" | "apply", state: string | null, diagnostics: Diagnostic[]): FlowCloseData {
  return { branch, phase, state, diagnostics };
}

function error(ruleId: string, message: string, fixHint: string, data?: unknown): Diagnostic {
  return {
    ruleId,
    severity: "error",
    message,
    fixHint,
    ...(data !== undefined ? { data } : {}),
  } as Diagnostic;
}

/** Detect the independent-review evidence requirements of the branch delta. */
async function evidenceRequirementsFor(worktree: string): Promise<Array<{ rfcId: string; kind: "independent-review" }>> {
  const git = createOriginGit(worktree);
  const detected = await detectRfcImplementationIds(git, "develop", "HEAD");
  return detected.ids.map((rfcId) => ({ rfcId, kind: "independent-review" as const }));
}

/** RFC-0081 AC-5 — re-evaluate the closable review evidence of every required
 * RFC; the ready-to-integrate transition refuses while any gap remains. */
async function reviewEvidenceGaps(
  worktree: string,
  requirements: Array<{ rfcId: string; kind: string }>,
): Promise<Array<{ rfcId: string; message: string }>> {
  let reviewsDir: string | null = null;
  try {
    reviewsDir = loadForgeConfig(worktree).bindings?.paths?.reviewsDir ?? "docs/reviews";
  } catch {
    reviewsDir = null;
  }
  const git = createOriginGit(worktree);
  const gaps: Array<{ rfcId: string; message: string }> = [];
  for (const req of requirements) {
    const result = await evaluateIndependentReviewGate({
      rfcId: req.rfcId,
      git,
      reviewsDir,
      integrationBase: "develop",
    });
    for (const err of result.errors) {
      gaps.push({ rfcId: req.rfcId, message: err.message });
    }
  }
  return gaps;
}

export async function closeFlowBranch(
  repoRoot: string,
  io: WorkspaceIO,
  opts: {
    branch: string;
    phase: "prepare" | "apply";
    leaveDirty?: boolean;
    now?: Date;
  },
): Promise<FlowCloseData> {
  const common = await commonGitDir(io, repoRoot);
  const registry = await readRegistry(io, common);
  const entry = registry.branches.find((b) => b.name === opts.branch);
  if (entry === undefined) {
    return refuseData(opts.branch, opts.phase, null, [
      error("FLOW-CLOSE-01", `${opts.branch} is not a registered flow branch`, "close applies to registered sessions — run flow.status to inspect the registry"),
    ]);
  }
  const worktree = entry.worktree;
  if (worktree === null) {
    return refuseData(opts.branch, opts.phase, null, [
      error("FLOW-CLOSE-01", `${opts.branch} has no worktree — held entries do not close through flow.close`, "unhold or discard the branch deliberately"),
    ]);
  }
  const actor = lifecycleActor();

  if (opts.phase === "prepare") {
    // RFC-0055 AC-1 — the machine-readable close plan.
    const lifecycle = await readLifecycle(io, common, opts.branch);
    if (lifecycle !== null && (lifecycle.state === "integrated" || lifecycle.state === "discarded")) {
      return refuseData(opts.branch, opts.phase, lifecycle.state, [
        error("FLOW-CLOSE-02", `${opts.branch} is already ${lifecycle.state} — terminal lifecycle states do not close again`, "inspect the journal evidence with flow.digest"),
      ]);
    }
    const dirty = await statusDirty(worktree, io);
    const classified = classifyDirtyTree(dirty.entries);
    const inventory = classified.map((c) => ({ path: c.path, class: c.class }));
    const workClassDirty = classified.filter((c) => c.class !== "disposable").map((c) => c.path);
    const requirements = await evidenceRequirementsFor(worktree);
    const gaps = await reviewEvidenceGaps(worktree, requirements);
    const preflight = await evaluateIntegrationPreflight({ worktree, branch: opts.branch, io });

    // Freeze: capture the close manifest and transition. An already-frozen
    // session re-freezes through the legal active intermediary — the history
    // records the explicit re-freeze rather than silently overwriting state.
    const manifest = await captureCloseManifest(io, worktree, { actor, evidenceRequirements: requirements });
    const current = await readLifecycle(io, common, opts.branch);
    if (current !== null && current.state === "frozen-for-close") {
      await transitionLifecycle(io, common, {
        branch: opts.branch,
        to: "active",
        actor,
        detail: "unfreeze for close re-preparation",
      });
    }
    if ((await readLifecycle(io, common, opts.branch))?.state !== "frozen-for-close") {
      await transitionLifecycle(io, common, {
        branch: opts.branch,
        to: "frozen-for-close",
        actor,
        manifest,
        detail: "flow.close --prepare freeze",
      });
    }

    const plan: FlowClosePlan = {
      branch: opts.branch,
      state: "frozen-for-close",
      dirtyInventory: inventory,
      workClassDirty,
      evidenceRequirements: requirements,
      evidenceGaps: gaps,
      integrationPrediction: {
        inputGeneration: preflight.inputGeneration,
        gates: preflight.gates,
      },
      teardownPrediction: { worktree, exists: await io.exists(worktree) },
      notes: [
        "work-class dirty files require explicit commit, park, or --leave-dirty disposition at apply time",
        "friction and handoff recording remains operator-deliberate — close does not invent entries",
      ],
    };
    return { branch: opts.branch, phase: "prepare", state: "frozen-for-close", plan, diagnostics: [] };
  }

  // --apply ---------------------------------------------------------------
  const lifecycle = await readLifecycle(io, common, opts.branch);
  if (lifecycle === null || (lifecycle.state !== "frozen-for-close" && lifecycle.state !== "ready-to-integrate" && lifecycle.state !== "blocked")) {
    return refuseData(opts.branch, opts.phase, lifecycle?.state ?? null, [
      error(
        "FLOW-CLOSE-03",
        `${opts.branch} is not frozen for close (state ${lifecycle?.state ?? "unrecorded"})`,
        "run flow.close --prepare first — apply executes only against a valid frozen close manifest",
      ),
    ]);
  }
  const manifest = lifecycle.manifest;
  if (manifest === undefined) {
    return refuseData(opts.branch, opts.phase, lifecycle.state, [
      error("FLOW-CLOSE-03", `${opts.branch} carries no close manifest`, "run flow.close --prepare to capture the close manifest"),
    ]);
  }

  // RFC-0055 AC-2 — a changed session refuses before any mutation.
  const evaluation = await evaluateCloseManifest(io, worktree, manifest);
  if (!evaluation.unchanged && evaluation.diagnostic !== null) {
    return refuseData(opts.branch, opts.phase, lifecycle.state, [
      error(
        evaluation.diagnostic.ruleId,
        evaluation.diagnostic.message,
        "re-run flow.close --prepare so the close manifest binds current inputs — never apply a stale close",
        evaluation.diagnostic.data,
      ),
    ]);
  }

  // RFC-0055 AC-3 — work-class dirty requires an explicit disposition.
  const workClassDirty = manifest.dirtyInventory.filter((e) => e.class !== "disposable").map((e) => e.path);
  if (workClassDirty.length > 0 && opts.leaveDirty !== true) {
    return refuseData(opts.branch, opts.phase, lifecycle.state, [
      error(
        "FLOW-CLOSE-04",
        `${opts.branch} carries ${workClassDirty.length} work-class dirty file(s): ${workClassDirty.slice(0, 8).join(", ")}`,
        "commit them deliberately, park the session, or re-run flow.close --apply --leave-dirty as an explicit operator disposition — close never auto-commits work",
        { workClassDirty },
      ),
    ]);
  }

  // RFC-0081 AC-5 — the ready-to-integrate transition refuses while a
  // required independent review is missing or stale, naming the RFC ids.
  const gaps = await reviewEvidenceGaps(worktree, manifest.evidenceRequirements);
  if (gaps.length > 0) {
    const ids = [...new Set(gaps.map((g) => g.rfcId))].sort();
    return refuseData(opts.branch, opts.phase, lifecycle.state, [
      error(
        "FLOW-CLOSE-05",
        `${opts.branch} cannot transition to ready-to-integrate — missing closable independent review evidence for ${ids.join(", ")}`,
        "obtain closable independent review evidence through the close-time review workflow — fo-review dispatches through rfc.review.dispatch with the configured default model — commit it inside the session, then re-run flow.close --prepare",
        { gaps },
      ),
    ]);
  }

  if (lifecycle.state !== "ready-to-integrate") {
    await transitionLifecycle(io, common, {
      branch: opts.branch,
      to: "ready-to-integrate",
      actor,
      detail: "close evidence complete",
    });
  }

  // Canonical integration — never a bypass.
  const result = await integrateFlowBranch(repoRoot, io, {
    branch: opts.branch,
    dryRun: false,
    ...(opts.now !== undefined ? { now: opts.now } : {}),
  });
  if (!result.integrated) {
    // RFC-0055 AC-4 — failure leaves an explicit resumable blocked state.
    try {
      const current = await readLifecycle(io, common, opts.branch);
      if (current !== null && current.state === "blocked") {
        // the integrate wiring already recorded the blockage with detail
      } else if (current !== null && current.state !== "integrated") {
        await transitionLifecycle(io, common, {
          branch: opts.branch,
          to: "blocked",
          actor,
          detail: "flow.close apply integration failed — resumable after remediation",
        });
      }
    } catch {
      /* lifecycle is audit */
    }
    return {
      branch: opts.branch,
      phase: "apply",
      state: "blocked",
      integrated: false,
      diagnostics: result.diagnostics,
    };
  }
  return { branch: opts.branch, phase: "apply", state: "integrated", integrated: true, diagnostics: result.diagnostics };
}

export async function runFlowClose(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<FlowCloseData>> {
  const { logger, outputFormat } = context;
  const io = resolveIo(context.io);
  await requireGit(io);

  const target = await resolveFlowCommandTarget(input, context, io, "flow.close");
  if (target.diagnostics.length > 0 || target.repoRoot === null) {
    const diagnostics = target.diagnostics.length > 0
      ? target.diagnostics
      : [error("FLOW-TARGET-01", "flow.close target could not be resolved", "run inside a git repository")];
    const refused = diagnostics[0];
    if (outputFormat === "pretty" && refused) logger.error(`flow.close refused: ${refused.message}`);
    return {
      data: { branch: null, phase: "prepare", state: null, diagnostics },
      exitCode: 1,
      summary: `[flow.close] refused: ${refused?.ruleId ?? "FLOW-TARGET"} ${refused?.message ?? "target refusal"}`,
    };
  }

  const prepare = input.flags["prepare"] === true;
  const apply = input.flags["apply"] === true;
  if (prepare === apply) {
    const diagnostics = [error("FLOW-CLOSE-01", "exactly one of --prepare or --apply is required", "flow.close --prepare emits the close plan; flow.close --apply executes it")];
    if (outputFormat === "pretty") logger.error(`flow.close refused: ${diagnostics[0]!.message}`);
    return {
      data: { branch: null, phase: "prepare", state: null, diagnostics },
      exitCode: 1,
      summary: `[flow.close] refused: FLOW-CLOSE-01 ${diagnostics[0]!.message}`,
    };
  }

  const branchFlag = input.flags["branch"];
  if (typeof branchFlag !== "string" || branchFlag.trim() === "") {
    const diagnostics = [error("FLOW-CLOSE-01", "flow.close requires --branch <name>", "run flow.status to inspect closeable sessions")];
    if (outputFormat === "pretty") logger.error(`flow.close refused: ${diagnostics[0]!.message}`);
    return {
      data: { branch: null, phase: prepare ? "prepare" : "apply", state: null, diagnostics },
      exitCode: 1,
      summary: `[flow.close] refused: FLOW-CLOSE-01 ${diagnostics[0]!.message}`,
    };
  }

  const data = await closeFlowBranch(target.repoRoot, io, {
    branch: branchFlag,
    phase: prepare ? "prepare" : "apply",
    leaveDirty: input.flags["leave-dirty"] === true,
  });
  const refused = data.diagnostics.find((d) => d.severity === "error");
  if (outputFormat === "pretty") {
    if (refused) logger.error(`flow.close refused: ${refused.message}`);
    else if (data.phase === "prepare") logger.info(`[flow.close] ${data.branch} frozen for close — plan emitted`);
    else logger.info(`[flow.close] ${data.branch} ${data.integrated === true ? "integrated" : "apply incomplete"}`);
  }
  return {
    data,
    exitCode: refused !== undefined ? 1 : 0,
    summary: refused !== undefined
      ? `[flow.close] refused: ${refused.ruleId ?? ""} ${refused.message}`
      : `[flow.close] ${data.branch} ${data.phase}${data.integrated === true ? " integrated" : ""}`,
  };
}
