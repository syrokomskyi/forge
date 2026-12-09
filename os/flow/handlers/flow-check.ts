/*
<MODULE_CONTRACT>
<purpose>flow.check — the read-only fixed-branch-model validator (RFC-1486).
Reports FLOW-01..05 over the repository containing the workspace root:
branch-name conformance, develop existence, guard installation (byte-exact),
the owed back-merge, and marker schema validity. collectFlowCheck is reused
by flow.install step 9.</purpose>
<non-goals>
  <item>No mutation — FLOW-01 names stray branches, nothing is deleted.</item>
  <item>No activation — wired into pipelines by the wave-4 switch-over RFC.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>An invalid forge.generated.yaml fails closed — governed + FLOW-05; a malformed marker never unprotects.</item>
  <item>Ungoverned repositories (no forge.yaml, no marker) report repoKind with no diagnostics — the model only applies where forge.yaml opts in.</item>
  <item>A stray auto branch reports FLOW-07 immediately — no registry entry or worktree means the staleness grace never applied.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-1491: step 2 — pre-push guard mode, install steps pre-push + markers, FLOW-10</item>
  <item>RFC-1498: step 1 — FLOW-07 for stray auto branches

collectFlowStatus exposes unregisteredBranchesWithoutWorktree — local auto/* branch names with no registry entry and no worktree checkout anywhere (primary or linked), the shape a failed branch -D leaves behind. flow.check emits one FLOW-07 warning per stray regardless of age: the 72 h rule in FLOW-06 only covered staleness, so a fresh leftover went unreported. The fix hint names flow.status for inspection and flow.discard for teardown, and flags that a branch with unique commits needs a human decision. Tests AC-1 (fresh stray branch reports FLOW-07, not FLOW-06) and AC-2 (a registered session with a live worktree reports none).</item>
  <item>RFC-1498: step 2 — network-only marker source

markerSource accepts only network-shaped origins — http/https/ssh/git schemes or the scp user-at-host form — and returns { source, rejectedOrigin }. A local path or file:// URL falls back to the repository directory basename with rejectedOrigin naming the kind (local-path or file-url), so no machine-local path is ever written into an extract repository marker; embedded credentials are still stripped from network URLs. flow.install resolves the source at plan time, stores it on the plan for the execute phase, and the markers step warns origin rejected (kind) — using the directory name, never printing the path. Tests AC-3 (local path and file:// rejected, basename used, path absent from the step detail) and AC-4 (scp URL kept verbatim, https credentials stripped). Also carries the KEY_DECISIONS compass notes for step 1's stray-branch rule.</item>
  <item>RFC-1536: owning-checkout routing, FLOW-OPEN-01 dirty-primary warning, shared governance-id allocation (RFC+ADR)</item>
  <item>ADR-0129: F-0186/F-0187 — FLOW-INT-03 names paths + three-way remedy, FLOW-OPEN-01 same hint, forge CLI kernel-command hint</item>
  <history>RFC-1486, RFC-1487, RFC-1488, RFC-1490</history>
</CHANGE_SUMMARY>
*/

import type {
  CheckResult,
  Diagnostic,
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
  WorkspaceIO,
} from "../../../src/types.ts";
import { join } from "node:path";
import { parse as yamlParse } from "yaml";
import { resolveIo } from "../../../src/utils/io.ts";
import { classifyBranch } from "../branch-name.ts";
import { FOREIGN_PRIMARY_DIRT_HINT } from "../dirty-classify.ts";
import {
  gitEvidence,
  branchExists,
  configGet,
  isBare,
  listLocalBranches,
  requireGit,
  revListCount,
  statusTracked,
  worktreeList} from "../git.ts";
