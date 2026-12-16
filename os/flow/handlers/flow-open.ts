/*
<MODULE_CONTRACT>
<purpose>flow.open — open a session or task branch in its own worktree
(RFC-1487). Assigns the next free NN for today's UTC date across local
branches, remote-tracking refs and the registry, creates
auto/&lt;kind&gt;-&lt;YYMMDD&gt;-&lt;NN&gt;-&lt;slug&gt; from the tip of
develop in &lt;parent&gt;/&lt;repo&gt;@&lt;branch-slug&gt;, records the
registry entry, journals the open, then runs the primary's optional
hooks/worktree-setup.sh.</purpose>
<non-goals>
  <item>No activation — repositories opt in via flow.install; the wave-4 switch-over wires sessions to this command.</item>
  <item>No task dispatch — --kind task records an --owner id; no queue consumes it yet.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>NN is kind-agnostic: the highest NN for today's date across every auto name source — daily sequence stays unique.</item>
  <item>Branch-name collisions retry with the next NN at most 3 times — the parallel-open race resolves locklessly.</item>
  <item>A failed setup script is reported, never rolled back — worktree and registry entry stay; exit 1.</item>
  <item>The sweep + mid-operation refusal is opt-in via FlowOpenCoreOptions.sweepPrimary — internal opens keep warn-only (RFC-1599).</item>
  <item>Untracked repo-identity files (forge.yaml, forge.generated.yaml) never sweep — moving one would demote the primary.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-0036: flow.open --adopt registers existing unregistered auto branches</item>
  <item>RFC-0036: enumerate every swept path and use unstage-oriented guidance</item>
  <item>RFC-1599: FLOW-OPEN-01 becomes the documented sweep — every tracked-dirt + non-ignored-untracked path moves into the new worktree's index and the primary restores to HEAD via checkout-index; a mid-operation primary (merge/rebase/cherry-pick) refuses without mutating either checkout</item>
  <item>RFC-1536: owning-checkout routing, FLOW-OPEN-01 dirty-primary warning, shared governance-id allocation (RFC+ADR)</item>
  <item>RFC-1536: evidence — routing/warning tests, FLOW-OPEN-10 validation renumber, owning-worktree doc rule, frictions F-0091/F-0096/F-0106/F-0119 addressed</item>
  <item>RFC-1533: pending-branch summary + primaryMutations on the result; FLOW-OPEN-02 freed for the registry-unreadable warning (refusal renumbered to FLOW-OPEN-11)</item>
  <item>ADR-0129: F-0186/F-0187 — FLOW-INT-03 names paths + three-way remedy, FLOW-OPEN-01 same hint, forge CLI kernel-command hint</item>
  <history>ADR-0124, RFC-1487, RFC-1490</history>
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
import {
  branchTip,
  ensureRerere,
  git,
  listLocalBranchTips,
  listRemoteBranches,
  worktreeList,
  requireGit,
  statusTracked,
  topLevel,
} from "../git.ts";
import { formatFlowBranch, parseFlowBranch, type FlowBranchKind } from "../branch-name.ts";
import { FOREIGN_PRIMARY_DIRT_HINT } from "../dirty-classify.ts";
import {
  applySweep,
  detectPrimaryMidOperation,
  enumerateSweepPlan,
  type SweepPlan,
  type SweepResult,
} from "../primary-dirt.ts";
import { LockTimeoutError } from "../locks.ts";
import { detectRepoKind } from "../repo-kind.ts";
import {
  appendJournal,
  commonGitDir,
  FlowRegistrySchemaError,
  readRegistry,
  registryPath,
  updateRegistry,
  type FlowRegistryEntry,
} from "../registry.ts";
import { runFlowScript, type FlowScriptResult } from "../scripts.ts";
import { flowWorktreePath, primaryWorktree } from "../worktree-path.ts";
import { businessDiscoverySync } from "../../../src/business/runtime.ts";
import { resolveProductTarget } from "../../../src/business/targeting.ts";
import { emitFlowSessionLifecycle } from "../../../src/telemetry/lifecycle.ts";
import { authoringSessionOpenProjection, type AuthoringSessionOpenProjection } from "../session-topology.ts";

const OPEN_MAX_ATTEMPTS = 3;

export interface FlowOpenOptions {
  /** Raw --kind value; validated to session|task before anything else. */
  kind: string;
  slug: string;
  brief: string | null;
  /** Required for task; sessions default to "unspecified" (AUDIT C2). */
  owner: string | null;
  /** RFC-0036: adopt an existing unregistered auto/ branch instead of
   * allocating a fresh branch. Mutually exclusive with --kind/--slug. */
  adopt?: string | null;
  dryRun: boolean;
  /** Injected clock — NN dates and registry timestamps (never Date.now inside). */
  now?: Date;
}

