/*
<MODULE_CONTRACT>
<purpose>RFC-0035 durable-state guard for worktree removal: scan direct mission children, refuse open/unreadable/conflicting state fail-closed, and relocate closed mission directories into the primary checkout before deletion.</purpose>
<non-goals><item>No generic plugin durable-root inventory and no mission archive semantics beyond byte-preserving relocation.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0035: shared mission durable-state removal guard</item></CHANGE_SUMMARY>
*/

import { join } from "node:path";

import type { WorkspaceIO } from "../../src/types.ts";
import { readMissionState } from "./open-missions.ts";

export interface DurableStateRelocation {
  id: string;
  from: string;
  to: string;
}

export interface DurableStateDecision {
  safe: boolean;
  refuseReason?: "open-mission" | "target-exists" | "unreadable" | "move-failed";
  missions: Array<{ id: string; path: string; state: string | undefined }>;
  relocated: DurableStateRelocation[];
  refusal?: {
    missionId?: string;
    message: string;
    fixHint: string;
    source?: string;
    target?: string;
  };
}

async function countFiles(io: WorkspaceIO, root: string): Promise<number> {
  let count = 0;
  for (const entry of await io.readdir(root)) {
    const child = join(root, entry.name);
    const stat = await io.stat(child);
    if (stat.isDirectory) count += await countFiles(io, child);
    else count += 1;
  }
  return count;
}

async function copyRecursive(io: WorkspaceIO, source: string, target: string): Promise<void> {
  await io.mkdir(target);
  for (const entry of await io.readdir(source)) {
    const sourceChild = join(source, entry.name);
    const targetChild = join(target, entry.name);
    const stat = await io.stat(sourceChild);
    if (stat.isDirectory) await copyRecursive(io, sourceChild, targetChild);
    else await io.copyFile(sourceChild, targetChild);
  }
}

function refusal(
  reason: NonNullable<DurableStateDecision["refuseReason"]>,
  missions: DurableStateDecision["missions"],
  detail: Omit<NonNullable<DurableStateDecision["refusal"]>, "message" | "fixHint"> & { message: string; fixHint: string },
): DurableStateDecision {
  return { safe: false, refuseReason: reason, missions, relocated: [], refusal: detail };
}

/**
 * Evaluate and prepare mission durable state for removal. The function is
 * intentionally effectful for safe closed missions: relocation is part of the
 * removal guard so no separate check/move window can lose the evidence.
 */
export async function assertDurableStateSafeToRemove(
  worktreePath: string,
  primaryPath: string,
  io: WorkspaceIO,
): Promise<DurableStateDecision> {
  const missionsRoot = join(worktreePath, "missions");
  let entries;
  try {
    entries = await io.readdir(missionsRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { safe: true, missions: [], relocated: [] };
    }
    return refusal("unreadable", [], {
      message: `missions directory ${missionsRoot} could not be listed: ${error instanceof Error ? error.message : String(error)}`,
      fixHint: "repair the missions directory or pass --allow-durable-state-removal only after an explicit operator decision",
    });
  }

  const missions: DurableStateDecision["missions"] = [];
  for (const entry of entries) {
    const path = join(missionsRoot, entry.name);
    let stat;
    try {
      stat = await io.stat(path);
    } catch (error) {
      return refusal("unreadable", missions, {
        missionId: entry.name,
        message: `mission directory ${path} could not be inspected: ${error instanceof Error ? error.message : String(error)}`,
        fixHint: "repair the mission directory before removal, or pass --allow-durable-state-removal only after an explicit operator decision",
      });
    }
    if (!stat.isDirectory) continue;
    const manifest = await readMissionState(worktreePath, entry.name, io);
    missions.push({ id: entry.name, path, state: manifest.readable ? manifest.state : undefined });
    if (!manifest.readable) {
      return refusal("unreadable", missions, {
        missionId: entry.name,
        message: `mission ${entry.name} has no readable mission.yaml at ${path}`,
        fixHint: "restore a readable mission.yaml naming the mission state, or pass --allow-durable-state-removal only after an explicit operator decision",
      });
    }
    if (manifest.state !== "closed") {
      return refusal("open-mission", missions, {
        missionId: entry.name,
        message: `mission ${entry.name} is not closed (state ${manifest.state ?? "missing"}) at ${path}`,
        fixHint: "close or move the mission before removing the worktree, or pass --allow-durable-state-removal only after an explicit operator decision",
      });
    }
    const target = join(primaryPath, "missions", entry.name);
    if (await io.exists(target)) {
      return refusal("target-exists", missions, {
        missionId: entry.name,
        source: path,
        target,
        message: `closed mission ${entry.name} cannot relocate because ${target} already exists`,
        fixHint: "merge or rename one of the two mission directories by operator decision; removal leaves both unchanged",
      });
    }
  }

  const relocated: DurableStateRelocation[] = [];
  for (const mission of missions) {
    const target = join(primaryPath, "missions", mission.id);
    try {
      await io.mkdir(join(primaryPath, "missions"));
      try {
        await io.rename(mission.path, target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
        await copyRecursive(io, mission.path, target);
        const [sourceCount, targetCount] = [await countFiles(io, mission.path), await countFiles(io, target)];
        if (sourceCount !== targetCount) {
          throw new Error(`copy verification failed: source has ${sourceCount} files, target has ${targetCount}`);
        }
        // The verified target is now the durable copy. Removing the source
        // here also keeps the authoritative second guard invocation inside
        // the shared removal helper from rediscovering it as a conflict.
        await io.rm(mission.path, { recursive: true });
      }
      relocated.push({ id: mission.id, from: mission.path, to: target });
    } catch (error) {
      return refusal("move-failed", missions, {
        missionId: mission.id,
        source: mission.path,
        target,
        message: `closed mission ${mission.id} could not be moved from ${mission.path} to ${target}: ${error instanceof Error ? error.message : String(error)}`,
        fixHint: "resolve the filesystem error and retry; the worktree is left in place and nothing is deleted by the guard",
      });
    }
  }
  if (relocated.length > 0) {
    try {
      if ((await io.readdir(missionsRoot)).length === 0) {
        await io.rm(missionsRoot, { recursive: true });
      }
    } catch {
      // An empty parent is convenience cleanup only; the removal scan below
      // remains authoritative if it cannot be inspected or removed here.
    }
  }
  return { safe: true, missions, relocated };
}