import { primaryWorktree } from "../worktree-path.ts";
import {
  guardFileMatches,
  GUARD_FILE,
  hasManagedBlock,
  PRECOMMIT_FILE,
  PREMERGE_FILE,
  PREPUSH_FILE,
} from "../guard-files.ts";
import { MARKER_FILE, markerContentIsValid } from "../markers.ts";
import { detectRepoKind, generatedMarkerSchema, readRepoRootFile } from "../repo-kind.ts";
import { collectFlowStatus } from "./flow-status.ts";
import { discoverReleaseLines, readLineVersionFile, type ReleaseLine } from "../release-lines.ts";
import { listLineTags } from "../release-tags.ts";
import { compareVersions, parseVersion } from "../semver.ts";
import { STALE_AFTER_HOURS } from "../registry.ts";
import { loadManagedProductManifest } from "../../../src/business/manifest.ts";
import { businessDiscoverySync } from "../../../src/business/runtime.ts";
import { resolveFlowCommandTarget } from "../business-targeting.ts";

export interface FlowCheckBranches {
  protected: string[];
  flow: string[];
  nonconforming: string[];
}

export interface FlowCheckData {
  repoKind: "governed" | "exempt" | "ungoverned";
  exempt: boolean;
  marker?: { schema: string; generator: string; source: string };
  branches: FlowCheckBranches;
  guardInstalled: boolean;
  /** repository = product-local fixed-branch hooks; business-central = hook authority intentionally moved to the enclosing control plane. */
  guardMode?: "repository" | "business-central";
  /** Commits in main not in develop; null when either side is absent. */
  mainAheadOfDevelop: number | null;
  /** Discovered release-line ids (RFC-1488); absent on exempt/ungoverned verdicts. */
  releaseLines?: string[];
}

export interface FlowCheckOutcome {
  data: FlowCheckData;
  diagnostics: Diagnostic[];
}

const EMPTY_BRANCHES: FlowCheckBranches = { protected: [], flow: [], nonconforming: [] };

/** Managed products deliberately have no product-local hook authority; their flow hooks execute from the enclosing business root. */
export async function usesBusinessCentralGuard(repoRoot: string): Promise<boolean> {
  // Fail-closed guard selection: unproven topology never selects repo-local
  // hook authority. A malformed local declaration or uncertain discovery
  // selects the central outcome even when no valid root can execute it —
  // hook execution then fails or skips rather than trusting product-local.
  // Discovery gates first: `loadManagedProductManifest` reads only the
  // workspace's own forge.yaml, so a nested path inside uncertain territory
  // — which carries no manifest of its own — would escape into repo-local
  // hook authority before uncertainty is ever consulted. That is the exact
  // inversion fail-closed selection exists to prevent.
  const discovery = businessDiscoverySync(repoRoot);
  if (discovery.uncertain) return true;
  try {
    if ((await loadManagedProductManifest(repoRoot)) === null) return discovery.root !== null;
  } catch {
    return true;
  }
  return true;
}

/**
 * Evaluate FLOW-01..05 over `repoRoot` (a git top level). Purely read-only;
 * flow.install embeds the outcome as its step-9 report.
 */