/** Injectable open core (RFC-1490) — flow.cut/fix call this directly. */
export interface FlowOpenCoreOptions {
  kind: FlowBranchKind;
  slug: string;
  brief: string | null;
  /** Registry owner — session/task kind plus an id (e.g. `release`, operator session). */
  owner: { kind: "session" | "task"; id: string };
  dryRun: boolean;
  now?: Date;
  /** Registry base — task/session open on develop, fix on main. */
  base?: "develop" | "main";
  /** Ref the worktree branches from — defaults to the base. */
  baseRef?: string;
  /** Back-merge port payload (RFC-1490) — non-null only on port branches. */
  port?: { mainSha: string; tags: string[] };
  /** Journal event for the open — "open" normally, "fix" for flow.fix. */
  journalEvent?: "open" | "fix";
  /** RFC-1599: sweep all primary dirt into the new worktree's index and refuse
   * on a mid-operation primary (merge/rebase/cherry-pick). Only the flow.open
   * command surface opts in — internal opens (flow.cut release, flow.fix,
   * backmerge ports) keep the RFC-1536 warn-only contract because their
   * branches must never adopt unrelated uncommitted paths. */
  sweepPrimary?: boolean;
}

export interface FlowOpenData {
  repoKind: "governed";
  branch: string | null;
  worktree: string | null;
  base: "develop" | "main";
  baseSha: string | null;
  opened: boolean;
  setup: FlowScriptResult | null;
  /** RFC-1533: tracked-dirty paths in the primary at open time (the sweep's
   * input — empty when clean or already refused before the status read). */
  primaryMutations: string[];
  /** RFC-1599: the sweep outcome — paths moved into the worktree's index and
   * per-path refusals left in the primary; null on dry-run, refusals, and
   * non-sweep internal opens. */
  sweep: SweepResult | null;
  /** RFC-1533: registered siblings excluding the branch just opened;
   * null when the registry could not be read for the summary (FLOW-OPEN-02). */
  pending: {
    total: number;
    byKind: { session: number; task: number; fix: number };
    stale: number;
    missing: number;
  } | null;
  /** RFC-0076: additive authoring-runtime projection; absent for ordinary managed products. */
  sessionLane?: AuthoringSessionOpenProjection["sessionLane"];
  authoritySeed?: AuthoringSessionOpenProjection["authoritySeed"];
  diagnostics: Diagnostic[];
}

function refuse(ruleId: string, message: string, fixHint: string): FlowOpenData {
  return {
    repoKind: "governed",
    branch: null,
    worktree: null,
    base: "develop",
    baseSha: null,
    opened: false,
    setup: null,
    primaryMutations: [],
    sweep: null,
    pending: null,
    diagnostics: [{ ruleId, severity: "error", message, fixHint }],
  };
}

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Highest NN for `date` among candidate auto branch names; returns max+1. */
export function nextFlowSeq(names: string[], yymmdd: string): number {
  let max = 0;
  for (const raw of names) {
    const parsed = parseFlowBranch(raw);
    if (parsed && parsed.date === yymmdd) max = Math.max(max, parsed.seq);
  }
  return max + 1;
}

function adoptRefuse(message: string): FlowOpenData {
  return refuse(
    "FLOW-OPEN-13",
    message,
    "choose an existing unregistered auto/ branch whose commits you accept; adoption registers it without rewriting or judging them",
  );
}

/**
 * RFC-0036: register an existing unregistered auto/ branch as a session.
 * Adoption never creates commits, never sweeps primary dirt, and never runs
 * the setup hook — it is registry/worktree topology only; flow.integrate
 * remains the judge of the branch's content.
 */
