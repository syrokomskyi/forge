/*
<MODULE_CONTRACT>
<purpose>Preserve a task worktree's .forge/task/ payload into the common git
dir before flow.integrate / flow.discard removes the worktree (RFC-1509
Q-15/Q-16). The task report then survives teardown — system.task.collect
reads it from &lt;common&gt;/forge/tasks/&lt;owner id&gt;/ once the worktree
is gone. Copies are idempotent (same owner id re-copies over).</purpose>
<non-goals>
  <item>No report validation — collect owns forge/task-report@1 checks.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1509: step 4 — preserve .forge/task/ under the common git dir</item>
  <item>RFC-1509: implement RFC-1509 — system task queue, dispatch briefs and task reports</item>
  <item>RFC-1509: close RFC-1509 review r1 findings — mark-failed escape, open-error refusal, dry-run coverage</item>
</CHANGE_SUMMARY>
*/

import { join, dirname, relative, sep, isAbsolute } from "node:path";
import { constants } from "node:fs";
import { lstat, readdir, open, mkdir } from "node:fs/promises";
import type { WorkspaceIO } from "../../src/types.ts";

export const TASK_FILES_DIR = ".forge/task";

async function directory(path: string, create: boolean): Promise<void> {
  try {
    const st = await lstat(path);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`unsafe task archive directory: ${path}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (create) { await mkdir(path); await directory(path, false); }
  }
}
async function bytes(path: string): Promise<Buffer> {
  if (!(await lstat(path)).isFile()) throw new Error(`unsupported task payload: ${path}`);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`unsupported task payload: ${path}`);
    return await handle.readFile();
  } finally { await handle.close(); }
}

/** Validate before writing: archives never overwrite an earlier task report. */
async function plan(common: string, worktree: string, owner: string): Promise<Array<{src: string; dst: string; directory?: boolean}>> {
  if (!/^T-[0-9]{4}$/.test(owner)) throw new Error("invalid task owner id");
  await directory(join(worktree, ".forge"), false);
  const root = join(worktree, TASK_FILES_DIR);
  try { await lstat(root); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  for (const dir of [common, join(common, "forge"), join(common, "forge", "tasks"), join(common, "forge", "tasks", owner)]) await directory(dir, false);
  const entries: Array<{src: string; dst: string; directory?: boolean}> = [];
  async function visit(src: string, dst: string): Promise<void> {
    const st = await lstat(src);
    if (st.isSymbolicLink()) throw new Error(`unsupported task payload symlink: ${src}`);
    if (st.isDirectory()) {
      await directory(dst, false);
      entries.push({src, dst, directory: true});
      for (const name of await readdir(src)) await visit(join(src, name), join(dst, name));
    } else if (st.isFile()) {
      const content = await bytes(src);
      try {
        if (!(await bytes(dst)).equals(content)) throw new Error(`task archive conflict; preserve both attempts: ${dst}`);
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      entries.push({src, dst});
    } else throw new Error(`unsupported task payload: ${src}`);
  }
  await visit(root, join(common, "forge", "tasks", owner));
  return entries;
}
export async function validateTaskPreservation(common: string, worktree: string, owner: string): Promise<void> {
  await plan(common, worktree, owner);
}
/** Native filesystem safety is required here, as for the Git worktree being removed.
 * WorkspaceIO remains in the call signature for lifecycle API compatibility. */
export async function preserveTaskFiles(common: string, worktree: string, owner: string, _io: WorkspaceIO): Promise<string[]> {
  const entries = await plan(common, worktree, owner);
  if (!entries.length) return [];
  async function ensure(path: string): Promise<void> {
    const rel = relative(common, path);
    if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) throw new Error("task archive escaped common git directory");
    const parts = rel.split(sep).filter(Boolean);
    await mkdir(common, {recursive: true});
    await directory(common, false);
    let cursor = common;
    for (const part of parts) { cursor = join(cursor, part); await directory(cursor, true); }
  }
  for (const {src, dst, directory: isDirectory} of entries) {
    if (isDirectory) { await ensure(dst); continue; }
    await ensure(dirname(dst));
    const content = await bytes(src);
    try {
      const out = await open(dst, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { await out.writeFile(content); await out.sync(); } finally { await out.close(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !(await bytes(dst)).equals(content)) throw error;
    }
  }
  return entries.filter((entry) => !entry.directory).map(({dst}) => dst);
}
export async function taskFilesMatchArchive(worktree: string, archive: string): Promise<boolean> {
  async function matches(src: string, dst: string): Promise<boolean> {
    const source = await lstat(src);
    const target = await lstat(dst);
    if (source.isSymbolicLink() || target.isSymbolicLink()) return false;
    if (source.isFile()) return target.isFile() && (await bytes(src)).equals(await bytes(dst));
    if (!source.isDirectory() || !target.isDirectory()) return false;
    for (const name of await readdir(src)) if (!(await matches(join(src, name), join(dst, name)))) return false;
    return true;
  }
  try {
    await directory(join(worktree, ".forge"), false);
    for (const dir of [dirname(dirname(dirname(archive))), dirname(dirname(archive)), dirname(archive)]) {
      const st = await lstat(dir);
      if (!st.isDirectory() || st.isSymbolicLink()) return false;
    }
    return await matches(join(worktree, TASK_FILES_DIR), archive);
  } catch { return false; }
}
