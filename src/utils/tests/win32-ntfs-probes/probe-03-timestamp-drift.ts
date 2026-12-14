/*
<MODULE_CONTRACT>
<purpose>RFC-0075 probe: which timestamps (ctimeMs/mtimeMs/birthtimeMs) move
on content rewrite, chmod, utimes, and rename per platform — what approximates
POSIX ctime drift detection on win32, and what drift classes stay invisible.</purpose>
<non-goals><item>No verifier code — research evidence only.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0075: initial</item></CHANGE_SUMMARY>
*/
import { chmodSync, renameSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { emit, makeResult, withTempDir } from "./probe-kit.ts";

interface Stamp {
  ctimeMs: number;
  mtimeMs: number;
  birthtimeMs: number;
  atimeMs: number;
}

function stamp(p: string): Stamp {
  const st = statSync(p);
  return { ctimeMs: st.ctimeMs, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs, atimeMs: st.atimeMs };
}

function delta(before: Stamp, after: Stamp): Record<string, boolean> {
  return {
    ctimeChanged: after.ctimeMs !== before.ctimeMs,
    mtimeChanged: after.mtimeMs !== before.mtimeMs,
    birthtimeChanged: after.birthtimeMs !== before.birthtimeMs,
    atimeChanged: after.atimeMs !== before.atimeMs,
  };
}

const findings = withTempDir((dir) => {
  const f = path.join(dir, "victim.txt");
  writeFileSync(f, "v1");
  const created = stamp(f);

  writeFileSync(f, "v2-longer-content");
  const afterRewrite = delta(created, stamp(f));

  chmodSync(f, 0o444);
  const afterChmod = delta(created, stamp(f));
  chmodSync(f, 0o644);

  const past = new Date(Date.now() - 3_600_000);
  utimesSync(f, past, past);
  const afterUtimes = stamp(f);
  const utimesAnalysis = {
    mtimeRevertedToPast: Math.abs(afterUtimes.mtimeMs - past.getTime()) < 2000,
    ctimeFollowedMtime: Math.abs(afterUtimes.ctimeMs - past.getTime()) < 2000,
    ctimeStayedRecent: afterUtimes.ctimeMs > past.getTime() + 60_000,
    birthtimeMs: afterUtimes.birthtimeMs,
    birthtimeUnchanged: Math.abs(afterUtimes.birthtimeMs - created.birthtimeMs) < 2000,
  };

  renameSync(f, path.join(dir, "renamed.txt"));
  const afterRename = delta(afterUtimes, stamp(path.join(dir, "renamed.txt")));

  // Timestamp granularity: minimum nonzero ctime/mtime delta across rapid writes.
  const g = path.join(dir, "granularity.txt");
  writeFileSync(g, "0");
  const deltas: number[] = [];
  let prev = statSync(g).mtimeMs;
  for (let i = 0; i < 200; i++) {
    writeFileSync(g, `iter-${i}`);
    const now = statSync(g).mtimeMs;
    if (now !== prev) deltas.push(now - prev);
    prev = now;
  }
  const granularity = {
    samples: deltas.length,
    minPositiveDeltaMs: deltas.length > 0 ? Math.min(...deltas) : null,
    writesWithNoObservedMtimeAdvance: 200 - deltas.length,
  };

  return {
    afterContentRewrite: afterRewrite,
    afterChmod,
    utimesAnalysis,
    afterRename,
    granularity,
    note: "pure Node cannot mmap — foreign-process mmap writes remain a non-Node attack surface; posix ctime is kernel-owned, Windows has no change-time equivalent in libuv",
  };
});

emit(makeResult("probe-03-timestamp-drift", 1, findings, []));