export async function adoptFlowBranch(
  repoRoot: string,
  io: WorkspaceIO,
  opts: { branch: string; brief: string | null; owner: string | null; dryRun: boolean; now?: Date },
): Promise<FlowOpenData> {
  const now = opts.now ?? new Date();
  const branch = opts.branch;
  if (!branch.startsWith("auto/")) {
    return adoptRefuse(`branch ${branch} cannot be adopted: not an auto/ branch`);
  }
  const parsed = parseFlowBranch(branch);
  if (parsed === null) {
    return adoptRefuse(`branch ${branch} cannot be adopted: outside the fixed auto/<kind>-<YYMMDD>-<NN>-<slug> grammar`);
  }

  const detection = await detectRepoKind(repoRoot, io);
  if (!detection.ok) {
    return refuse(
      "FLOW-OPEN-06",
      `${detection.detail} — flow.open only opens branches in governed repositories`,
      "fix forge.generated.yaml or remove the marker before opening a session",
    );
  }
  if (detection.repoKind.kind !== "governed") {
    return refuse(
      "FLOW-OPEN-06",
      `repository is ${detection.repoKind.kind}, not governed`,
      "adopt the fixed branch model with flow.install before flow.open",
    );
  }

  const primary = await primaryWorktree(io, repoRoot, { mode: "bestEffort" });
  const common = await commonGitDir(io, repoRoot);
  let registry;
  try {
    registry = await readRegistry(io, common);
  } catch (error) {
    if (error instanceof FlowRegistrySchemaError) {
      return refuse("FLOW-07", error.message, `repair or remove ${registryPath(common)}`);
    }
    throw error;
  }
  if (registry.branches.some((entry) => entry.name === branch)) {
    return adoptRefuse(`branch ${branch} cannot be adopted: already registered`);
  }
  const tip = await branchTip(repoRoot, io, branch);
  if (tip === null || tip === "") {
    return adoptRefuse(`branch ${branch} cannot be adopted: branch does not exist`);
  }
  const developSha = await branchTip(repoRoot, io, "develop");
  if (developSha === null || developSha === "") {
    return refuse(
      "FLOW-OPEN-11",
      "local branch develop does not exist",
      "adopt the fixed branch model with flow.install first",
    );
  }
  const mergeBase = await git(primary, io, ["merge-base", "develop", branch]);
  if (mergeBase.exitCode !== 0 || !/^[0-9a-f]{40}$/.test(mergeBase.stdout.trim())) {
    return adoptRefuse(`branch ${branch} cannot be adopted: no develop merge-base`);
  }

  const worktrees = await worktreeList(primary, io, { mode: "bestEffort" });
  const checkedOut = worktrees.find((worktree) => worktree.branch === branch);
  let worktree = checkedOut !== undefined && await io.exists(checkedOut.path)
    ? checkedOut.path
    : null;
  const predicted = worktree ?? flowWorktreePath(primary, branch);
  if (opts.dryRun) {
    return {
      repoKind: "governed",
      branch,
      worktree: predicted,
      base: "develop",
      baseSha: mergeBase.stdout.trim(),
      opened: false,
      setup: { status: "skipped", exitCode: null, stderrTail: "", stdout: "" },
      primaryMutations: [],
      sweep: null,
      pending: null,
      diagnostics: [],
    };
  }

  if (worktree === null) {
    worktree = predicted;
    if (await io.exists(worktree)) {
      return refuse(
        "FLOW-OPEN-03",
        `target worktree path ${worktree} already exists`,
        "remove the stale directory or repair the existing worktree registration before adoption",
      );
    }
    // A vanished manual worktree can leave a prunable registration that pins
    // the branch. Pruning stale metadata is the documented fallback before
    // recreating the checkout; live worktrees are untouched by git itself.
    await git(primary, io, ["worktree", "prune"]);
    const add = await git(primary, io, ["worktree", "add", worktree, branch]);
    if (add.exitCode !== 0) {
      return refuse(
        "FLOW-OPEN-09",
        `git worktree add ${worktree} ${branch} failed (exit ${add.exitCode}): ${add.stderr.trim()}`,
        "inspect the git error — a stale registration or occupied path may need cleanup",
      );
    }
  }

  const iso = now.toISOString();
  const entry: FlowRegistryEntry = {
    name: branch,
    kind: "session",
    base: "develop",
    baseSha: mergeBase.stdout.trim(),
    worktree,
    owner: { kind: "session", id: opts.owner ?? "unspecified" },
    brief: opts.brief,
    openedAt: iso,
    updatedAt: iso,
    held: null,
    port: null,
  };
  try {
    await updateRegistry(io, common, (r) => ({
      ...r,
      branches: [...r.branches.filter((b) => b.name !== branch), entry],
    }));
    await appendJournal(io, common, {
      at: iso,
      event: "open",
      branch,
      sha: tip,
      detail: opts.brief ?? `adopted existing branch ${branch}`,
    });
    // RFC-0054: the session enters the authoritative lifecycle as active.
    try {
      const { recordLifecycleBestEffort, lifecycleActor } = await import("../session-lifecycle.ts");
      await recordLifecycleBestEffort(io, common, {
        branch,
        to: "active",
        actor: lifecycleActor(),
        detail: "flow.open",
        sha: tip,
      });
    } catch {
      /* lifecycle is audit, not gate */
    }
  } catch (error) {
    if (error instanceof LockTimeoutError) {
      return refuse(
        "FLOW-07",
        `registry lock ${error.lockPath} still held after 10 s`,
        "a live flow command holds the lock — retry, or remove the lock if the holder died",
      );
    }
    if (error instanceof FlowRegistrySchemaError) {
      return refuse("FLOW-07", error.message, `repair or remove ${registryPath(common)}`);
    }
    throw error;
  }
  try {
    await emitFlowSessionLifecycle({
      io,
      cwd: primary,
      commonGitDir: common,
      branch,
      branchKind: "session",
      phase: "started",
      commandName: "flow.open",
      at: now,
    });
  } catch {
  }

  return {
    repoKind: "governed",
    branch,
    worktree,
    base: "develop",
    baseSha: mergeBase.stdout.trim(),
    opened: true,
    setup: { status: "skipped", exitCode: null, stderrTail: "", stdout: "" },
    primaryMutations: [],
    sweep: null,
    pending: null,
    diagnostics: [],
  };
}

/**
 * Core of flow.open — callable with an injected clock; every refusal path is
 * a diagnostic in the returned data, nothing mutates unless opened: true.
 */