export async function collectFlowCheck(
  repoRoot: string,
  io: WorkspaceIO,
  opts?: { now?: Date },
): Promise<FlowCheckOutcome> {
  const diagnostics: Diagnostic[] = [];
  const detection = await detectRepoKind(repoRoot, io);
  const bare = await isBare(repoRoot, io);

  // RFC-0045 item 9 round-1: exemption evidence must be authority-anchored.
  // The invoking worktree's marker content is session-controlled — a session
  // can plant forge.generated.yaml in its branch and hide every guard check
  // behind a premature "exempt" verdict while the hook (correctly anchored
  // on develop) still enforces. The only marker that counts here is the one
  // committed on develop or main — content that enters solely through the
  // integration gate, in strict parity with the guard asset's own read.
  let authorityMarker: { schema: string; generator: string; source: string } | null = null;
  for (const ref of ["develop", "main"]) {
    const show = await gitEvidence(repoRoot, ["show", `${ref}:forge.generated.yaml`]);
    if (show.exitCode === 0) {
      try {
        const parsed = generatedMarkerSchema.safeParse(yamlParse(show.stdout));
        if (parsed.success) {
          authorityMarker = parsed.data;
          break;
        }
      } catch {
        // Unparseable marker bytes on the authority ref read as absent —
        // fail toward enforcement, never toward exemption.
      }
    }
  }

  if (!detection.ok) {
    diagnostics.push({
      ruleId: "FLOW-05",
      severity: "error",
      file: "forge.generated.yaml",
      message: detection.detail,
      fixHint: "fix forge.generated.yaml to satisfy the forge/generated@1 schema or remove it",
    });
  }

  if (authorityMarker !== null) {
    return {
      data: {
        repoKind: "exempt",
        exempt: true,
        marker: authorityMarker,
        branches: EMPTY_BRANCHES,
        guardInstalled: false,
        mainAheadOfDevelop: null,
      },
      diagnostics,
    };
  }

  if (detection.ok && detection.repoKind.kind === "ungoverned") {
    return {
      data: {
        repoKind: "ungoverned",
        exempt: false,
        branches: EMPTY_BRANCHES,
        guardInstalled: false,
        mainAheadOfDevelop: null,
      },
      diagnostics,
    };
  }

  // Governed (or fail-closed governed after an invalid marker).
  const branches: FlowCheckBranches = { protected: [], flow: [], nonconforming: [] };
  for (const name of await listLocalBranches(repoRoot, io)) {
    const cls = classifyBranch(name);
    if (cls.kind === "protected") branches.protected.push(name);
    else if (cls.kind === "flow") branches.flow.push(name);
    else branches.nonconforming.push(name);
  }
  branches.protected.sort();
  branches.flow.sort();
  branches.nonconforming.sort();

  for (const name of branches.nonconforming) {
    diagnostics.push({
      ruleId: "FLOW-01",
      severity: "error",
      message: `branch '${name}' is outside the fixed branch model`,
      fixHint: `integrate or delete it; fully merged: git branch -d ${name}`,
    });
  }

  // RFC-1536/RFC-1533 FLOW-OPEN-01: tracked mutations in the primary checkout
  // are not swept into session worktrees — warn, never refuse.
  try {
    const primary = await primaryWorktree(io, repoRoot);
    const primaryStatus = await statusTracked(primary, io);
    if (!primaryStatus.vanished && primaryStatus.entries.length > 0) {
      const paths = primaryStatus.entries.map((e) => e.slice(3));
      const shown = paths.slice(0, 10);
      diagnostics.push({
        ruleId: "FLOW-OPEN-01",
        severity: "warning",
        message:
          `primary checkout carries ${paths.length} tracked mutation(s): ${shown.join(", ")}` +
          (paths.length > shown.length ? ` (+${paths.length - shown.length} more)` : "") +
          " — they are NOT swept into the worktree; commit or move them first",
        fixHint: FOREIGN_PRIMARY_DIRT_HINT,
      });
    }
  } catch {
    // A repo whose worktree list cannot be read keeps every other check.
  }

  const developExists = await branchExists(repoRoot, io, "develop");
  const mainExists = await branchExists(repoRoot, io, "main");
  if (!developExists) {
    diagnostics.push({
      ruleId: "FLOW-02",
      severity: "error",
      message: "branch 'develop' does not exist",
      fixHint: "run pnpm exec forge flow.install to adopt the fixed branch model",
    });
  }

  const centralGuard = await usesBusinessCentralGuard(repoRoot);
  const guardReasons: string[] = [];
  if (!centralGuard) {
    // RFC-0045 item 9 surface 3: the expected pin is the ABSOLUTE primary
    // hooks dir — worktreeList orders the primary first, matching install.
    // A relative 'hooks' resolves per-worktree at execution time and lets
    // every linked worktree substitute its own branch-controlled hook bytes.
    const wtList = await worktreeList(repoRoot, io);
    const primary = wtList[0]?.path ?? repoRoot;
    const expectedHooksPath = join(primary, "hooks");
    const hooksPath = await configGet(repoRoot, io, "core.hooksPath");
    if (hooksPath !== expectedHooksPath) {
      guardReasons.push(
        hooksPath === null
          ? `core.hooksPath is not set to the absolute primary hooks dir`
          : `core.hooksPath is '${hooksPath}', expected '${expectedHooksPath}'`,
      );
    }
    // The bytes that matter are the ones git executes — the primary's
    // working-tree hooks/, never the invoking worktree's branch-controlled
    // copy (round-0 F1): checking any other copy validates nothing.
    const preCommit = await readRepoRootFile(primary, PRECOMMIT_FILE, io, bare);
    if (preCommit === null || !hasManagedBlock(preCommit)) {
      guardReasons.push(
        preCommit === null
          ? "hooks/pre-commit is missing"
          : "hooks/pre-commit does not carry the managed flow-guard block",
      );
    }
    const preMerge = await readRepoRootFile(primary, PREMERGE_FILE, io, bare);
    if (preMerge === null || !hasManagedBlock(preMerge, "pre-merge-commit")) {
      guardReasons.push(
        preMerge === null
          ? "hooks/pre-merge-commit is missing"
          : "hooks/pre-merge-commit does not carry the managed flow-guard block",
      );
    }
    const prePush = await readRepoRootFile(primary, PREPUSH_FILE, io, bare);
    if (prePush === null || !hasManagedBlock(prePush, "pre-push")) {
      guardReasons.push(
        prePush === null
          ? "hooks/pre-push is missing"
          : "hooks/pre-push does not carry the managed flow-guard block",
      );
    }
    if (!(await guardFileMatches(() => readRepoRootFile(primary, GUARD_FILE, io, bare)))) {
      guardReasons.push("hooks/flow-guard.sh is missing or differs from the shipped asset");
    }
  }
  diagnostics.push(
    ...guardReasons.map((reason) => ({
      ruleId: "FLOW-03",
      severity: "error" as const,
      message: `guard not installed: ${reason}`,
      fixHint: "run pnpm exec forge flow.install to (re)install the guard",
    })),
  );

  let mainAheadOfDevelop: number | null = null;
  if (mainExists && developExists) {
    mainAheadOfDevelop = await revListCount(repoRoot, io, "develop..main");
    if (mainAheadOfDevelop > 0) {
      diagnostics.push({
        ruleId: "FLOW-04",
        severity: "warning",
        message: `main has ${mainAheadOfDevelop} commit(s) that are not in develop (a back-merge is owed)`,
        fixHint: "back-merge main into develop via the release flow",
      });
    }
  }

  // FLOW-06/07 (RFC-1487) — session-branch hygiene over the shared status
  // view: stale auto branches warn, and registry/git/worktree disagreements
  // warn (a schema-invalid registry escalates to error). Skipped on bare
  // repositories — a bare repo has no worktrees to inspect.
  const status = bare ? null : await collectFlowStatus(repoRoot, io, { now: opts?.now });
  for (const b of status?.data.branches ?? []) {
    if (b.stale) {
      diagnostics.push({
        ruleId: "FLOW-06",
        severity: "warning",
        message:
          `auto branch '${b.name}' is stale (no activity for ${STALE_AFTER_HOURS} h` +
          `${b.registered ? ", registered" : ", unregistered"})`,
        fixHint: `integrate it with flow.integrate or drop it with flow.discard --reason "<why>"`,
      });
    }
  }
  if (status?.registryError) {
    diagnostics.push({
      ruleId: "FLOW-07",
      severity: "error",
      file: status.registryError.file,
      message: status.registryError.message,
      fixHint: `repair or remove ${status.registryError.file} — every flow command reads it`,
    });
  }
  for (const e of status?.missingBranchEntries ?? []) {
    diagnostics.push({
      ruleId: "FLOW-07",
      severity: "warning",
      message: `registry entry '${e.name}' names a branch ref that does not exist`,
      fixHint:
        "re-run flow.integrate/flow.discard to finish the cleanup, or repair the registry entry",
    });
  }
  for (const e of status?.missingWorktreeEntries ?? []) {
    diagnostics.push({
      ruleId: "FLOW-07",
      severity: "warning",
      message: `registry entry '${e.name}' names worktree ${e.worktree}, which does not exist`,
      fixHint:
        "re-run flow.integrate/flow.discard to finish the cleanup, or repair the registry entry",
    });
  }
  for (const path of status?.unregisteredWorktrees ?? []) {
    diagnostics.push({
      ruleId: "FLOW-07",
      severity: "warning",
      message: `worktree ${path} carries an auto branch with no registry entry`,
      fixHint: "open sessions through flow.open — a manual worktree bypasses the lifecycle",
    });
  }
  // RFC-1498: a stray auto branch — no registry entry, no worktree — is
  // reported the moment it exists; the 72 h staleness rule never delayed it.
  for (const name of status?.unregisteredBranchesWithoutWorktree ?? []) {
    diagnostics.push({
      ruleId: "FLOW-07",
      severity: "warning",
      message: `branch '${name}' has no registry entry and no worktree`,
      fixHint:
        "inspect with flow.status; integrate it through a registered session or drop it " +
        'with flow.discard --reason "<why>" — a branch with unique commits needs a human decision',
    });
  }

  // FLOW-08/09 (RFC-1488) — release-line hygiene. A version file diverging
  // from its line's last tag is an error (the file is only written at a
  // release cut); an extract.config.yaml declaring versionBump is a warning
  // because repo-extract would rewrite the version during export.
  const { lines, diagnostics: discoveryDiagnostics } = await discoverReleaseLines(repoRoot, io);
  diagnostics.push(...discoveryDiagnostics);
  for (const line of lines) {
    await collectLineDiagnostics(repoRoot, line, io, bare, diagnostics);
  }

  return {
    data: {
      repoKind: "governed",
      exempt: false,
      branches,
      guardInstalled: guardReasons.length === 0,
      guardMode: centralGuard ? "business-central" : "repository",
      mainAheadOfDevelop,
      releaseLines: lines.map((l) => l.id),
    },
    diagnostics,
  };
}

