/*
<MODULE_CONTRACT>
<purpose>RFC-0075 probe: primitive operation costs (p50/p95) per platform —
stat, open+fstat+close, readdir, rename, child spawn, fs.watch arming. The
cost-model input for the performance budget: identical measurement on win32
and the POSIX reference.</purpose>
<non-goals><item>No verifier code — research evidence only.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0075: initial</item></CHANGE_SUMMARY>
*/
import { spawnSync } from "node:child_process";
import { closeSync, fstatSync, mkdirSync, openSync, readdirSync, renameSync, statSync, unlinkSync, watch, writeFileSync } from "node:fs";
import path from "node:path";
import { emit, makeResult, timeOp, withTempDir } from "./probe-kit.ts";

const findings = withTempDir((dir) => {
  const f = path.join(dir, "victim.txt");
  writeFileSync(f, "x");
  mkdirSync(path.join(dir, "busy"), { recursive: true });
  for (let i = 0; i < 50; i++) writeFileSync(path.join(dir, "busy", `f${i}.txt`), "y");

  const statCost = timeOp(() => statSync(f), 200);
  const openFstatCloseCost = timeOp(() => {
    const fd = openSync(f, "r");
    fstatSync(fd);
    closeSync(fd);
  }, 200);
  const readdirCost = timeOp(() => readdirSync(path.join(dir, "busy")), 200);
  const renameCost = timeOp(() => {
    renameSync(f, path.join(dir, "tmp-renamed.txt"));
    renameSync(path.join(dir, "tmp-renamed.txt"), f);
  }, 100);
  const createDeleteCost = timeOp(() => {
    const p = path.join(dir, "cd.txt");
    writeFileSync(p, "z");
    unlinkSync(p);
  }, 100);
  const nodeSpawnCost = timeOp(() => {
    spawnSync(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore", timeout: 20_000 });
  }, 30);
  const gitSpawnCost = timeOp(() => {
    spawnSync("git", ["--version"], { stdio: "ignore", timeout: 20_000 });
  }, 30);
  const watchArmCost = timeOp(() => {
    const w = watch(dir, () => {});
    w.close();
  }, 100);

  return {
    statSyncMs: statCost,
    openFstatCloseMs: openFstatCloseCost,
    readdir50EntriesMs: readdirCost,
    renamePairMs: renameCost,
    createDeleteMs: createDeleteCost,
    nodeChildSpawnMs: nodeSpawnCost,
    gitVersionSpawnMs: gitSpawnCost,
    watchArmCloseMs: watchArmCost,
  };
});

emit(makeResult("probe-09-primitive-costs", 1, findings, []));