export async function openFlowBranch(
  repoRoot: string,
  io: WorkspaceIO,
  opts: FlowOpenOptions,
): Promise<FlowOpenData> {
  // Flags — FLOW-OPEN-10/05 first, before any git fact is consulted.
  if (opts.adopt !== undefined && opts.adopt !== null && opts.adopt !== "") {
    if (opts.kind !== "" || opts.slug !== "") {
      return refuse(
        "FLOW-OPEN-10",
        "--adopt is incompatible with --kind and --slug",
        "run flow.open --adopt <branch> by itself; the adopted branch supplies kind and slug",
      );
    }
    return adoptFlowBranch(repoRoot, io, {
      branch: opts.adopt,
      brief: opts.brief,
      owner: opts.owner,
      dryRun: opts.dryRun,
      ...(opts.now !== undefined ? { now: opts.now } : {}),
    });
  }
  if (opts.kind !== "session" && opts.kind !== "task") {
    return refuse(
      "FLOW-OPEN-10",
      `invalid --kind '${opts.kind}'`,
      "use --kind session or --kind task",
    );
  }
  if (opts.kind === "task" && (opts.owner === null || opts.owner === "")) {
    return refuse(
      "FLOW-OPEN-05",
      "--kind task requires --owner <task-id>",
      "pass the queue task id via --owner, or use --kind session",
    );
  }
  return openFlowBranchCore(repoRoot, io, {
    kind: opts.kind,
    slug: opts.slug,
    brief: opts.brief,
    owner: { kind: opts.kind, id: opts.owner ?? "unspecified" },
    dryRun: opts.dryRun,
    now: opts.now,
    sweepPrimary: true,
  });
}

/**
 * Open core — every refusal path is a diagnostic in the returned data,
 * nothing mutates unless opened: true. flow.cut calls it with
 * kind `session`, owner `{kind: "session", id: "release"}`.
 */
