/*
<MODULE_CONTRACT>
<purpose>flow.discard — drop a registered auto branch without integrating
(RFC-1487). Refuses on a held entry (FLOW-DIS-01), a teardown refusal
(FLOW-DIS-02), or a dirty worktree without --dirty (FLOW-DIS-03). Removes
the worktree (--force only with --dirty), force-deletes the branch, drops
the registry entry and journals the operator's reason.</purpose>
<non-goals>
  <item>No branch rescue — discard is the operator's explicit drop; the reason is journaled for the outbound wave.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>Dirty check runs before the teardown script — a discard we will refuse on dirt never executes repository code.</item>
  <item>`git branch -D` (not -d): a discarded branch is by definition unmerged.</item>
  <item>All post-removal git calls run with -C &lt;primary&gt; — the caller's cwd may be the removed worktree (AUDIT G3).</item>
  <item>Task-file preservation runs before teardown, owner.kind task only — a copy failure refuses the discard (FLOW-DIS-02).</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
<item>RFC-0035: guard mission durable state during discard with relocation and journalled override</item>
<item>RFC-1509: record task-file preservation decisions in flow handlers</item>
<item>RFC-1509: close RFC-1509 review r1 findings — mark-failed escape, open-error refusal, dry-run coverage</item>
<item>RFC-1509: record RFC-1509 preserve-before-teardown ordering in key decisions</item>
<item>RFC-1515: harden forge flow worktree lifecycle against vanished paths, forge-local state, dead-holder locks and generated drift</item>
<item>RFC-1515: close rfc-1515 review findings — delete tolerated paths before worktree remove, prune vanished registrations, verified branch -D, shared held-lock render, gated e2e throw, journal toleratedState, edge tests</item>
  <history> RFC-0028, RFC-1487, RFC-1491, RFC-1509 </history>
</CHANGE_SUMMARY>
*/

import type {
  Diagnostic,
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
  WorkspaceIO,
} from "../../../src/types.ts";
import { resolveIo } from "../../../src/utils/io.ts";
import { backfillFlowSessionStart, emitFlowSessionTerminalOnce } from "../../../src/telemetry/lifecycle.ts";
import {
  branchExists,
  currentBranch,
  git,
  requireGit,
  removeWorktreePreservingIgnored,
  protectedIgnoredPaths,
  statusDirty,
  worktreeList,
} from "../git.ts";
import { LockTimeoutError } from "../locks.ts";
import {
  appendJournal,
  commonGitDir,
  FlowRegistrySchemaError,
  readRegistry,
  registryPath,
  updateRegistry,
} from "../registry.ts";
import { runFlowScript, type FlowScriptResult } from "../scripts.ts";
import { preserveTaskFiles, taskFilesMatchArchive, validateTaskPreservation } from "../task-files.ts";
import { pruneReservationsForSession } from "../../rfc/next-id.ts";
import { assertDurableStateSafeToRemove, type DurableStateRelocation } from "../durable-state.ts";
import { sweepSessionMemory, mergeCountersJournal } from "../teardown-carryover.ts";
import { primaryWorktree } from "../worktree-path.ts";
import { resolveFlowCommandTarget } from "../business-targeting.ts";
import { rm } from "node:fs/promises";
import { join } from "node:path";

export interface FlowDiscardData {
  processScan?: import("../resident-processes.ts").ResidentProcessScan;
  branch: string | null;
  discarded: boolean;
  reason: string | null;
  teardown: FlowScriptResult | null;
  durableStateRelocated?: DurableStateRelocation[];
  diagnostics: Diagnostic[];
}

function refuse(
  ruleId: string,
  message: string,
  fixHint: string,
  partial?: Partial<FlowDiscardData>,
): FlowDiscardData {
  return {
    branch: partial?.branch ?? null,
    discarded: false,
    reason: partial?.reason ?? null,
    teardown: partial?.teardown ?? null,
    ...(partial?.durableStateRelocated !== undefined ? { durableStateRelocated: partial.durableStateRelocated } : {}),
    ...(partial?.processScan ? {processScan: partial.processScan} : {}),
    diagnostics: [{ ruleId, severity: "error", message, fixHint }],
  };
}

/**
 * Core of flow.discard — the reason is required (journaled so the outbound
 * wave can tell a dropped session from an integrated one).
 */
