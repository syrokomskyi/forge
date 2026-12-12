/*
<MODULE_CONTRACT>
<purpose>RFC-1509 unit tests for preserveTaskFiles — the copy of
.forge/task/ into &lt;common&gt;/forge/tasks/&lt;owner id&gt;/ before a task
worktree is removed.</purpose>
<non-goals>
  <item>Not a contract source of truth — the implementation under test owns the behaviour.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1509: step 4 — preserveTaskFiles unit tests</item>
  <item>RFC-1509: implement RFC-1509 — system task queue, dispatch briefs and task reports</item>
  <item>RFC-1509: close RFC-1509 review r1 findings — mark-failed escape, open-error refusal, dry-run coverage</item>
</CHANGE_SUMMARY>
*/

// @vitest-environment node

import { mkdir, mkdtemp, readFile, writeFile, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { preserveTaskFiles, validateTaskPreservation, taskFilesMatchArchive } from "../task-files.ts";
import { resolveIo } from "../../../src/utils/io.ts";

describe("preserveTaskFiles", () => {
  it("copies every file under .forge/task/ into the common git dir", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "preserve-"));
    const worktree = path.join(root, "wt");
    const common = path.join(root, "common");
    await mkdir(path.join(worktree, ".forge", "task"), { recursive: true });
    await writeFile(path.join(worktree, ".forge", "task", "brief.md"), "the brief");
    await writeFile(path.join(worktree, ".forge", "task", "report.yaml"), "the report");
    const io = resolveIo(undefined);

    const copied = await preserveTaskFiles(common, worktree, "T-0042", io);
    expect(copied.map((p) => path.basename(p)).sort()).toEqual(["brief.md", "report.yaml"]);
    expect(await readFile(path.join(common, "forge", "tasks", "T-0042", "brief.md"), "utf8")).toBe(
      "the brief",
    );
    expect(
      await readFile(path.join(common, "forge", "tasks", "T-0042", "report.yaml"), "utf8"),
    ).toBe("the report");
  });

  it("is a no-op when .forge/task/ is absent", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "preserve-"));
    const io = resolveIo(undefined);
    const copied = await preserveTaskFiles(
      path.join(root, "common"),
      path.join(root, "wt"),
      "T-0001",
      io,
    );
    expect(copied).toEqual([]);
  });

  it("re-copying identical evidence succeeds; changed evidence never overwrites the archive", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "preserve-"));
    const worktree = path.join(root, "wt");
    const common = path.join(root, "common");
    await mkdir(path.join(worktree, ".forge", "task"), { recursive: true });
    await writeFile(path.join(worktree, ".forge", "task", "report.yaml"), "v1");
    const io = resolveIo(undefined);
    await preserveTaskFiles(common, worktree, "T-0001", io);
    await preserveTaskFiles(common, worktree, "T-0001", io);
    await writeFile(path.join(worktree, ".forge", "task", "report.yaml"), "v2");
    await expect(preserveTaskFiles(common, worktree, "T-0001", io)).rejects.toThrow("archive conflict");
    expect(
      await readFile(path.join(common, "forge", "tasks", "T-0001", "report.yaml"), "utf8"),
    ).toBe("v1");
  });
  it("refuses an archive symlink before changing its external target", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "preserve-"));
    const worktree = path.join(root, "wt");
    const common = path.join(root, "common");
    const archive = path.join(common, "forge", "tasks", "T-0001");
    await mkdir(path.join(worktree, ".forge", "task"), {recursive: true});
    await mkdir(archive, {recursive: true});
    await writeFile(path.join(worktree, ".forge", "task", "report.yaml"), "report");
    const sentinel = path.join(root, "sentinel");
    await writeFile(sentinel, "keep");
    await symlink(sentinel, path.join(archive, "report.yaml"));
    await expect(validateTaskPreservation(common, worktree, "T-0001")).rejects.toThrow();
    await expect(preserveTaskFiles(common, worktree, "T-0001", resolveIo(undefined))).rejects.toThrow();
    expect(await readFile(sentinel, "utf8")).toBe("keep");
  });

  it("refuses payload symlinks and owner traversal in preview and apply", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "preserve-"));
    const worktree = path.join(root, "wt");
    const common = path.join(root, "common");
    await mkdir(path.join(worktree, ".forge", "task"), {recursive: true});
    await writeFile(path.join(root, "sentinel"), "keep");
    await symlink(path.join(root, "sentinel"), path.join(worktree, ".forge", "task", "report.yaml"));
    for (const owner of ["T-0001", "../../escape"]) {
      await expect(validateTaskPreservation(common, worktree, owner)).rejects.toThrow();
      await expect(preserveTaskFiles(common, worktree, owner, resolveIo(undefined))).rejects.toThrow();
    }
    expect(await readFile(path.join(root, "sentinel"), "utf8")).toBe("keep");
  });

  it("archives empty task directories, including nested empty directories", async () => {
    for (const nested of [false, true]) {
      const root = await mkdtemp(path.join(os.tmpdir(), "preserve-"));
      const worktree = path.join(root, "wt");
      const common = path.join(root, "common");
      await mkdir(path.join(worktree, ".forge", "task", ...(nested ? ["empty"] : [])), {recursive: true});
      await preserveTaskFiles(common, worktree, "T-0001", resolveIo(undefined));
      expect(await taskFilesMatchArchive(worktree, path.join(common, "forge", "tasks", "T-0001"))).toBe(true);
    }
  });

});
