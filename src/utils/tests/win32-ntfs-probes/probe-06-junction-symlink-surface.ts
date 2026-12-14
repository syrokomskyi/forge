/*
<MODULE_CONTRACT>
<purpose>RFC-0075 probe: symlink/junction creation privilege reality and
realpath resolution — which substitution attacks the worktree layout admits
on win32 without any privilege, and which are already impossible.</purpose>
<non-goals><item>No verifier code — research evidence only.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0075: initial</item></CHANGE_SUMMARY>
*/
import { lstatSync, mkdirSync, realpathSync, symlinkSync, writeFileSync, readlinkSync } from "node:fs";
import path from "node:path";
import { emit, makeResult, tryOp, withTempDir } from "./probe-kit.ts";

const findings = withTempDir((dir) => {
  mkdirSync(path.join(dir, "target-dir"), { recursive: true });
  writeFileSync(path.join(dir, "target-file.txt"), "payload");
  writeFileSync(path.join(dir, "target-dir", "inner.txt"), "inner");

  const fileSymlink = tryOp(() => symlinkSync(path.join(dir, "target-file.txt"), path.join(dir, "file-link"), "file"));
  const dirSymlink = tryOp(() => symlinkSync(path.join(dir, "target-dir"), path.join(dir, "dir-link"), "dir"));
  const junction = tryOp(() => symlinkSync(path.join(dir, "target-dir"), path.join(dir, "junc"), "junction"));

  const out: Record<string, unknown> = {
    createFileSymlink: fileSymlink,
    createDirSymlink: dirSymlink,
    createJunction: junction,
  };

  if (junction.ok) {
    out["junctionRealpath"] = tryOp(() => realpathSync(path.join(dir, "junc")));
    out["junctionLstatIsSymlink"] = lstatSync(path.join(dir, "junc")).isSymbolicLink();
    out["junctionReadlink"] = tryOp(() => readlinkSync(path.join(dir, "junc")));
    out["innerThroughJunction"] = tryOp(() => realpathSync(path.join(dir, "junc", "inner.txt")));
  }
  if (dirSymlink.ok) {
    out["dirSymlinkRealpath"] = tryOp(() => realpathSync(path.join(dir, "dir-link")));
    out["dirSymlinkLstatIsSymlink"] = lstatSync(path.join(dir, "dir-link")).isSymbolicLink();
  }
  if (fileSymlink.ok) {
    out["fileSymlinkRealpath"] = tryOp(() => realpathSync(path.join(dir, "file-link")));
  }

  // Can a relative-target junction/symlink point outside the tree (escape)?
  mkdirSync(path.join(dir, "nest"), { recursive: true });
  out["relativeEscapeJunction"] = tryOp(() =>
    symlinkSync(path.join("..", "target-dir"), path.join(dir, "nest", "escape"), "junction"),
  );
  out["relativeEscapeDirSymlink"] = tryOp(() =>
    symlinkSync(path.join("..", "target-dir"), path.join(dir, "nest", "escape2"), "dir"),
  );

  return out;
});

emit(makeResult("probe-06-junction-symlink-surface", 1, findings, []));
