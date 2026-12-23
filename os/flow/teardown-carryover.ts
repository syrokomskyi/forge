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
<CHANGE_SUMMARY><item>RFC-0034: memory sweep and counters journal carry-over</item>
<item>F-0064 class: carried-over sources tracked at the worktree HEAD are restored after removal — deletion itself must not become the git dirt that blocks worktree removal (FLOW-INT-04 self-reference loop)</item>
<item>generic durable-evidence carry-over: consumer/plugin-declared durable roots and unhandled builtin shapes are preserved into the primary before removal — absence-checked copies, line-merge for jsonl journals — so teardown stops losing non-mission evidence (F-0495/F-0065 class)</item></CHANGE_SUMMARY>
*/

import { dirname, join, relative } from "node:path";

import type { WorkspaceIO } from "../../src/types.ts";
import { git } from "./git.ts";

const MEMORY_ROOT = ".agents/memory/daily";
const COUNTERS_PATH = "docs/.index/checks/counters.jsonl";

function toRepoRelative(path: string): string {
  return path.replaceAll("\\", "/");
}

/**
 * F-0064-class teardown repair: dropping a carried-over source must not itself
 * become git dirt. When the source path is TRACKED at the worktree HEAD, plain
 * removal leaves the worktree dirty and `git worktree remove` refuses — the
 * exact FLOW-INT-04 self-reference loop the merge was meant to prevent. The
 * carried bytes are already proven in the primary, so the worktree copy is a
 * disposable duplicate: restoring it to HEAD is the honest no-op for git and
 * keeps untracked sources (the common case) on the plain-removal path. A
 * reduced io without exec degrades to the pre-feature behavior rather than
 * classifying a missing capability as a verdict.
 */
async function restoreIfTracked(worktree: string, repoRelative: string, io: WorkspaceIO): Promise<void> {
  if (typeof io.exec !== "function") return;
  try {
    const probe = await git(worktree, io, ["cat-file", "-e", `HEAD:${repoRelative}`]);
    if (probe.exitCode !== 0) return;
    await git(worktree, io, ["restore", "--source=HEAD", "--worktree", "--", repoRelative]);
  } catch {
    // Degrade inert: the pre-fix behavior is a possible FLOW-INT-04, never a crash.
  }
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
    await restoreIfTracked(worktree, rel, io);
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
  await restoreIfTracked(worktree, COUNTERS_PATH, io);
  return { merged: true, primaryUnavailable: false };
}

export interface DurableEvidenceSweepResult {
  /** Repo-relative paths whose bytes were copied into the primary checkout. */
  copied: string[];
  /** Repo-relative jsonl paths line-merged into the primary counterpart. */
  merged: string[];
  /** True when the primary checkout was unavailable and nothing ran. */
  primaryUnavailable: boolean;
}

/**
 * Generic carry-over for durable-evidence verdicts the dedicated sweeps do
 * not own (F-0495/F-0065 lineage): every file under the verdict path —
 * expanding directories recursively — is preserved into the primary checkout
 * at the same repo-relative path. Two preservation semantics by shape:
 * content-shaped files copy only when the primary has no counterpart (the
 * absence check is exactly the content-addressed CAS verification — an
 * existing identical object is already preserved), and `.jsonl`/`.ndjson` journals
 * line-merge so a pre-existing primary journal keeps both histories. Sources
 * are removed only after their bytes are proven in the primary, so a
 * mid-crash rerun resumes idempotently; any copy failure throws before any
 * removal of that file, keeping cleanup fail-closed (FLOW-INT-04).
 *
 * Ownership boundary: mission payload (missions/), session memory, and the
 * counters journal are owned by their dedicated sweeps and the mission
 * relocation machinery — callers pass verdicts with those shapes already
 * filtered out.
 */
export async function sweepDurableEvidence(
  worktree: string,
  primary: string | null,
  verdictPaths: string[],
  io: WorkspaceIO,
): Promise<DurableEvidenceSweepResult> {
  if (primary === null) return { copied: [], merged: [], primaryUnavailable: true };
  const copied: string[] = [];
  const merged: string[] = [];
  for (const verdictPath of verdictPaths) {
    const absolute = joinWorktreeAbsolute(worktree, verdictPath);
    // The scan expands durable directories down to individual files, so a
    // verdict path is usually already a plain file — readdir would ENOTDIR
    // on it. Stat first: directories walk recursively, files copy directly.
    const stat = typeof io.stat === "function" ? await io.stat(absolute).catch(() => null) : null;
    const targets = stat?.isDirectory === true
      ? await walkFiles(io, absolute)
      : stat?.isFile === true
        ? [absolute]
        : (await io.exists(absolute))
          ? [absolute]
          : [];
    for (const source of targets) {
      const rel = toRepoRelative(relative(worktree, source));
      const target = join(primary, rel);
      if (rel.endsWith(".jsonl") || rel.endsWith(".ndjson")) {
        const framed = (text: string): { lines: string[]; tail: string } => {
          if (text === "") return { lines: [], tail: "" };
          const parts = text.split("\n");
          const tail = text.endsWith("\n") ? "" : (parts[parts.length - 1] ?? "");
          const complete = parts.slice(0, -1).filter((line) => line.trim().length > 0);
          return { lines: complete, tail };
        };
        const sourceFramed = framed(await io.readFile(source));
        const targetExists = await io.exists(target);
        const existingFramed = targetExists ? framed(await io.readFile(target)) : { lines: [], tail: "" };
        const present = new Set(existingFramed.lines);
        // Only newline-terminated records may merge. A trailing unterminated
        // fragment is crash residue: dropping it here is deliberate — appending
        // it with a newline would promote a partial write into a false valid
        // observation after carry-over.
        const missing = sourceFramed.lines.filter((line) => !present.has(line));
        if (missing.length > 0) {
          await io.mkdir(dirname(target));
          const lines = [...existingFramed.lines, ...missing];
          const terminated = `${lines.join("\n")}\n`;
          await io.writeFile(target, existingFramed.tail === "" ? terminated : `${terminated}${existingFramed.tail}`);
        }
        if (!merged.includes(rel)) merged.push(rel);
      } else {
        const sourceBytes = await io.readFile(source);
        if (!(await io.exists(target))) {
          await io.mkdir(dirname(target));
          await io.writeFile(target, sourceBytes);
          copied.push(rel);
        } else {
          // verify-by-digest: an existing counterpart only proves preservation
          // when the bytes are identical (CAS-shaped evidence) — a divergent
          // counterpart is an evidence conflict, not a preservation proof, so
          // the sweep refuses fail-closed before anything is removed.
          const targetBytes = await io.readFile(target);
          if (targetBytes !== sourceBytes) {
            throw new Error(
              `evidence conflict at ${rel}: the primary checkout already carries divergent bytes — preserve the workpiece copy by hand and re-run`,
            );
          }
        }
      }
      await io.rm(source);
      await restoreIfTracked(worktree, rel, io);
    }
  }
  return { copied, merged, primaryUnavailable: false };
}

function joinWorktreeAbsolute(worktree: string, repoRelative: string): string {
  return join(worktree, ...repoRelative.replaceAll("\\", "/").split("/"));
}

