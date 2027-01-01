/*
<MODULE_CONTRACT>
<purpose>flow.peers — the read-only mutation-occupancy census (RFC-0110). Reports
primary checkout state, the integrate.lock holder, live op-claims, registered
and unregistered flow branches, linked and registry-recorded worktrees, and
per-worktree mission manifests as a versioned forge/peers@2 report with explicit
degradation diagnostics.</purpose>
<non-goals>
  <item>No mutation authority — peers observes; it never breaks locks, releases claims, closes missions, rewrites the registry, or cleans worktrees.</item>
  <item>No consumer admission policy — the report exposes operational facts and degradations, never quality verdicts.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0110: expose the mutation-occupancy census through forge/peers@2</item>
  <item>RFC-1543: flow.peers — forge/peers@1 report over lock holder, live claims, open missions, in-flight branches</item>
  <item>RFC-1543: attribute shared-checkout dirt to live ops and expose peers (RFC-1543)</item>
</CHANGE_SUMMARY>
*/

import { basename, dirname, join } from "node:path";

import { parse as yamlParse } from "yaml";

import type {
  Diagnostic,
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
  WorkspaceIO,
} from "../../../src/types.ts";
import { resolveIo } from "../../../src/utils/io.ts";
import { canonicalRepoDir } from "../../../src/utils/repo-path.ts";
import {
  commonGitDir,
  INTEGRATE_LOCK_RELATIVE_PATH,
  readRegistry,
  registryPath,
  type FlowRegistryEntry,
} from "../registry.ts";
import {
  currentBranch,
  type FlowWorktree,
  listLocalBranches,
  requireGit,
  statusDirty,
  worktreeList,
} from "../git.ts";
import { resolveFlowCommandTarget } from "../business-targeting.ts";
import { describeHeldLock } from "../locks.ts";
import { INTEGRATE_LOCK_STALE_MS } from "./flow-integrate.ts";
import { lockHolderShapeValid, lockReleasePath } from "../../core/lock-holder.ts";
import { isClaimLive, OP_CLAIM_SCHEMA, type OpClaim } from "../ops-registry.ts";
import { parseFlowBranch } from "../branch-name.ts";
import { classifyLifecycle, lifecyclePath, readLifecycle } from "../session-lifecycle.ts";

export const PEERS_SCHEMA = "forge/peers@2";

export interface PeersDirtyFact {
  state: "clean" | "dirty" | "unknown";
  entries: number | null;
}

export interface PeersDegradation {
  code: string;
  surface:
    | "target"
    | "git"
    | "registry"
    | "lifecycle"
    | "worktree"
    | "mission"
    | "primary"
    | "lock"
    | "op-claims";
  message: string;
  path?: string;
  branch?: string;
}

export interface PeersIntegrateLock {
  pid: number;
  host?: string;
  at?: string;
  bootId?: string;
  disposition: "live" | "dead-holder" | "stale";
}

export interface PeersLiveOpClaim {
  opId: string;
  command: string;
  workspaceRoot: string;
  pid: number;
  startedAt: string;
  paths: string[];
}

export interface PeersFlowSession {
  branch: string;
  registered: boolean;
  kind: "session" | "task" | "fix" | null;
  branchExists: boolean;
  worktree: string | null;
  worktreeExists: boolean;
  lifecycleState: string | null;
  lifecycleTerminal: boolean | null;
  lifecycleMigrated: boolean | null;
  held: boolean;
  vanished: boolean;
  missing: boolean;
  unregistered: boolean;
}

export interface PeersMission {
  directoryId: string;
  manifestId: string | null;
  manifestPath: string;
  readable: boolean;
  state: string | null;
}

export interface PeersWorktree {
  path: string;
  branch: string | null;
  primary: boolean;
  gitRegistered: boolean;
  exists: boolean;
  flowBranch: string | null;
  registryEntryBranch: string | null;
  dirty: PeersDirtyFact;
  missionScan: "ok" | "failed" | "not-applicable";
  missions: PeersMission[];
}