export async function discardFlowBranch(
  repoRoot: string,
  io: WorkspaceIO,
  opts: {
    branch: string | null;
    reason: string | null;
    dirty: boolean;
    dryRun: boolean;
    allowDurableStateRemoval?: boolean;
    now?: Date;
  },
): Promise<FlowDiscardData> {
  let processScan: import("../resident-processes.ts").ResidentProcessScan | undefined;
  let durableStateRelocated: DurableStateRelocation[] = [];
  let durableOverrideMissionIds: string[] = [];
  const durableWarnings: Diagnostic[] = [];
  const residentOutcomes: Array<{ pid: number; command: string; stopped: boolean }> = [];
  const perform = async (): Promise<FlowDiscardData> => {
  const now = opts.now ?? new Date();

  if (opts.reason === null || opts.reason.trim() === "") {
    return refuse(
      "FLOW-DIS-04",
      "--reason is required — the journal records why the work was dropped",
      're-run with --reason "<operator\'s words>"',
    );
  }

  const branch = opts.branch ?? (await currentBranch(repoRoot, io));
  if (branch === null) {
    return refuse(
      "FLOW-DIS-04",
      "no --branch given and the current worktree is not on a branch",
      "pass --branch auto/<kind>-<YYMMDD>-<NN>-<slug> explicitly",
    );
  }

  const common = await commonGitDir(io, repoRoot);
  let entry;
  try {
    entry = (await readRegistry(io, common)).branches.find((b) => b.name === branch) ?? null;
  } catch (error) {
    if (error instanceof FlowRegistrySchemaError) {
      return refuse("FLOW-07", error.message, `repair or remove ${registryPath(common)}`, {
        branch,
      });
    }
    throw error;
  }
  if (entry === null) {
    return refuse(
      "FLOW-DIS-04",
      `${branch} is not a registered session/task branch`,
      "check flow.status for registered entries; delete plain branches with git branch -D",
      { branch },
    );
  }
  if (entry.held !== null) {
    return refuse(
      "FLOW-DIS-01",
      `${branch} is held — held branches are never discarded`,
      "release the hold first with flow.unhold --branch <held branch>",
      { branch },
    );
  }

  const primary = await primaryWorktree(io, repoRoot);
  const worktrees = await worktreeList(primary, io);
  const worktree = worktrees.find((w) => w.branch === branch)?.path ?? entry.worktree;

  const worktreePresent = worktree !== null && (await io.exists(worktree));
  if (worktreePresent) {
    // RFC-0034: stop residents rooted in the doomed worktree rather than
    // refusing — the directory is being discarded either way; record them.
    const {inspectResidentProcesses, stopResidentProcesses} = await import("../resident-processes.ts");
    processScan = await inspectResidentProcesses(worktree);
    // RFC-0034: residents are stopped rather than negotiated with — but a
    // dry run observes only; it never signals processes or sweeps state.
    if (!opts.dryRun) {
      residentOutcomes.push(...await stopResidentProcesses(processScan));
      // RFC-0034: carry session memory and counters into the primary before
      // the preservation scan — swept sources no longer block as durable data.
      await sweepSessionMemory(worktree, primary, io);
      await mergeCountersJournal(worktree, primary, io);
    }
    if (entry.owner.kind === "task") {
      try { await validateTaskPreservation(common, worktree, entry.owner.id); }
      catch (error) {
        return refuse("FLOW-DIS-02", String(error), "preserve the task payload and resolve the archive conflict before cleanup", { branch });
      }
    }
    const protectedPaths = (await protectedIgnoredPaths(worktree)).filter((name) =>
      !(entry.owner.kind === "task" && (name === ".forge/task" || name.startsWith(".forge/task/"))) &&
      !name.startsWith("missions/"));
    if (protectedPaths.length > 0) {
      return refuse(
        "FLOW-DIS-02",
        `worktree ${worktree} contains ignored data requiring preservation: ${protectedPaths.slice(0, 10).join(", ")}`,
        "preserve or explicitly remove the listed data, then retry; the worktree and registry remain intact",
        { branch },
      );
    }
  }
  if (opts.dryRun) {
    const dirty = worktreePresent ? (await statusDirty(worktree, io)).entries : [];
    return {
      branch,
      discarded: false,
      reason: opts.reason,
      teardown: null,
      diagnostics:
        dirty.length > 0 && !opts.dirty
          ? [
              {
                ruleId: "FLOW-DIS-03",
                severity: "error",
                message: `worktree ${worktree} has ${dirty.length} uncommitted change(s): ${dirty.slice(0, 10).join(", ")}`,
                fixHint:
                  "re-run with --dirty to acknowledge discarding the uncommitted changes, or commit/integrate them first",
              },
            ]
          : [],
    };
  }

  let teardownRan: FlowScriptResult | null = null;
  let toleratedPaths: string[] = [];
  // RFC-1515 AC-3: a vanished worktree skips the dirty gate and teardown —
  // cleanup proceeds to `git branch -D` + the registry drop, recovering the
  // orphaned entry in one command.
  if (worktreePresent) {
    const dirty = (await statusDirty(worktree, io)).entries;
    if (dirty.length > 0 && !opts.dirty) {
      return refuse(
        "FLOW-DIS-03",
        `worktree ${worktree} has ${dirty.length} uncommitted change(s): ${dirty.slice(0, 10).join(", ")}`,
        "re-run with --dirty to acknowledge discarding the uncommitted changes, or commit/integrate them first",
        { branch },
      );
    }

    // RFC-0035: mission durable-state protection is authoritative before
    // teardown. Closed missions relocate to the primary checkout; open,
    // unreadable, or conflicting missions refuse unless the explicit operator
    // override was passed.
    const durableState = await assertDurableStateSafeToRemove(worktree, primary, io);
    durableStateRelocated = durableState.relocated;
    if (!durableState.safe) {
      const message = durableState.refusal?.message ?? "mission durable state is not safe to remove";
      const fixHint = durableState.refusal?.fixHint ?? "resolve the mission state before removal";
      if (!opts.allowDurableStateRemoval) {
        return refuse("WT-GATE-01", message, fixHint, { branch });
      }
      durableOverrideMissionIds = durableState.missions.map((mission) => mission.id);
      durableWarnings.push({
        ruleId: "WT-GATE-01",
        severity: "warning",
        message: `${message} — removing anyway because --allow-durable-state-removal was passed`,
        fixHint: "the override is journalled; do not treat this as evidence preservation",
      });
    }

    // RFC-1509 Q-16: preserve BEFORE the teardown hook — a `git clean -fdx`
    // teardown would destroy .forge/task/ with the rest of the worktree.
    if (entry.owner.kind === "task") {
      try {
        await preserveTaskFiles(common, worktree, entry.owner.id, io);
      } catch (error) {
        return refuse(
          "FLOW-DIS-02",
          `could not preserve .forge/task/ for ${entry.owner.id}: ${error instanceof Error ? error.message : String(error)}`,
          "copy the task files aside by hand, then re-run — the branch and registry entry are kept",
          { branch },
        );
      }
    }

    const teardown = await runFlowScript(io, "worktree-teardown", {
      primary,
      cwd: worktree,
      env: { FLOW_PRIMARY: primary, FLOW_BRANCH: branch, FLOW_ACTION: "discard" },
    });
    teardownRan = teardown;
    if (teardown.status === "failed") {
      return refuse(
        "FLOW-DIS-02",
        `hooks/worktree-teardown.sh refused the discard (exit ${teardown.exitCode}): ${teardown.stderrTail}`,
        `resolve what ${primary}/hooks/worktree-teardown.sh demands, then re-run`,
        { branch, teardown },
      );
    }

    if (entry.owner.kind === "task" && await io.exists(join(worktree, ".forge/task")) &&
        !(await taskFilesMatchArchive(worktree, join(common, "forge", "tasks", entry.owner.id)))) {
      return refuse("FLOW-DIS-02", "task payload changed after archival; worktree retained",
        "preserve the changed task payload, then retry cleanup", { branch, teardown });
    }
    // RFC-1515: `statusDirty` predicts `git worktree remove` — allowlisted
    // forge-local state is untracked-not-ignored, so a tolerated-only tree
    // still refuses removal. Delete the tolerated paths first (declared-
    // disposable state; task payloads are already preserved above); real
    // entries leave remove to report them.
    const {inspectResidentProcesses, stopResidentProcesses} = await import("../resident-processes.ts");
    processScan = await inspectResidentProcesses(worktree);
    residentOutcomes.push(...await stopResidentProcesses(processScan));
    if (!opts.dirty) {
      const residual = await statusDirty(worktree, io);
      if (residual.entries.length === 0 && residual.toleratedState.length > 0) {
        toleratedPaths = residual.toleratedState;
        for (const rel of residual.toleratedState) {
          await rm(join(worktree, rel), { force: true, recursive: true });
        }
      }
    }
    const liveRegistration = (await worktreeList(primary, io)).some((item) => item.path === worktree);
    if (liveRegistration) {
      const remove = await removeWorktreePreservingIgnored(primary, io, worktree, opts.dirty, false, entry.owner.kind === "task" ? join(common, "forge", "tasks", entry.owner.id) : undefined, opts.allowDurableStateRemoval === true);
      processScan = remove.processScan ?? processScan;
      if (remove.exitCode !== 0) {
        return refuse(
          "FLOW-DIS-02",
          `git worktree remove ${worktree} failed: ${remove.stderr.trim()}`,
          "clear the blocker and re-run — the branch and registry entry are kept",
          { branch, teardown, processScan },
        );
      }
    }
    // RFC-0034: an unregistered leftover directory shell is removed by Forge
    // rather than left invisible (FLOW-INT-30).
    if (await io.exists(worktree)) {
      const registered = await worktreeList(primary, io);
      if (!registered.some((item) => item.path === worktree)) {
        try {
          await rm(worktree, { recursive: true });
          durableWarnings.push({
            ruleId: "FLOW-INT-30",
            severity: "warning",
            message: `worktree directory ${worktree} survived git worktree remove and was removed by Forge`,
            fixHint: "no action required; the directory was unregistered leftover state",
          });
        } catch {
          return refuse(
            "FLOW-DIS-02",
            `leftover worktree directory ${worktree} could not be removed`,
            "remove the unregistered directory by hand, then re-run",
            { branch, teardown, processScan },
          );
        }
      }
    }
  }

  // W1-1: the journal records the tip being deleted, not the base — capture
  // it before `branch -D`.
  const branchWasPresent = await branchExists(primary, io, branch);
  const deletedTip = branchWasPresent
    ? (await git(primary, io, ["rev-parse", branch])).stdout.trim()
    : "unknown";
  if (await branchExists(primary, io, branch)) {
    // RFC-1515 AC-3: a vanished worktree leaves a stale `git worktree`
    // registration that pins the branch — prune it so `branch -D` proceeds.
    if (worktree !== null && !worktreePresent) {
      await git(primary, io, ["worktree", "prune"]);
    }
    const del = await git(primary, io, ["branch", "-D", branch]);
    if (del.exitCode !== 0) {
      return refuse(
        "FLOW-DIS-02",
        `git branch -D ${branch} failed: ${del.stderr.trim()}`,
        "inspect the git error — the registry entry is kept for a re-run",
        { branch },
      );
    }
  }

  await pruneReservationsForSession(io, primary, branch);

  try {
    await updateRegistry(io, common, (r) => ({
      ...r,
      branches: r.branches.filter((b) => b.name !== branch),
    }));
    // The cancellation becomes fact at the registry drop. The terminal event
    // is emitted before the fallible journal append: a journal failure must
    // not strand a session whose registry entry is already gone without any
    // recoverable lifecycle evidence.
    try {
      await backfillFlowSessionStart({
        io,
        cwd: primary,
        commonGitDir: common,
        branch,
        branchKind: entry.kind,
        openedAt: entry.openedAt,
      });
      await emitFlowSessionTerminalOnce({
        io,
        cwd: primary,
        commonGitDir: common,
        branch,
        branchKind: entry.kind,
        phase: "cancelled",
        outcome: "cancelled",
        commandName: "flow.discard",
        at: now,
        openedAt: entry.openedAt,
      });
    } catch {
    }
    if (durableStateRelocated.length > 0) {
      await appendJournal(io, common, {
        at: now.toISOString(),
        event: "durable-state-relocated",
        branch,
        sha: deletedTip,
        detail: `relocated closed mission state: ${durableStateRelocated.map((item) => item.id).join(", ")}`,
        missions: durableStateRelocated.map((item) => item.id),
        durableStateRelocated,
      });
    }
    if (durableOverrideMissionIds.length > 0) {
      await appendJournal(io, common, {
        at: now.toISOString(),
        event: "durable-state-override",
        branch,
        sha: deletedTip,
        detail: `operator allowed removal of durable mission state: ${durableOverrideMissionIds.join(", ")}`,
        missions: durableOverrideMissionIds,
      });
    }
    await appendJournal(io, common, {
      at: now.toISOString(),
      event: "discard",
      branch,
      sha: deletedTip,
      base: entry.baseSha,
      detail: branchWasPresent ? opts.reason : `${opts.reason} (branch already missing; no tip observed)`,
      ...(toleratedPaths.length > 0 ? { toleratedState: toleratedPaths } : {}),
    });
    // RFC-0054: discard is a terminal lifecycle transition.
    try {
      const { recordLifecycleBestEffort, lifecycleActor } = await import("../session-lifecycle.ts");
      const { commonGitDir } = await import("../registry.ts");
      const common = await commonGitDir(io, repoRoot);
      await recordLifecycleBestEffort(io, common, {
        branch,
        to: "discarded",
        actor: lifecycleActor(),
        detail: "flow.discard",
      });
    } catch {
      /* lifecycle is audit, not gate */
    }
  } catch (error) {
    if (error instanceof LockTimeoutError || error instanceof FlowRegistrySchemaError) {
      return refuse("FLOW-07", error.message, `repair or remove ${registryPath(common)}`, {
        branch,
        reason: opts.reason,
        teardown: teardownRan,
      });
    }
    throw error;
  }

  return {
    branch,
    discarded: true,
    processScan,
    reason: opts.reason,
    teardown: teardownRan,
    durableStateRelocated,
    diagnostics: residentOutcomes.length > 0
      ? [...durableWarnings, {
          ruleId: "FLOW-INT-31",
          severity: "warning" as const,
          message: `resident processes stopped before removal: ${residentOutcomes.map((outcome) => `${outcome.pid} (${outcome.command})${outcome.stopped ? "" : " — SIGKILL ignored, still running"}`).join(", ")}`,
          fixHint: residentOutcomes.every((outcome) => outcome.stopped)
            ? "no action required; the processes were rooted in the deleted worktree"
            : "a process ignored SIGKILL and may still hold the deleted path as its working directory; inspect it by pid",
        }]
      : durableWarnings,
  };
  };
  return {...await perform(), ...(processScan ? {processScan} : {})};
}