export async function openFlowBranchCore(
  repoRoot: string,
  io: WorkspaceIO,
  opts: FlowOpenCoreOptions,
): Promise<FlowOpenData> {
  const now = opts.now ?? new Date();
  const base = opts.base ?? "develop";
  const baseRef = opts.baseRef ?? base;

  if (!SLUG_RE.test(opts.slug) || opts.slug.length < 3 || opts.slug.length > 48) {
    return refuse(
      "FLOW-OPEN-10",
      `invalid --slug '${opts.slug}'`,
      "slug must match ^[a-z0-9]+(-[a-z0-9]+)*$ and be 3..48 characters",
    );
  }

  // Governed repository only — the fixed model's guard is what makes the
  // branch meaningful.
  const detection = await detectRepoKind(repoRoot, io);
  if (!detection.ok) {
    return refuse(
      "FLOW-OPEN-06",
      `${detection.detail} — flow.open only opens branches in governed repositories`,
      "fix forge.generated.yaml or remove the marker before opening a session",
    );
  }
  if (detection.repoKind.kind !== "governed") {
    return refuse(
      "FLOW-OPEN-06",
      `repository is ${detection.repoKind.kind}, not governed`,
      "adopt the fixed branch model with flow.install before flow.open",
    );
  }

  // Existence and tip are one verdict input: probing them separately would
  // pay a second serialized evidence window and could observe a moved ref.
  const baseSha = await branchTip(repoRoot, io, baseRef);
  if (baseSha === null || baseSha === "") {
    return refuse(
      "FLOW-OPEN-11",
      `local branch ${baseRef} does not exist`,
      base === "develop"
        ? "adopt the fixed branch model with flow.install first"
        : "cut a release first — flow.fix opens from the main tip",
    );
  }

  // Primary-checkout topology is path resolution, not a verdict input
  // (RFC-0077). The destination is re-proven operationally by the worktree
  // mutation itself; using a judged consult here only serializes another
  // evidence window into every ordinary open.
  const primary = await primaryWorktree(io, repoRoot, { mode: "bestEffort" });
  const common = await commonGitDir(io, repoRoot);
  const authoringProjection = await authoringSessionOpenProjection(repoRoot, baseSha);

  // RFC-1599: only the flow.open surface sweeps — internal opens keep the
  // RFC-1536 warn-only contract (FLOW-OPEN-01 warning, no mutation).
  const sweepPrimary = opts.sweepPrimary === true;
  const dirtyPrimaryDiags: Diagnostic[] = [];
  let sweepPlan: SweepPlan = { entries: [], trackedPaths: [], toleratedState: [] };
  let primaryMutations: string[] = [];
  if (sweepPrimary) {
    // FLOW-OPEN-01: a mid-operation primary (merge/rebase/cherry-pick in
    // flight) refuses — sweeping uncommitted state would corrupt the
    // operation. Zero mutation on this path.
    const midOp = await detectPrimaryMidOperation(common, io);
    if (midOp !== null) {
      return refuse(
        "FLOW-OPEN-01",
        `primary checkout is mid-${midOp} — sweeping uncommitted state would corrupt the in-flight operation`,
        `finish or abort the ${midOp} in the primary first; to keep paths for a session, copy them into the session worktree and restore the primary copy with git show HEAD:<path> > <path>`,
      );
    }
    // Enumerate the sweep input once — tracked composite state plus
    // non-ignored untracked files. The sweep itself runs after `worktree add`
    // inside the attempt loop, on the winning worktree only.
    sweepPlan = await enumerateSweepPlan(primary, io);
    primaryMutations = sweepPlan.trackedPaths;
  } else {
    // RFC-1536/RFC-1533 FLOW-OPEN-01 (internal callers): warn when the primary
    // checkout carries tracked mutations — the sweep does NOT move them into
    // the worktree. Warning severity, exit code unchanged; the same
    // diagnostic fires at flow.check so the condition is visible between opens.
    const primaryStatus = await statusTracked(primary, io);
    if (!primaryStatus.vanished) {
      primaryMutations = primaryStatus.entries.map((e) => e.slice(3));
    }
    if (primaryMutations.length > 0) {
      const shown = primaryMutations.slice(0, 10);
      dirtyPrimaryDiags.push({
        ruleId: "FLOW-OPEN-01",
        severity: "warning",
        message:
          `primary checkout carries ${primaryMutations.length} tracked mutation(s): ${shown.join(", ")}` +
          (primaryMutations.length > shown.length
            ? ` (+${primaryMutations.length - shown.length} more)`
            : "") +
          " — they are NOT swept into the worktree; commit or move them first",
        fixHint: FOREIGN_PRIMARY_DIRT_HINT,
      });
    }
  }

  // Candidate names — local branches, remote-tracking auto refs, registry.
  let registryNames: string[];
  try {
    const registry = await readRegistry(io, common);
    registryNames = registry.branches.map((b) => b.name);
  } catch (error) {
    if (error instanceof FlowRegistrySchemaError) {
      return refuse(
        "FLOW-07",
        error.message,
        `repair or remove ${registryPath(common)} — every flow command reads it`,
      );
    }
    throw error;
  }
  // Candidate names and the pending projection are advisory open-time
  // data, not verdict inputs: a missed or phantom collision only changes
  // the previewed sequence number, while the real branch allocation is
  // atomically enforced by `git worktree add -b` below. RFC-1633's
  // bestEffort mode is therefore the correct contour here; keeping these
  // three reads judged would serialize three full evidence windows into
  // every ordinary open without strengthening any verdict.
  const [localTips, remote, worktrees] = await Promise.all([
    listLocalBranchTips(repoRoot, io, { mode: "bestEffort" }),
    listRemoteBranches(repoRoot, io, { mode: "bestEffort" }),
    worktreeList(repoRoot, io, { mode: "bestEffort" }),
  ]);
  const local = localTips.map((tip) => tip.name);
  // Remote-tracking shorts are `<remote>/<branch>` — strip the remote segment
  // so parseFlowBranch sees the auto name.
  const remoteNames = remote.map((r) => r.slice(r.indexOf("/") + 1));
  const candidates = [...local, ...remoteNames, ...registryNames];

  const yy = String(now.getUTCFullYear() % 100).padStart(2, "0");
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  const today = `${yy}${mm}${dd}`;

  let seq = nextFlowSeq(candidates, today);
  if (seq > 99) {
    return refuse(
      "FLOW-OPEN-04",
      `no free NN for ${today} — 99 branches already opened today`,
      "discard stale auto branches with flow.discard and re-run tomorrow",
    );
  }

  const ownerId = opts.owner.id;
  const iso = now.toISOString();

  // ADR-0124: repair shared rerere config idempotently at worktree setup —
  // a repo adopted before ADR-0124 self-heals on the next session open.
  // Never blocks: a config write failure is a warning, not a refusal.
  const rerereDiags: Diagnostic[] = [];
  if (!opts.dryRun) {
    for (const failure of await ensureRerere(repoRoot, io)) {
      rerereDiags.push({
        ruleId: "FLOW-OPEN-08",
        severity: "warning",
        message: `rerere config repair failed: ${failure}`,
        fixHint: `run git config rerere.enabled true && git config rerere.autoupdate true in ${repoRoot}`,
      });
    }
  }

  // RFC-1533 pending summary — registered siblings excluding the branch just
  // opened. This intentionally does NOT expand collectFlowStatus here: that
  // projection repeats serialized judged consults for distance/dirty/last
  // facts the open summary never reports. The same registry facts are instead
  // folded against the already-needed branch-tip and worktree enumerations.
  // A registry or filesystem read failure still degrades to pending:null +
  // FLOW-OPEN-02 — surfacing must never wedge worktree creation.
  const localTipByName = new Map(localTips.map((tip) => [tip.name, tip.committerTimeMs]));
  const worktreeByBranch = new Map(
    worktrees.filter((w) => w.branch !== null).map((w) => [w.branch as string, w.path]),
  );
  const staleBeforeMs = now.getTime() - 72 * 3_600_000;
  const pendingSummary = async (
    excludeName: string,
  ): Promise<{ pending: FlowOpenData["pending"]; diags: Diagnostic[] }> => {
    const unreadable = {
      pending: null,
      diags: [
        {
          ruleId: "FLOW-OPEN-02" as const,
          severity: "warning" as const,
          message: "flow registry absent or unreadable — pending-branch summary unavailable",
          fixHint: `run flow.check for registry diagnostics; repair or remove ${registryPath(common)}`,
        },
      ],
    };
    try {
      // On the success path the registry always exists (registration wrote
      // it) — the absent branch is reachable on a dry-run over a repo that
      // never opened a flow branch.
      if (!(await io.exists(registryPath(common)))) return unreadable;
      const registry = await readRegistry(io, common);
      const rows: { kind: FlowRegistryEntry["kind"]; missing: boolean; stale: boolean }[] = [];
      for (const entry of registry.branches) {
        if (entry.name === excludeName) continue;
        const branchRefExists = localTipByName.has(entry.name);
        const checkedOutPath = worktreeByBranch.get(entry.name);
        const worktreePath = checkedOutPath ?? entry.worktree;
        const worktreeExists = worktreePath !== null && (await io.exists(worktreePath));
        const missing = entry.held === null && !branchRefExists && !worktreeExists;
        const newest = Math.max(
          localTipByName.get(entry.name) ?? 0,
          Date.parse(entry.updatedAt) || 0,
        );
        const stale = !missing && entry.held === null && newest > 0 && newest < staleBeforeMs;
        rows.push({ kind: entry.kind, missing, stale });
      }
      const siblings = rows.filter((row) => !row.missing);
      return {
        pending: {
          total: siblings.length,
          byKind: {
            session: siblings.filter((row) => row.kind === "session").length,
            task: siblings.filter((row) => row.kind === "task").length,
            fix: siblings.filter((row) => row.kind === "fix").length,
          },
          stale: siblings.filter((row) => row.stale).length,
          missing: rows.filter((row) => row.missing).length,
        },
        diags: [],
      };
    } catch {
      return unreadable;
    }
  };

  for (let attempt = 1; attempt <= OPEN_MAX_ATTEMPTS; attempt++) {
    const name = formatFlowBranch({
      kind: opts.kind as FlowBranchKind,
      date: now,
      seq,
      slug: opts.slug,
    });
    // candidates gains each tried name so a collision retry picks the next NN.
    const worktree = flowWorktreePath(primary, name);

    if (await io.exists(worktree)) {
      return refuse(
        "FLOW-OPEN-03",
        `target worktree path ${worktree} already exists`,
        "remove the stale directory or pick a different --slug",
      );
    }

    if (opts.dryRun) {
      const pending = await pendingSummary(name);
      // Command-path dry-run previews the sweep — the same FLOW-OPEN-01
      // visibility the warn-only path gives internal callers.
      const previewDiags: Diagnostic[] = [];
      if (sweepPrimary && sweepPlan.entries.length > 0) {
        previewDiags.push({
          ruleId: "FLOW-OPEN-01",
          severity: "warning",
          message: `primary checkout carries ${sweepPlan.entries.length} uncommitted path(s) — a real open sweeps them into the worktree index`,
          fixHint: "commit them in the primary first, or let the open stage them on the new branch",
        });
      }
      return {
        repoKind: "governed",
        branch: name,
        worktree,
        base,
        baseSha,
        opened: false,
        setup: { status: "skipped", exitCode: null, stderrTail: "", stdout: "" },
        ...(authoringProjection ?? {}),
        primaryMutations,
        sweep: null,
        pending: pending.pending,
        diagnostics: [...dirtyPrimaryDiags, ...previewDiags, ...pending.diags],
      };
    }

    const add = await git(primary, io, ["worktree", "add", "-b", name, worktree, baseRef]);
    if (add.exitCode !== 0) {
      const collision =
        add.stderr.includes("already exists") || add.stderr.includes("is already used");
      if (collision) {
        if (attempt < OPEN_MAX_ATTEMPTS) {
          seq = nextFlowSeq([...candidates, name], today);
          if (seq > 99) {
            return refuse(
              "FLOW-OPEN-04",
              `no free NN for ${today} — 99 branches already opened today`,
              "discard stale auto branches with flow.discard and re-run tomorrow",
            );
          }
          continue;
        }
        return refuse(
          "FLOW-OPEN-04",
          `branch name still collides after ${OPEN_MAX_ATTEMPTS} attempts (${name})`,
          "a parallel flow.open is racing — re-run, or inspect refs/heads/auto/*",
        );
      }
      return refuse(
        "FLOW-OPEN-09",
        `git worktree add -b ${name} failed (exit ${add.exitCode}): ${add.stderr.trim()}`,
        "inspect the git error — a stale ref or lock may need cleanup",
      );
    }

    const entry: FlowRegistryEntry = {
      name,
      kind: opts.kind,
      base,
      baseSha,
      worktree,
      owner: opts.owner,
      brief: opts.brief,
      openedAt: iso,
      updatedAt: iso,
      held: null,
      port: opts.port ?? null,
    };
    try {
      await updateRegistry(io, common, (r) => ({
        ...r,
        branches: [...r.branches.filter((b) => b.name !== name), entry],
      }));
      await appendJournal(io, common, {
        at: iso,
        event: opts.journalEvent ?? "open",
        branch: name,
        sha: baseSha,
        detail: opts.brief ?? `${opts.kind} opened by ${ownerId}`,
      });
      // RFC-0054: the session enters the authoritative lifecycle as active.
      try {
        const { recordLifecycleBestEffort, lifecycleActor } = await import("../session-lifecycle.ts");
        await recordLifecycleBestEffort(io, common, {
          branch: name,
          to: "active",
          actor: lifecycleActor(),
          detail: "flow.open",
          sha: baseSha,
        });
      } catch {
        /* lifecycle is audit, not gate */
      }
    } catch (error) {
      if (error instanceof LockTimeoutError) {
        return refuse(
          "FLOW-07",
          `registry lock ${error.lockPath} still held after 10 s`,
          "a live flow command holds the lock — retry, or remove the lock if the holder died",
        );
      }
      if (error instanceof FlowRegistrySchemaError) {
        return refuse("FLOW-07", error.message, `repair or remove ${registryPath(common)}`);
      }
      throw error;
    }
    try {
      await emitFlowSessionLifecycle({
        io,
        cwd: primary,
        commonGitDir: common,
        branch: name,
        branchKind: opts.kind,
        phase: "started",
        commandName: "flow.open",
        at: now,
      });
    } catch {
      }

    // RFC-1599: the documented sweep — every enumerated dirt path moves into
    // the new worktree's index and the primary restores to HEAD. Runs after
    // registration so a per-path failure never strands an unregistered
    // worktree; refused paths stay in the primary under a warning. Internal
    // callers (sweepPrimary unset) never reach this — sweep stays null.
    const sweep = sweepPrimary ? await applySweep(primary, worktree, sweepPlan.entries, io) : null;
    const sweepDiags: Diagnostic[] = [];
    if (sweep !== null && sweep.swept.length > 0) {
      sweepDiags.push({
        ruleId: "FLOW-OPEN-01",
        severity: "warning",
        message:
          `swept ${sweep.swept.length} path(s) into the worktree index: ${sweep.swept.join(", ")}` +
          " — the primary is clean",
        fixHint:
          "Before the first commit, run `git status --short`; unstage swept entries that are not yours with `git rm --cached <path>`.",
      });
    }
    for (const [path, reason] of Object.entries(sweep?.refused ?? {})) {
      sweepDiags.push({
        ruleId: "FLOW-OPEN-01",
        severity: "warning",
        message: `could not sweep ${path}: ${reason} — it stays in the primary`,
        fixHint: FOREIGN_PRIMARY_DIRT_HINT,
      });
    }

    const setup = await runFlowScript(io, "worktree-setup", {
      primary,
      cwd: worktree,
      env: { FLOW_PRIMARY: primary, FLOW_BRANCH: name },
    });
    const setupDiag: Diagnostic[] =
      setup.status === "failed"
        ? [
            {
              ruleId: "FLOW-OPEN-07",
              severity: "error",
              message: `hooks/worktree-setup.sh failed (exit ${setup.exitCode}): ${setup.stderrTail}`,
              fixHint: `fix ${primary}/hooks/worktree-setup.sh — the worktree ${worktree} and its registry entry are kept`,
            },
          ]
        : [];

    const pending = await pendingSummary(name);
    return {
      repoKind: "governed",
      branch: name,
      worktree,
      base,
      baseSha,
      opened: true,
      setup,
      ...(authoringProjection ?? {}),
      primaryMutations,
      sweep,
      pending: pending.pending,
      diagnostics: [
        ...dirtyPrimaryDiags,
        ...pending.diags,
        ...rerereDiags,
        ...setupDiag,
        ...sweepDiags,
      ],
    };
  }
  return refuse(
    "FLOW-OPEN-04",
    `branch name still collides after ${OPEN_MAX_ATTEMPTS} attempts`,
    "a parallel flow.open is racing — retry, or inspect refs/heads/auto/*",
  );
}


