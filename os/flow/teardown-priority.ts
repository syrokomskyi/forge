/*
<MODULE_CONTRACT>
<purpose>F-0202: half-applied integration scan — a merged-but-uncleaned
branch is a half-applied mutation and outranks mutations that have not
begun. The journal pairs every integrate (teardown "pending") event with an
integrate-teardown resolution; a pair that is unresolved or resolved as
"failed" while physical remnants of the session still exist means the
mandatory idempotent cleanup retry is still owed, and fresh integrations
for OTHER branches must defer instead of queueing ahead of it for
integrate.lock.</purpose>
<non-goals>
  <item>No lock acquisition changes — priority is expressed by refusing fresh work, not by queue jumping inside withFlowLock.</item>
  <item>No journal writing — resolution events stay owned by cleanupIntegrated.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>Physical remnants decide, not the journal alone: an unresolved pending pair with no surviving worktree, branch, or registry entry is de-facto complete and must not block the fleet forever — the alternative deadlocks every integration after a mid-journal-write crash.</item>
  <item>The completion itself never defers: events naming the target branch are excluded by the caller, so the retry for the half-applied branch always passes its own scan.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>F-0202: half-applied integration scan with physical-remnant verification</item>
</CHANGE_SUMMARY>
*/

import type { WorkspaceIO } from "../../src/types.ts";

import { branchExists, worktreeList } from "./git.ts";
import { readJournal, readRegistry } from "./registry.ts";
import { flowWorktreePath } from "./worktree-path.ts";

export interface HalfAppliedTeardown {
  branch: string;
  sha: string;
  /** Timestamp of the pending integrate event. */
  at: string;
  /** "unresolved" — no resolution event exists; "failed" — the latest resolution is a failed teardown. */
  state: "unresolved" | "failed";
  /** Physical evidence keeping the half-applied state real. */
  remnants: string[];
}

/**
 * Scan the integration journal for branches whose teardown is still owed.
 * Pairing is per branch+sha in journal order: a pending integrate opens the
 * pair, every later integrate-teardown resolution overwrites its state, so
 * a failed attempt followed by a completed retry correctly reads as healed.
 */
export async function scanHalfAppliedTeardowns(
  primary: string,
  common: string,
  io: WorkspaceIO,
): Promise<HalfAppliedTeardown[]> {
  let journal: Awaited<ReturnType<typeof readJournal>>;
  try {
    journal = await readJournal(io, common);
  } catch {
    // An unreadable journal must not fabricate a fleet-wide blockade; the
    // integration surface degrades to the pre-scan behavior here because
    // FLOW-INT verdicts never depend on this advisory scan.
    return [];
  }
  const pairs = new Map<string, { branch: string; sha: string; at: string; state: "unresolved" | "failed" | "healed" }>();
  for (const event of journal) {
    if (event.event !== "integrate" && event.event !== "integrate-teardown") continue;
    if (event.branch === undefined || event.sha === undefined) continue;
    const key = `${event.branch}@${event.sha}`;
    if (event.event === "integrate" && event.teardown === "pending") {
      pairs.set(key, { branch: event.branch, sha: event.sha, at: event.at, state: "unresolved" });
    } else if (event.event === "integrate-teardown") {
      const prior = pairs.get(key);
      if (prior === undefined) continue;
      prior.state = event.teardown === "completed" ? "healed" : "failed";
    }
  }
  const candidates = [...pairs.values()].filter(
    (p): p is { branch: string; sha: string; at: string; state: "unresolved" | "failed" } => p.state !== "healed",
  );
  if (candidates.length === 0) return [];
  let registry: Awaited<ReturnType<typeof readRegistry>> | null = null;
  try {
    registry = await readRegistry(io, common);
  } catch {
    registry = null;
  }
  let live: Awaited<ReturnType<typeof worktreeList>> = [];
  try {
    live = await worktreeList(primary, io);
  } catch {
    live = [];
  }
  const out: HalfAppliedTeardown[] = [];
  for (const candidate of candidates) {
    const remnants: string[] = [];
    if (registry?.branches.some((e) => e.name === candidate.branch) === true) {
      remnants.push("registry entry");
    }
    if (await branchExists(primary, io, candidate.branch)) {
      remnants.push("session branch");
    }
    const registered = live.find((w) => w.branch === candidate.branch)?.path ?? null;
    const candidateDir = registered ?? flowWorktreePath(primary, candidate.branch);
    if (await io.exists(candidateDir)) {
      remnants.push(`worktree ${candidateDir}`);
    }
    // No physical remnant means the teardown physically completed and only
    // the resolution journal write was lost — the de-facto complete case
    // must never block the fleet.
    if (remnants.length > 0) {
      out.push({
        branch: candidate.branch,
        sha: candidate.sha,
        at: candidate.at,
        state: candidate.state,
        remnants,
      });
    }
  }
  return out;
}