export async function runFlowDiscard(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<FlowDiscardData>> {
  const { logger, outputFormat } = context;
  const io = resolveIo(context.io);
  await requireGit(io);

  const target = await resolveFlowCommandTarget(input, context, io, "flow.discard");
  if (target.diagnostics.length > 0 || target.repoRoot === null) {
    const data: FlowDiscardData = target.diagnostics.length > 0
      ? { branch: null, discarded: false, reason: null, teardown: null, diagnostics: target.diagnostics }
      : refuse("FLOW-TARGET-01", "flow.discard target could not be resolved", "run inside a git repository");
    const refused = data.diagnostics[0];
    if (outputFormat === "pretty" && refused) logger.error(`flow.discard refused: ${refused.message}`);
    return {
      data,
      exitCode: 1,
      summary: `[flow.discard] refused: ${refused?.ruleId ?? "FLOW-TARGET"} ${refused?.message ?? "target refusal"}`,
    };
  }
  const repoRoot = target.repoRoot;

  const branchFlag = input.flags["branch"];
  const reasonFlag = input.flags["reason"];
  const data = await discardFlowBranch(repoRoot, io, {
    branch: typeof branchFlag === "string" ? branchFlag : null,
    reason: typeof reasonFlag === "string" ? reasonFlag : null,
    dirty: input.flags["dirty"] === true,
    allowDurableStateRemoval: input.flags["allow-durable-state-removal"] === true,
    dryRun: context.dryRun || input.flags["dry-run"] === true,
  });

  const refused = data.diagnostics.find((d) => d.severity === "error");
  if (outputFormat === "pretty") {
    if (refused) logger.error(`flow.discard refused: ${refused.message}`);
    else logger.info(`discarded ${data.branch} — ${data.reason}`);
  }

  return {
    data,
    exitCode: refused ? 1 : 0,
    summary: refused
      ? `[flow.discard] refused: ${refused.ruleId} ${refused.message}`
      : `[flow.discard] discarded ${data.branch} (${data.reason})`,
  };
}
