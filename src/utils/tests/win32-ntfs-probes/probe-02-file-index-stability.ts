/*
<MODULE_CONTRACT>
<purpose>RFC-0075 probe: whether stat.ino (the NTFS file index surfaced by
libuv) is stable across renames within a volume, what hardlinks/junctions do
to it, and its bit width — is inode-style identity pinning sound on win32.</purpose>
<non-goals><item>No verifier code — research evidence only.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0075: initial</item></CHANGE_SUMMARY>
*/
import { linkSync, mkdirSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { emit, makeResult, tryOp, withTempDir } from "./probe-kit.ts";

function statTuple(p: string): Record<string, unknown> {
  const st = statSync(p);
  return { ino: st.ino, dev: st.dev, inoBig: st.ino > 2 ** 32, isFile: st.isFile() };
}

const findings = withTempDir((dir) => {
  mkdirSync(path.join(dir, "a"));
  mkdirSync(path.join(dir, "b"));
  const f1 = path.join(dir, "a", "f.txt");
  writeFileSync(f1, "payload");
  const before = statTuple(f1);

  renameSync(f1, path.join(dir, "a", "g.txt"));
  const afterSameDir = statTuple(path.join(dir, "a", "g.txt"));

  renameSync(path.join(dir, "a", "g.txt"), path.join(dir, "b", "g.txt"));
  const afterCrossDir = statTuple(path.join(dir, "b", "g.txt"));

  const hard = path.join(dir, "b", "hard.txt");
  const hardlink = tryOp(() => linkSync(path.join(dir, "b", "g.txt"), hard));
  const hardTuple = hardlink.ok ? statTuple(hard) : null;

  // Rename the parent dir chain — does the identity survive ancestor renames?
  renameSync(path.join(dir, "b"), path.join(dir, "b2"));
  const afterParentRename = statTuple(path.join(dir, "b2", "g.txt"));

  // Directory ino behavior under junction creation (junction needs no privilege
  // even where symlink does — probe-06 measures the privilege question itself).
  const junctionRes = tryOp(() => symlinkSync(path.join(dir, "b2"), path.join(dir, "junc"), "junction"));
  let throughJunction: unknown = "skipped-no-junction";
  if (junctionRes.ok) {
    throughJunction = statTuple(path.join(dir, "junc", "g.txt"));
  }

  return {
    before,
    afterSameDirRename: afterSameDir,
    afterCrossDirRename: afterCrossDir,
    inoStableAcrossRenames:
      before.ino === afterSameDir.ino && afterSameDir.ino === afterCrossDir.ino && before.dev === afterCrossDir.dev,
    hardlinkCreate: hardlink,
    hardlinkInoMatches: hardTuple !== null ? hardTuple.ino === before.ino : null,
    afterParentRename,
    inoStableAcrossParentRename: afterParentRename.ino === before.ino,
    junctionCreate: junctionRes,
    throughJunction,
    throughJunctionInoMatches:
      typeof throughJunction === "object" && throughJunction !== null
        ? (throughJunction as { ino?: number }).ino === before.ino
        : null,
  };
});

emit(makeResult("probe-02-file-index-stability", 1, findings, []));
