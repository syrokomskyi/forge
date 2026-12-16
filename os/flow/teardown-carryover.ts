/*
<MODULE_CONTRACT>
<purpose>Carry worktree-local state that outlives the session into the primary
checkout before removal (RFC-0034): session memory files under
.agents/memory/daily/ are copied only when the primary has no counterpart
(DNA-9), and the worktree check-counters journal lines are appended to the
primary file. Sources are dropped after a successful carry-over so the
ignored-path scan no longer blocks removal; when the primary cannot be
resolved nothing is deleted and the durable-evidence scan stays fail-closed.</purpose>
<non-goals>
  <item>No merging of memory file contents — only absence-checked copies.</item>
  <item>No durable mission state — that is RFC-0035 and runs earlier.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0034: memory sweep and counters journal carry-over</item></CHANGE_SUMMARY>
*/

import { dirname, join, relative } from "node:path";

import type { WorkspaceIO } from "../../src/types.ts";

const MEMORY_ROOT = ".agents/memory/daily";
const COUNTERS_PATH = "docs/.index/checks/counters.jsonl";

function toRepoRelative(path: string): string {
  return path.replaceAll("\\", "/");
}

async function walkFiles(io: WorkspaceIO, root: string): Promise<string[]> {
  if (!(await io.exists(root))) return [];
  const out: string[] = [];
  const visit = async (dir: string): Promise<void> => {
    for (const entry of await io.readdir(dir)) {
      const full = join(dir, entry.name);
      if (entry.isDirectory) await visit(full);
      else if (entry.isFile) out.push(full);
    }
  };
  await visit(root);
  return out.sort();
}

export interface MemorySweepResult {
  /** Repo-relative paths copied into the primary checkout. */
  swept: string[];
  /** True when the primary checkout was unavailable and nothing ran. */
  primaryUnavailable: boolean;
}

/**
 * Copy every file under <worktree>/.agents/memory/daily/ that has no
 * counterpart at the same relative path in the primary checkout. A file
 * whose counterpart exists leaves the primary bytes unchanged (AC-8).
 * Successfully processed sources are removed so the durable-evidence scan
 * does not re-block the pending removal — the worktree itself is deleted
 * either way, and unswept sources would be lost without a record.
 */
export async function sweepSessionMemory(
  worktree: string,
  primary: string | null,
  io: WorkspaceIO,
): Promise<MemorySweepResult> {
  if (primary === null) return { swept: [], primaryUnavailable: true };
  const sourceRoot = join(worktree, MEMORY_ROOT);
  const files = await walkFiles(io, sourceRoot);
  const swept: string[] = [];
  for (const source of files) {
    const rel = toRepoRelative(relative(worktree, source));
    const target = join(primary, rel);
    if (!(await io.exists(target))) {
      await io.mkdir(dirname(target));
      await io.writeFile(target, await io.readFile(source));
      swept.push(rel);
    }
    await io.rm(source);
  }
  return { swept, primaryUnavailable: false };
}

export interface CountersMergeResult {
  /** True when a worktree counters journal existed and was merged. */
  merged: boolean;
  primaryUnavailable: boolean;
}

/**
 * Append the worktree counters.jsonl lines missing from the primary file at
 * the same relative path, then drop the worktree source. Lines already
 * present (exact match) are not duplicated — retries of an interrupted
 * teardown stay idempotent.
 */
export async function mergeCountersJournal(
  worktree: string,
  primary: string | null,
  io: WorkspaceIO,
): Promise<CountersMergeResult> {
  if (primary === null) return { merged: false, primaryUnavailable: true };
  const source = join(worktree, COUNTERS_PATH);
  if (!(await io.exists(source))) return { merged: false, primaryUnavailable: false };
  const sourceLines = (await io.readFile(source)).split("\n").filter((line) => line.trim().length > 0);
  const target = join(primary, COUNTERS_PATH);
  const existing = (await io.exists(target))
    ? (await io.readFile(target)).split("\n").filter((line) => line.trim().length > 0)
    : [];
  const present = new Set(existing);
  const missing = sourceLines.filter((line) => !present.has(line));
  if (missing.length > 0) {
    await io.mkdir(dirname(target));
    await io.appendFile(target, `${missing.join("\n")}\n`);
  }
  await io.rm(source);
  return { merged: true, primaryUnavailable: false };
}