export interface PeersReport {
  schema: typeof PEERS_SCHEMA;
  generatedAt: string;
  target: {
    repoRoot: string;
    primaryRoot: string;
    commonGitDir: string;
  };
  primary: {
    path: string;
    branch: string | null;
    dirty: PeersDirtyFact;
  };
  integrateLock: PeersIntegrateLock | null;
  liveOpClaims: PeersLiveOpClaim[];
  flowSessions: PeersFlowSession[];
  worktrees: PeersWorktree[];
  degradations: PeersDegradation[];
  diagnostics?: Diagnostic[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function degradation(
  code: string,
  surface: PeersDegradation["surface"],
  message: string,
  context: { path?: string; branch?: string } = {},
): PeersDegradation {
  return {
    code,
    surface,
    message,
    ...(context.path !== undefined ? { path: context.path } : {}),
    ...(context.branch !== undefined ? { branch: context.branch } : {}),
  };
}

async function existsFact(io: WorkspaceIO, path: string): Promise<boolean | null> {
  try {
    await io.stat(path);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? false : null;
  }
}

async function scanDirty(
  io: WorkspaceIO,
  path: string,
  surface: "primary" | "worktree",
  degradations: PeersDegradation[],
  context: { branch?: string } = {},
): Promise<PeersDirtyFact> {
  const exists = await existsFact(io, path);
  if (exists !== true) {
    if (exists === null) {
      degradations.push(
        degradation(
          "PEERS-DIRTY-EXISTS-UNKNOWN",
          surface,
          `cannot prove whether checkout exists before scanning dirt: ${path}`,
          { path, ...context },
        ),
      );
    }
    return { state: "unknown", entries: null };
  }
  try {
    const dirty = await statusDirty(path, io);
    if (dirty.vanished) {
      degradations.push(
        degradation("PEERS-DIRTY-VANISHED", surface, `checkout vanished before the dirty scan completed: ${path}`, {
          path,
          ...context,
        }),
      );
      return { state: "unknown", entries: null };
    }
    return dirty.entries.length === 0
      ? { state: "clean", entries: 0 }
      : { state: "dirty", entries: dirty.entries.length };
  } catch (error) {
    degradations.push(
      degradation("PEERS-DIRTY-SCAN-FAILED", surface, `dirty scan failed for ${path}: ${errorMessage(error)}`, {
        path,
        ...context,
      }),
    );
    return { state: "unknown", entries: null };
  }
}

async function scanIntegrateLock(
  io: WorkspaceIO,
  common: string,
): Promise<{ lock: PeersIntegrateLock | null; degradations: PeersDegradation[] }> {
  const degradations: PeersDegradation[] = [];
  const file = join(common, INTEGRATE_LOCK_RELATIVE_PATH);
  const exists = await existsFact(io, file);
  if (exists === false) return { lock: null, degradations };
  if (exists === null) {
    degradations.push(
      degradation("PEERS-LOCK-EXISTS-UNKNOWN", "lock", `cannot prove whether integrate lock exists: ${file}`, {
        path: file,
      }),
    );
    return { lock: null, degradations };
  }

  let rawText: string;
  try {
    rawText = await io.readFile(file);
  } catch (error) {
    degradations.push(
      degradation("PEERS-LOCK-READ-FAILED", "lock", `integrate lock read failed: ${errorMessage(error)}`, {
        path: file,
      }),
    );
    return { lock: null, degradations };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch (error) {
    degradations.push(
      degradation("PEERS-LOCK-MALFORMED", "lock", `integrate lock is malformed JSON: ${errorMessage(error)}`, {
        path: file,
      }),
    );
    return { lock: null, degradations };
  }
  if (typeof raw !== "object" || raw === null || !lockHolderShapeValid(raw as Record<string, unknown>)) {
    degradations.push(
      degradation("PEERS-LOCK-MALFORMED", "lock", "integrate lock payload fails the holder shape", { path: file }),
    );
    return { lock: null, degradations };
  }

  const record = raw as Record<string, unknown>;
  const pid = record["pid"] as number;
  const host = typeof record["host"] === "string" ? record["host"] : undefined;
  const at =
    typeof record["at"] === "string"
      ? record["at"]
      : typeof record["acquiredAt"] === "string"
        ? record["acquiredAt"]
        : undefined;
  const bootId = typeof record["bootId"] === "string" ? record["bootId"] : undefined;
  const token = typeof record["token"] === "string" ? record["token"] : undefined;
  if (token !== undefined) {
    const releasePath = lockReleasePath(file, token);
    const released = await existsFact(io, releasePath);
    if (released === true) return { lock: null, degradations };
    if (released === null) {
      degradations.push(
        degradation("PEERS-LOCK-RELEASE-UNKNOWN", "lock", "cannot prove whether the integrate-lock release marker exists", {
          path: releasePath,
        }),
      );
    }
  }
  const described = describeHeldLock(
    { pid, ...(host !== undefined ? { host } : {}), at: at ?? "", ...(bootId !== undefined ? { bootId } : {}) },
    INTEGRATE_LOCK_STALE_MS,
  );
  if (described.disposition !== "live") {
    degradations.push(
      degradation(
        "PEERS-LOCK-NON-LIVE-RESIDUE",
        "lock",
        `integrate lock residue is ${described.disposition}, not a live holder`,
        { path: file },
      ),
    );
  }
  return {
    lock: {
      pid,
      ...(host !== undefined ? { host } : {}),
      ...(at !== undefined ? { at } : {}),
      ...(bootId !== undefined ? { bootId } : {}),
      disposition: described.disposition,
    },
    degradations,
  };
}

function parseOpClaim(raw: unknown): OpClaim | null {
  if (typeof raw !== "object" || raw === null) return null;
  const c = raw as Partial<OpClaim>;
  if (
    c.schema !== OP_CLAIM_SCHEMA ||
    typeof c.opId !== "string" ||
    typeof c.command !== "string" ||
    typeof c.pid !== "number" ||
    !Number.isSafeInteger(c.pid) ||
    c.pid <= 0 ||
    typeof c.host !== "string" ||
    typeof c.startedAt !== "string" ||
    typeof c.heartbeatAt !== "string" ||
    typeof c.workspaceRoot !== "string" ||
    !Array.isArray(c.paths) ||
    !c.paths.every((path) => typeof path === "string")
  ) {
    return null;
  }
  return c as OpClaim;
}

async function scanLiveOpClaims(
  io: WorkspaceIO,
  common: string,
): Promise<{ claims: PeersLiveOpClaim[]; degradations: PeersDegradation[] }> {
  const degradations: PeersDegradation[] = [];
  const dir = join(common, "forge", "ops");
  const exists = await existsFact(io, dir);
  if (exists === false) return { claims: [], degradations };
  if (exists === null) {
    degradations.push(
      degradation("PEERS-OP-CLAIMS-EXISTS-UNKNOWN", "op-claims", `cannot prove whether op-claim directory exists: ${dir}`, {
        path: dir,
      }),
    );
    return { claims: [], degradations };
  }

  let files: string[];
  try {
    files = (await io.glob("*.yaml", { cwd: dir })).filter((file) => !file.endsWith("/")).sort();
  } catch (error) {
    degradations.push(
      degradation("PEERS-OP-CLAIMS-SCAN-FAILED", "op-claims", `op-claim scan failed: ${errorMessage(error)}`, {
        path: dir,
      }),
    );
    return { claims: [], degradations };
  }

  const live: PeersLiveOpClaim[] = [];
  for (const file of files) {
    const path = join(dir, file);
    let parsed: unknown;
    try {
      parsed = yamlParse(await io.readFile(path));
    } catch (error) {
      degradations.push(
        degradation("PEERS-OP-CLAIM-MALFORMED", "op-claims", `op-claim is unreadable or malformed: ${errorMessage(error)}`, {
          path,
        }),
      );
      continue;
    }
    const claim = parseOpClaim(parsed);
    if (claim === null) {
      degradations.push(
        degradation("PEERS-OP-CLAIM-MALFORMED", "op-claims", "op-claim payload fails the forge/op-claim@1 shape", {
          path,
        }),
      );
      continue;
    }
    if (!isClaimLive(claim)) continue;
    live.push({
      opId: claim.opId,
      command: claim.command,
      workspaceRoot: claim.workspaceRoot,
      pid: claim.pid,
      startedAt: claim.startedAt,
      paths: [...claim.paths],
    });
  }
  live.sort((a, b) => a.opId.localeCompare(b.opId));
  return { claims: live, degradations };
}

export function parsePeersMissionManifest(
  raw: string,
  directoryId: string,
  manifestPath: string,
): { mission: PeersMission; problems: string[] } {
  let parsed: unknown;
  try {
    parsed = yamlParse(raw);
  } catch (error) {
    return {
      mission: { directoryId, manifestId: null, manifestPath, readable: false, state: null },
      problems: [`manifest is unreadable YAML: ${errorMessage(error)}`],
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      mission: { directoryId, manifestId: null, manifestPath, readable: false, state: null },
      problems: ["manifest YAML is not a mapping"],
    };
  }
  const record = parsed as Record<string, unknown>;
  const manifestId = typeof record["missionId"] === "string" ? record["missionId"] : null;
  const state = typeof record["state"] === "string" ? record["state"] : null;
  const problems: string[] = [];
  if (manifestId !== null && manifestId !== directoryId) {
    problems.push(`manifest id ${manifestId} differs from containing directory ${directoryId}`);
  }
  return {
    mission: { directoryId, manifestId, manifestPath, readable: true, state },
    problems,
  };
}

function unreadableMission(directoryId: string, manifestPath: string): PeersMission {
  return { directoryId, manifestId: null, manifestPath, readable: false, state: null };
}

async function scanMissions(
  io: WorkspaceIO,
  worktree: string,
): Promise<{ scan: PeersWorktree["missionScan"]; missions: PeersMission[]; degradations: PeersDegradation[] }> {
  const degradations: PeersDegradation[] = [];
  let manifests: string[];
  try {
    manifests = (await io.glob("missions/*/mission.yaml", { cwd: worktree })).sort();
  } catch (error) {
    degradations.push(
      degradation("PEERS-MISSION-SCAN-FAILED", "mission", `mission glob failed in ${worktree}: ${errorMessage(error)}`, {
        path: worktree,
      }),
    );
    return { scan: "failed", missions: [], degradations };
  }

  const missions: PeersMission[] = [];
  for (const rel of manifests) {
    const directoryId = basename(dirname(rel));
    const manifestPath = join(worktree, rel);
    let raw: string;
    try {
      raw = await io.readFile(manifestPath);
    } catch (error) {
      missions.push(unreadableMission(directoryId, manifestPath));
      degradations.push(
        degradation("PEERS-MISSION-UNREADABLE", "mission", `mission manifest read failed: ${errorMessage(error)}`, {
          path: manifestPath,
        }),
      );
      continue;
    }
    const parsed = parsePeersMissionManifest(raw, directoryId, manifestPath);
    missions.push(parsed.mission);
    for (const problem of parsed.problems) {
      degradations.push(
        degradation(
          parsed.mission.readable ? "PEERS-MISSION-INCONSISTENT" : "PEERS-MISSION-UNREADABLE",
          "mission",
          problem,
          { path: manifestPath },
        ),
      );
    }
  }
  return { scan: "ok", missions, degradations };
}

async function lifecycleFacts(
  io: WorkspaceIO,
  common: string,
  branch: string,
  registered: boolean | null,
): Promise<{
  lifecycleState: string | null;
  lifecycleTerminal: boolean | null;
  lifecycleMigrated: boolean | null;
  degradations: PeersDegradation[];
}> {
  const degradations: PeersDegradation[] = [];
  const file = lifecyclePath(common, branch);
  const exists = await existsFact(io, file);
  if (exists === null) {
    degradations.push(
      degradation("PEERS-LIFECYCLE-EXISTS-UNKNOWN", "lifecycle", `cannot prove whether lifecycle record exists for ${branch}`, {
        path: file,
        branch,
      }),
    );
    return { lifecycleState: null, lifecycleTerminal: null, lifecycleMigrated: null, degradations };
  }
  if (exists === false) {
    if (registered === true) {
      return { lifecycleState: "active", lifecycleTerminal: false, lifecycleMigrated: false, degradations };
    }
    if (registered === false) {
      degradations.push(
        degradation("PEERS-LIFECYCLE-ABSENT-UNREGISTERED", "lifecycle", `unregistered flow branch ${branch} has no lifecycle record`, {
          path: file,
          branch,
        }),
      );
    } else {
      degradations.push(
        degradation("PEERS-LIFECYCLE-LINEAGE-UNKNOWN", "lifecycle", `cannot classify absent lifecycle input for ${branch} because registration is unproven`, {
          path: file,
          branch,
        }),
      );
    }
    return { lifecycleState: null, lifecycleTerminal: null, lifecycleMigrated: null, degradations };
  }

  try {
    const record = await readLifecycle(io, common, branch);
    if (record === null) {
      degradations.push(
        degradation("PEERS-LIFECYCLE-VANISHED", "lifecycle", `lifecycle record vanished while census read ${branch}`, {
          path: file,
          branch,
        }),
      );
      return { lifecycleState: null, lifecycleTerminal: null, lifecycleMigrated: null, degradations };
    }
    if (record.branch !== branch) {
      degradations.push(
        degradation(
          "PEERS-LIFECYCLE-BRANCH-MISMATCH",
          "lifecycle",
          `lifecycle record at ${file} declares ${record.branch}, not ${branch}`,
          { path: file, branch },
        ),
      );
    }
    const classified = classifyLifecycle(record);
    return {
      lifecycleState: classified.state,
      lifecycleTerminal: classified.terminal,
      lifecycleMigrated: classified.migrated,
      degradations,
    };
  } catch (error) {
    degradations.push(
      degradation("PEERS-LIFECYCLE-UNREADABLE", "lifecycle", `lifecycle record is unavailable or invalid for ${branch}: ${errorMessage(error)}`, {
        path: file,
        branch,
      }),
    );
    return { lifecycleState: null, lifecycleTerminal: null, lifecycleMigrated: null, degradations };
  }
}

function targetRefusalReport(diagnostics: Diagnostic[]): PeersReport {
  const first = diagnostics[0];
  return {
    schema: PEERS_SCHEMA,
    generatedAt: new Date().toISOString(),
    target: { repoRoot: "", primaryRoot: "", commonGitDir: "" },
    primary: { path: "", branch: null, dirty: { state: "unknown", entries: null } },
    integrateLock: null,
    liveOpClaims: [],
    flowSessions: [],
    worktrees: [],
    degradations: [
      degradation(
        "PEERS-TARGET-REFUSED",
        "target",
        first === undefined ? "flow.peers target could not be resolved" : `${first.ruleId}: ${first.message}`,
      ),
    ],
    diagnostics,
  };
}

export async function runFlowPeers(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<PeersReport>> {
  const { logger, outputFormat } = context;
  const io = resolveIo(context.io);
  await requireGit(io);

  const target = await resolveFlowCommandTarget(input, context, io, "flow.peers");
  if (target.diagnostics.length > 0 || target.repoRoot === null) {
    const diagnostics = target.diagnostics;
    return {
      data: targetRefusalReport(diagnostics),
      exitCode: 1,
      summary: `[flow.peers] refused: ${diagnostics[0]?.ruleId ?? "FLOW-TARGET"} ${diagnostics[0]?.message ?? "target refusal"}`,
    };
  }
  const repoRoot = target.repoRoot;
  const degradations: PeersDegradation[] = [];

  let gitWorktrees: FlowWorktree[] | null = null;
  try {
    gitWorktrees = await worktreeList(repoRoot, io);
  } catch (error) {
    degradations.push(
      degradation("PEERS-GIT-WORKTREES-UNAVAILABLE", "git", `git worktree list failed: ${errorMessage(error)}`),
    );
  }
  const primaryRoot = gitWorktrees === null
    ? canonicalRepoDir(repoRoot)
    : (gitWorktrees.find((worktree) => !worktree.bare) ?? gitWorktrees[0])?.path ?? canonicalRepoDir(repoRoot);
  if (gitWorktrees !== null && gitWorktrees.length === 0) {
    degradations.push(degradation("PEERS-GIT-WORKTREES-EMPTY", "git", "git worktree list returned no worktree"));
  }

  let common = "";
  let commonAvailable = true;
  try {
    common = await commonGitDir(io, repoRoot);
  } catch (error) {
    commonAvailable = false;
    const message = `git common directory resolution failed: ${errorMessage(error)}`;
    degradations.push(degradation("PEERS-GIT-COMMON-UNAVAILABLE", "git", message));
    for (const surface of ["registry", "lifecycle", "lock", "op-claims"] as const) {
      degradations.push(
        degradation(
          "PEERS-COMMON-INPUT-UNAVAILABLE",
          surface,
          `input cannot be scanned because the common git directory is unproven`,
        ),
      );
    }
  }

  let localBranches: string[] | null = null;
  try {
    localBranches = await listLocalBranches(repoRoot, io);
  } catch (error) {
    degradations.push(
      degradation("PEERS-GIT-BRANCHES-UNAVAILABLE", "git", `local branch enumeration failed: ${errorMessage(error)}`),
    );
  }

  let registryEntries: FlowRegistryEntry[] = [];
  let registryProven = false;
  if (commonAvailable) {
    const registryFile = registryPath(common);
    const registryExists = await existsFact(io, registryFile);
    if (registryExists === null) {
      degradations.push(
        degradation("PEERS-REGISTRY-EXISTS-UNKNOWN", "registry", `cannot prove whether flow registry exists: ${registryFile}`, {
          path: registryFile,
        }),
      );
    } else if (registryExists === false) {
      registryProven = true;
    } else {
      try {
        registryEntries = (await readRegistry(io, common)).branches;
        registryProven = true;
      } catch (error) {
        degradations.push(
          degradation("PEERS-REGISTRY-UNREADABLE", "registry", `flow registry is unavailable or invalid: ${errorMessage(error)}`, {
            path: registryFile,
          }),
        );
      }
    }
  }

  const entryByName = new Map(registryEntries.map((entry) => [entry.name, entry]));
  const localAutoBranches = localBranches === null ? [] : localBranches.filter((name) => parseFlowBranch(name) !== null);
  const sessionNames = new Set<string>([...localAutoBranches, ...registryEntries.map((entry) => entry.name)]);
  const worktreeByBranch = new Map<string, string>();
  for (const worktree of gitWorktrees ?? []) {
    if (worktree.branch !== null) worktreeByBranch.set(worktree.branch, worktree.path);
  }

  const flowSessions: PeersFlowSession[] = [];
  for (const branch of [...sessionNames].sort()) {
    const entry = entryByName.get(branch);
    const registered = entry !== undefined;
    const parsed = parseFlowBranch(branch);
    const branchExists = localBranches === null ? false : localBranches.includes(branch);
    const worktree = worktreeByBranch.get(branch) ?? (entry?.worktree === null || entry?.worktree === undefined ? null : canonicalRepoDir(entry.worktree));
    let worktreeExists = false;
    let worktreeProvenAbsent = worktree === null;
    if (worktree !== null) {
      const exists = await existsFact(io, worktree);
      if (exists === null) {
        degradations.push(
          degradation("PEERS-WORKTREE-EXISTS-UNKNOWN", "worktree", `cannot prove whether worktree exists for ${branch}: ${worktree}`, {
            path: worktree,
            branch,
          }),
        );
      }
      worktreeExists = exists === true;
      worktreeProvenAbsent = exists === false;
    }

    const lifecycle = commonAvailable
      ? await lifecycleFacts(io, common, branch, registryProven ? registered : null)
      : {
          lifecycleState: null,
          lifecycleTerminal: null,
          lifecycleMigrated: null,
          degradations: [],
        };
    degradations.push(...lifecycle.degradations);

    const held = entry?.held != null;
    const vanished = worktree !== null && worktreeProvenAbsent;
    const missing = registered && !held && localBranches !== null && !branchExists && worktreeProvenAbsent;

    if (registryProven && !registered) {
      degradations.push(
        degradation("PEERS-REGISTRY-UNREGISTERED-BRANCH", "registry", `local auto branch ${branch} has no flow registry entry`, {
          branch,
        }),
      );
    } else if (registered) {
      if (localBranches !== null && !branchExists) {
        degradations.push(
          degradation("PEERS-REGISTRY-BRANCH-MISSING", "registry", `registered flow branch ${branch} has no local branch ref`, {
            branch,
          }),
        );
      }
      if (!held && worktree !== null && worktreeProvenAbsent) {
        degradations.push(
          degradation("PEERS-WORKTREE-MISSING", "worktree", `registered flow branch ${branch} records a missing worktree: ${worktree}`, {
            path: worktree,
            branch,
          }),
        );
      }
    }
    if (registryProven && !registered && lifecycle.lifecycleState !== null) {
      degradations.push(
        degradation("PEERS-LIFECYCLE-UNREGISTERED-RECORD", "lifecycle", `unregistered flow branch ${branch} has a lifecycle record`, {
          branch,
        }),
      );
    }
    if (registered && lifecycle.lifecycleTerminal === true) {
      degradations.push(
        degradation("PEERS-LIFECYCLE-TERMINAL-REGISTERED", "lifecycle", `registered flow branch ${branch} is terminal in its lifecycle record`, {
          branch,
        }),
      );
    }

    flowSessions.push({
      branch,
      registered,
      kind: entry?.kind ?? parsed?.kind ?? null,
      branchExists,
      worktree,
      worktreeExists,
      lifecycleState: lifecycle.lifecycleState,
      lifecycleTerminal: lifecycle.lifecycleTerminal,
      lifecycleMigrated: lifecycle.lifecycleMigrated,
      held,
      vanished,
      missing,
      unregistered: registryProven && !registered,
    });
  }

  type WorktreeSeed = {
    path: string;
    git: FlowWorktree | null;
    registryBranches: string[];
  };
  const seeds = new Map<string, WorktreeSeed>();
  const addSeed = (path: string, update: (seed: WorktreeSeed) => void): void => {
    const key = canonicalRepoDir(path);
    const existing = seeds.get(key) ?? { path: key, git: null, registryBranches: [] };
    update(existing);
    seeds.set(key, existing);
  };
  for (const worktree of gitWorktrees ?? []) {
    if (worktree.bare) continue;
    addSeed(worktree.path, (seed) => {
      seed.git = worktree;
    });
  }
  if (gitWorktrees === null || (gitWorktrees ?? []).every((worktree) => worktree.bare)) {
    addSeed(primaryRoot, () => {});
  }
  for (const entry of registryEntries) {
    if (entry.worktree === null) continue;
    addSeed(entry.worktree, (seed) => {
      seed.registryBranches.push(entry.name);
    });
  }

  const seedList = [...seeds.values()].sort((a, b) => {
    if (a.path === primaryRoot && b.path !== primaryRoot) return -1;
    if (b.path === primaryRoot && a.path !== primaryRoot) return 1;
    return a.path.localeCompare(b.path);
  });

  const worktrees: PeersWorktree[] = [];
  for (const seed of seedList) {
    const primary = seed.path === primaryRoot;
    const branch = seed.git?.branch ?? null;
    const flowBranch = branch !== null && parseFlowBranch(branch) !== null ? branch : null;
    const registryEntryBranch = seed.registryBranches[0] ?? null;
    if (seed.registryBranches.length > 1) {
      degradations.push(
        degradation(
          "PEERS-REGISTRY-DUPLICATE-WORKTREE",
          "registry",
          `multiple registry entries record the same worktree path: ${seed.registryBranches.join(", ")}`,
          { path: seed.path },
        ),
      );
    }

    const existsFactValue = await existsFact(io, seed.path);
    if (existsFactValue === null) {
      degradations.push(
        degradation("PEERS-WORKTREE-EXISTS-UNKNOWN", "worktree", `cannot prove whether worktree exists: ${seed.path}`, {
          path: seed.path,
          ...(branch !== null ? { branch } : {}),
        }),
      );
    }
    const exists = existsFactValue === true;
    let dirty: PeersDirtyFact = { state: "unknown", entries: null };
    let missionScan: PeersWorktree["missionScan"] = existsFactValue === null ? "failed" : "not-applicable";
    let missions: PeersMission[] = [];
    if (exists) {
      dirty = await scanDirty(io, seed.path, primary ? "primary" : "worktree", degradations, {
        ...(branch !== null ? { branch } : {}),
      });
      const scanned = await scanMissions(io, seed.path);
      missionScan = scanned.scan;
      missions = scanned.missions;
      degradations.push(...scanned.degradations);
    }

    if (seed.git !== null && existsFactValue === false) {
      degradations.push(
        degradation("PEERS-WORKTREE-VANISHED", "worktree", `git-registered worktree path is missing: ${seed.path}`, {
          path: seed.path,
          ...(branch !== null ? { branch } : {}),
        }),
      );
    }
    if (seed.git === null) {
      degradations.push(
        degradation(
          exists ? "PEERS-WORKTREE-REGISTRY-ONLY" : "PEERS-WORKTREE-REGISTRY-ONLY-MISSING",
          "worktree",
          exists
            ? `registry-recorded worktree path exists but is not a git-registered worktree: ${seed.path}`
            : `registry-recorded worktree path is not git-registered and is missing: ${seed.path}`,
          { path: seed.path, ...(registryEntryBranch !== null ? { branch: registryEntryBranch } : {}) },
        ),
      );
    }

    if (!primary && seed.git !== null && branch !== null) {
      const entryForBranch = entryByName.get(branch);
      if (entryForBranch !== undefined) {
        const registeredPath = entryForBranch.worktree === null ? null : canonicalRepoDir(entryForBranch.worktree);
        if (registeredPath !== seed.path) {
          degradations.push(
            degradation(
              "PEERS-WORKTREE-REGISTRY-LINKAGE-MISMATCH",
              "worktree",
              `git worktree ${seed.path} checks out ${branch}, but the registry records ${registeredPath ?? "no worktree"}`,
              { path: seed.path, branch },
            ),
          );
        }
      } else if (flowBranch !== null) {
        degradations.push(
          degradation("PEERS-WORKTREE-UNREGISTERED", "worktree", `git-registered flow worktree has no registry entry: ${seed.path}`, {
            path: seed.path,
            branch,
          }),
        );
      }
    }
    if (branch !== null && registryEntryBranch !== null && branch !== registryEntryBranch) {
      degradations.push(
        degradation(
          "PEERS-WORKTREE-BRANCH-MISMATCH",
          "worktree",
          `git worktree branch ${branch} differs from registry entry branch ${registryEntryBranch} at the same path`,
          { path: seed.path, branch },
        ),
      );
    }

    worktrees.push({
      path: seed.path,
      branch,
      primary,
      gitRegistered: seed.git !== null,
      exists,
      flowBranch,
      registryEntryBranch,
      dirty,
      missionScan,
      missions,
    });
  }

  const primaryEntry = worktrees.find((worktree) => worktree.primary);
  let primaryBranch: string | null = primaryEntry?.branch ?? null;
  try {
    primaryBranch = await currentBranch(primaryRoot, io);
  } catch (error) {
    degradations.push(
      degradation("PEERS-PRIMARY-BRANCH-UNAVAILABLE", "primary", `primary branch probe failed: ${errorMessage(error)}`),
    );
  }
  const primaryDirty = primaryEntry?.dirty ?? { state: "unknown" as const, entries: null };
  if (
    primaryEntry?.branch !== undefined &&
    primaryEntry.branch !== null &&
    primaryBranch !== null &&
    primaryEntry.branch !== primaryBranch
  ) {
    degradations.push(
      degradation(
        "PEERS-PRIMARY-BRANCH-MISMATCH",
        "primary",
        `git worktree census recorded primary branch ${primaryEntry.branch}, but the direct branch probe returned ${primaryBranch}`,
      ),
    );
  }

  let integrateLock: PeersIntegrateLock | null = null;
  let liveOpClaims: PeersLiveOpClaim[] = [];
  if (commonAvailable) {
    const lockScan = await scanIntegrateLock(io, common);
    integrateLock = lockScan.lock;
    degradations.push(...lockScan.degradations);
    const claimsScan = await scanLiveOpClaims(io, common);
    liveOpClaims = claimsScan.claims;
    degradations.push(...claimsScan.degradations);
  }

  flowSessions.sort((a, b) => a.branch.localeCompare(b.branch));

  const report: PeersReport = {
    schema: PEERS_SCHEMA,
    generatedAt: new Date().toISOString(),
    target: {
      repoRoot,
      primaryRoot,
      commonGitDir: common,
    },
    primary: {
      path: primaryRoot,
      branch: primaryBranch,
      dirty: primaryDirty,
    },
    integrateLock,
    liveOpClaims,
    flowSessions,
    worktrees,
    degradations,
  };

  if (outputFormat === "pretty") {
    logger.section("flow.peers");
    const lockDegraded = report.degradations.some((item) => item.surface === "lock");
    logger.info(
      integrateLock === null
        ? lockDegraded
          ? "  integrate.lock: unproven (see degradations)"
          : "  integrate.lock: free"
        : `  integrate.lock: pid ${integrateLock.pid} on ${integrateLock.host ?? "?"} since ${integrateLock.at ?? "?"} (${integrateLock.disposition})`,
    );
    for (const claim of report.liveOpClaims) {
      logger.info(
        `  claim ${claim.opId}: ${claim.command} (pid ${claim.pid}, started ${claim.startedAt}) on ${claim.workspaceRoot} — ${claim.paths.length} path(s)`,
      );
    }
    for (const session of report.flowSessions) {
      logger.info(
        `  flow ${session.branch}: ${session.registered ? "registered" : "unregistered/unproven"}, branch ${session.branchExists ? "present" : "missing/unproven"}, worktree ${session.worktree ?? "none"}${session.held ? ", held" : ""}`,
      );
    }
    for (const worktree of report.worktrees) {
      logger.info(
        `  worktree ${worktree.path}: ${worktree.exists ? "present" : "missing/unproven"}, ${worktree.missions.length} mission manifest(s), scan ${worktree.missionScan}`,
      );
    }
    if (report.degradations.length > 0) {
      logger.warn(`  degradations: ${report.degradations.length}`);
    }
  }

  const lockSummary = integrateLock === null
    ? report.degradations.some((item) => item.surface === "lock")
      ? "lock unproven"
      : "lock free"
    : `lock ${integrateLock.disposition}`;
  return {
    data: report,
    exitCode: 0,
    summary:
      `[flow.peers] ${lockSummary}, ` +
      `${liveOpClaims.length} live claim(s), ${flowSessions.length} flow session(s), ` +
      `${worktrees.length} worktree(s), ${degradations.length} degradation(s)`,
  };
}