/**
 * FLOW-08 (error): the line's version file carries a `version` that differs
 * from its last reachable annotated tag — including the never-baselined case
 * (no tag at all). A version file without `version` does not fire. FLOW-09
 * (warning): the line's extract.config.yaml declares `versionBump`.
 */
async function collectLineDiagnostics(
  repoRoot: string,
  line: ReleaseLine,
  io: WorkspaceIO,
  bare: boolean,
  diagnostics: Diagnostic[],
): Promise<void> {
  const versionText = await readLineVersionFile(repoRoot, line, io);
  const { lastTag } = await listLineTags(repoRoot, line, io);
  if (versionText !== null) {
    const fileVersion = parseVersion(versionText);
    const tagVersion = lastTag?.version ?? null;
    const differs =
      tagVersion === null
        ? true // version present but the line was never baselined
        : fileVersion === null || compareVersions(fileVersion, tagVersion) !== 0;
    if (differs) {
      const fileHigher =
        fileVersion !== null &&
        (tagVersion === null || compareVersions(fileVersion, tagVersion) > 0);
      diagnostics.push({
        ruleId: "FLOW-08",
        severity: "error",
        file: line.versionFile ?? undefined,
        message:
          `release line '${line.id}': version file says ${versionText} but its last tag is ` +
          `${lastTag?.name ?? "(none — never baselined)"}`,
        fixHint: fileHigher
          ? "run pnpm exec forge flow.install to create the baseline tag"
          : "a version file is only written at a release cut — restore it or cut a release",
      });
    }
  }
  if (line.id !== "repo") {
    // FLOW-10 (error, RFC-1491): the line dir must carry a valid marker so
    // repo-extract exports it into the extract repository.
    const markerPath = `${line.paths[0]}/${MARKER_FILE}`;
    const markerRaw = await readRepoRootFile(repoRoot, markerPath, io, bare);
    if (!markerContentIsValid(markerRaw)) {
      diagnostics.push({
        ruleId: "FLOW-10",
        severity: "error",
        file: markerPath,
        message: `package line '${line.id}' has no valid forge.generated.yaml in ${line.paths[0]}`,
        fixHint:
          "run pnpm exec forge flow.install — the markers step writes it into the adoption commit",
      });
    }
    const extractPath = `${line.paths[0]}/extract.config.yaml`;
    const raw = await readRepoRootFile(repoRoot, extractPath, io, bare);
    // Top-level key only — an indented `versionBump:` under a nested section
    // is not the repo-extract declaration this rule guards.
    if (raw !== null && /^versionBump\s*:/m.test(raw)) {
      diagnostics.push({
        ruleId: "FLOW-09",
        severity: "warning",
        file: extractPath,
        message: `release line '${line.id}' declares versionBump in ${extractPath} — repo-extract would rewrite the version during export`,
        fixHint:
          "remove versionBump from extract.config.yaml — versions are cut by the release flow",
      });
    }
  }
}