function businessFlowRefusal(ruleId: string, message: string, fixHint: string): FlowOpenData {
  return {
    repoKind: "governed",
    branch: null,
    worktree: null,
    base: "develop",
    baseSha: null,
    opened: false,
    setup: null,
    primaryMutations: [],
    sweep: null,
    pending: null,
    diagnostics: [{ ruleId, severity: "error", message, fixHint }],
  };
}

export async function runFlowOpen(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<FlowOpenData>> {
  const { workspaceRoot, logger, outputFormat } = context;
  const io = resolveIo(context.io);
  await requireGit(io);

  let targetWorkspaceRoot = workspaceRoot;
  const discovery = businessDiscoverySync(workspaceRoot);
  if (discovery.uncertain) {
    const data = businessFlowRefusal(
      "BIZ-TARGET-07",
      "business discovery is uncertain here — malformed declaration evidence means the workspace may lie inside business territory, so flow.open refuses rather than treating it as standalone",
      "repair the malformed business declaration surface so discovery can prove the topology, then re-run flow.open",
    );
    return {
      data,
      exitCode: 1,
      summary: `[flow.open] refused: BIZ-TARGET-07 ${data.diagnostics[0]!.message}`,
      nextSteps: [{ action: data.diagnostics[0]!.fixHint!, kind: "required" }],
    };
  }
  const businessRoot = discovery.root;
  if (businessRoot !== null) {
    const productFlag = input.flags["product"];
    if (typeof productFlag !== "string" || productFlag === "") {
      const data = businessFlowRefusal(
        "BIZ-DIRECT-01",
        "business control plane is direct-mode only; flow.open requires a managed product target",
        "run flow.open from the business root with --product <id>",
      );
      return {
        data,
        exitCode: 1,
        summary: `[flow.open] refused: BIZ-DIRECT-01 ${data.diagnostics[0]!.message}`,
        nextSteps: [{ action: data.diagnostics[0]!.fixHint!, kind: "required" }],
      };
    }
    const target = await resolveProductTarget(workspaceRoot, productFlag, { forgeRoot: context.forgeRoot });
    if (target.diagnostics.length > 0 || target.productRoot === null) {
      const first = target.diagnostics[0]!;
      const data = businessFlowRefusal(first.ruleId, first.message, first.fixHint ?? "choose an active managed product");
      return {
        data,
        exitCode: 1,
        summary: `[flow.open] refused: ${first.ruleId} ${first.message}`,
        nextSteps: [{ action: first.fixHint ?? "choose an active managed product", kind: "required" }],
      };
    }
    targetWorkspaceRoot = target.productRoot;
  }

  const repoRoot = await topLevel(targetWorkspaceRoot, io);
  if (repoRoot === null) {
    if (businessRoot !== null) {
      const data = businessFlowRefusal(
        "BIZ-TARGET-05",
        "managed product target is not inside a git repository",
        "restore or clone the product repository before opening a session",
      );
      return {
        data,
        exitCode: 1,
        summary: `[flow.open] refused: BIZ-TARGET-05 ${data.diagnostics[0]!.message}`,
        nextSteps: [{ action: data.diagnostics[0]!.fixHint!, kind: "required" }],
      };
    }
    throw new Error("flow.open must run inside a git repository");
  }

  const flag = (name: string): string | null => {
    const v = input.flags[name];
    return typeof v === "string" ? v : null;
  };
  const data = await openFlowBranch(repoRoot, io, {
    kind: flag("kind") ?? "",
    slug: flag("slug") ?? "",
    brief: flag("brief"),
    owner: flag("owner"),
    adopt: flag("adopt"),
    dryRun: context.dryRun || input.flags["dry-run"] === true,
  });

  const refused = data.diagnostics.find((d) => d.severity === "error");
  const preview = context.dryRun || input.flags["dry-run"] === true;
  if (outputFormat === "pretty") {
    if (refused) {
      logger.error(`flow.open refused: ${refused.message}`);
    } else {
      logger.section(preview ? "flow.open preview" : "flow.open");
      logger.info(`  branch:   ${data.branch}`);
      logger.info(`  worktree: ${data.worktree}`);
      logger.info(`  base:     ${data.base} @ ${data.baseSha?.slice(0, 9)}`);
      logger.info(`  setup:    ${data.setup?.status ?? "skipped"}`);
      for (const d of data.diagnostics) {
        if (d.severity === "error") logger.error(`  ${d.ruleId}: ${d.message}`);
        else logger.warn(`  ${d.ruleId}: ${d.message}`);
      }
      if (data.pending !== null && (data.pending.total > 0 || data.pending.missing > 0)) {
        logger.info(
          `  pending: ${data.pending.total} registered branch(es) — ` +
            `${data.pending.stale} stale (>72h), ${data.pending.missing} missing branch and worktree; inspect with flow.status`,
        );
      }
    }
  }

  return {
    data,
    exitCode: refused ? 1 : 0,
    summary: refused
      ? `[flow.open] refused: ${refused.ruleId} ${refused.message}`
      : preview
        ? `[flow.open] preview: would open ${data.branch} in ${data.worktree} from ${data.base} @ ${data.baseSha}`
        : `[flow.open] opened ${data.branch} in ${data.worktree} (setup ${data.setup?.status ?? "skipped"})`,
    nextSteps: refused
      ? []
      : [
          {
            action: preview
              ? "rerun flow.open without --dry-run to create the session"
              : `continue your work inside ${data.worktree} — run flow.integrate from there when done`,
            kind: "required",
          },
        ],
  };
}
