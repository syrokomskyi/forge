/*
<MODULE_CONTRACT>
<purpose>RFC-0075 probe: RFC-0076 authority-cache interaction facts —
hardlink creation across directories, junction viability for pnpm-style
node_modules layouts, and the cost shapes of cache materialization per
platform. These are portable-mechanics facts; any cache path whose
legitimacy depends on judged evidence stays inside the trust boundary.</purpose>
<non-goals><item>No verifier code — research evidence only.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0075: initial</item></CHANGE_SUMMARY>
*/
import { linkSync, mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { emit, makeResult, timeOp, tryOp, withTempDir } from "./probe-kit.ts";

const findings = withTempDir((dir) => {
  const store = path.join(dir, "store");
  const target = path.join(dir, "proj", "node_modules", "pkg");
  mkdirSync(store, { recursive: true });
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(path.join(store, "f.txt"), "cached-bytes");

  const hardlink = tryOp(() => linkSync(path.join(store, "f.txt"), path.join(store, "f-hard.txt")));

  // Cross-directory hardlink materialization cost — the cache-copy primitive.
  mkdirSync(target, { recursive: true });
  const hardlinkTiming = timeOp(() => {
    const p = path.join(target, `h-${Math.random()}.txt`);
    linkSync(path.join(store, "f.txt"), p);
  }, 100);

  const junction = tryOp(() => symlinkSync(store, path.join(dir, "proj", "junc-store"), "junction"));
  let junctionReadback: unknown = "skipped-no-junction";
  if (junction.ok) {
    junctionReadback = tryOp(() => readdirSync(path.join(dir, "proj", "junc-store")));
  }

  const dirSymlink = tryOp(() => symlinkSync(store, path.join(dir, "proj", "sym-store"), "dir"));

  // Directory hardlink is never legal — confirm the platform agrees.
  const dirHardlink = tryOp(() => linkSync(store, path.join(dir, "proj", "dirhard")));

  return {
    hardlinkCreate: hardlink,
    hardlinkInoMatches: hardlink.ok
      ? statSync(path.join(store, "f.txt")).ino === statSync(path.join(store, "f-hard.txt")).ino
      : null,
    hardlinkMaterializationTimingMs: hardlinkTiming,
    junctionToStore: junction,
    junctionReadback,
    dirSymlinkToStore: dirSymlink,
    dirHardlinkExpectedRefusal: dirHardlink,
  };
});

emit(makeResult("probe-08-authority-cache-facts", 1, findings, []));