export interface FlowCheckResult extends CheckResult {
  repoKind: FlowCheckData["repoKind"];
  exempt: boolean;
  branches: FlowCheckBranches;
  guardInstalled: boolean;
  guardMode?: "repository" | "business-central";
  mainAheadOfDevelop: number | null;
  releaseLines?: string[];
}

export async function runFlowCheck(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<FlowCheckResult>> {
  const { logger, outputFormat } = context;
  const io = resolveIo(context.io);
  await requireGit(io);

  const target = await resolveFlowCommandTarget(input, context, io, "flow.check");
  if (target.diagnostics.length > 0 || target.repoRoot === null) {
    const refusalDiagnostics = target.diagnostics;
    return {
      data: {
        command: "flow.check",
        status: "fail",
        repoKind: "ungoverned",
        exempt: false,
        branches: EMPTY_BRANCHES,
        guardInstalled: false,
        mainAheadOfDevelop: null,
        diagnostics: refusalDiagnostics,
        summary: { error: refusalDiagnostics.length, warning: 0, info: 0 },
      },
      exitCode: 1,
      summary: `[flow.check] refused: ${refusalDiagnostics[0]?.ruleId ?? "FLOW-TARGET"} ${refusalDiagnostics[0]?.message ?? "target refusal"}`,
    };
  }
  const repoRoot = target.repoRoot;

  const { data, diagnostics } = await collectFlowCheck(repoRoot, io);
  const errors = diagnostics.filter((d) => d.severity === "error");
  const warnings = diagnostics.filter((d) => d.severity === "warning");
  const status = errors.length > 0 ? "fail" : warnings.length > 0 ? "warn" : "pass";

  if (outputFormat === "pretty") {
    logger.section("Flow check");
    logger.info(`  repoKind: ${data.repoKind}`);
    if (data.repoKind === "governed") {
      logger.info(
        `  branches: ${data.branches.protected.length} protected, ${data.branches.flow.length} flow, ${data.branches.nonconforming.length} non-conforming`,
      );
      logger.info(`  guardInstalled: ${data.guardInstalled}${data.guardMode === "business-central" ? " (business-central)" : ""}`);
    }
    for (const d of diagnostics) {
      if (d.severity === "error") logger.error(`  ${d.ruleId}: ${d.message}`);
      else logger.warn(`  ${d.ruleId}: ${d.message}`);
    }
  }

  return {
    data: {
      command: "flow.check",
      status,
      repoKind: data.repoKind,
      exempt: data.exempt,
      branches: data.branches,
      guardInstalled: data.guardInstalled,
      guardMode: data.guardMode,
      mainAheadOfDevelop: data.mainAheadOfDevelop,
      releaseLines: data.releaseLines,
      diagnostics,
      summary: { error: errors.length, warning: warnings.length, info: 0 },
    },
    exitCode: errors.length > 0 ? 1 : 0,
    summary: `[flow.check] ${data.repoKind} — ${errors.length} error(s), ${warnings.length} warning(s)`,
  };
}
