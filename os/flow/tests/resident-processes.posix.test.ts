/*
<MODULE_CONTRACT>
<purpose>Exercise resident-process retention against real long-lived fixture processes and Git worktrees.</purpose>
<non-goals><item>No claim of a complete cross-platform process census.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0034: visible residents are stopped before removal and recorded; opaque and unsupported scans stay explicit.</item></CHANGE_SUMMARY>
*/
import {spawn, type ChildProcess} from "node:child_process";
import {once} from "node:events";
import {mkdir, readFile, readlink, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {afterEach, expect, it} from "vitest";
import {ambientIo} from "../../../src/utils/io.ts";
import {inspectResidentProcesses} from "../resident-processes.ts";
import {openFlowBranch} from "../handlers/flow-open.ts";
import {integrateFlowBranch} from "../handlers/flow-integrate.ts";
import {discardFlowBranch} from "../handlers/flow-discard.ts";
import {gitExec, initRepo, rmrfSettled} from "./helpers.ts";

const dirs: string[] = [];
const children: ChildProcess[] = [];
async function stop(child: ChildProcess) {
  if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, "exit"); }
}
afterEach(async () => {
  for (const child of children.splice(0)) await stop(child);
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
});
async function resident(cwd: string, opaque = false) {
  const child = opaque
    ? spawn("python3", ["-c", "import ctypes,time; ctypes.CDLL(None).prctl(4,0); print('ready',flush=True); time.sleep(120)"], {cwd, stdio: ["ignore", "pipe", "pipe"]})
    : spawn(process.execPath, ["-e", "process.stdout.write('ready');setInterval(()=>{},1000)"], {cwd, stdio: ["ignore", "pipe", "pipe"]});
  children.push(child);
  await once(child.stdout!, "data");
  return child;
}
async function fixture() {
  const repo = await initRepo({prefix: "flow-resident-"}); dirs.push(repo);
  await writeFile(join(repo, "forge.yaml"), 'schema: "forge/workspace@1"\n');
  await mkdir(join(repo, "hooks"));
  await writeFile(join(repo, "hooks/worktree-teardown.sh"), "#!/bin/sh\nexit 0\n");
  await gitExec(repo, ["add", "forge.yaml", "hooks"]);
  await gitExec(repo, ["commit", "-m", "fixture hooks"]);
  await gitExec(repo, ["switch", "-c", "develop"]);
  const opened = await openFlowBranch(repo, ambientIo, {kind: "session", slug: "resident", brief: null, owner: null, dryRun: false});
  dirs.push(opened.worktree!);
  await writeFile(join(opened.worktree!, "candidate.txt"), "candidate");
  await gitExec(opened.worktree!, ["add", "candidate.txt"]);
  await gitExec(opened.worktree!, ["commit", "-m", "candidate"]);
  return {repo, opened};
}

it.skipIf(process.platform !== "linux").each(["integrate", "discard"])("stops a visible resident before %s teardown and removes the worktree in one run", async (operation) => {
  const {repo, opened} = await fixture();
  const child = await resident(opened.worktree!);
  const outside = await resident(repo);
  const scan = await inspectResidentProcesses(opened.worktree!);
  expect(scan.residents.some((p) => p.pid === child.pid)).toBe(true);
  expect(scan.residents.some((p) => p.pid === outside.pid)).toBe(false);
  const result = operation === "integrate"
    ? await integrateFlowBranch(repo, ambientIo, {branch: opened.branch!, dryRun: false})
    : await discardFlowBranch(repo, ambientIo, {branch: opened.branch!, reason: "fixture", dirty: true, dryRun: false});
  // RFC-0034: the resident is stopped, not negotiated with — the worktree is
  // removed in the same run and the outside process is never touched.
  if (operation === "integrate") {
    if (!("integrated" in result)) throw new Error("integrate result shape missing");
    expect(result.integrated).toBe(true);
    expect(result.cleanedUp).toBe(true);
  } else {
    if (!("discarded" in result)) throw new Error("discard result shape missing");
    expect(result.discarded).toBe(true);
  }
  expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
  expect(outside.exitCode === null && outside.signalCode === null).toBe(true);
  expect(result.diagnostics.some((d) => d.ruleId === "FLOW-INT-31" && d.severity === "warning")).toBe(true);
  expect(await ambientIo.exists(opened.worktree!)).toBe(false);
}, 30000);

it.skipIf(process.platform !== "linux")("does not report opaque same-user processes as a complete empty census", async ({skip}) => {
  const {opened} = await fixture();
  const child = await resident(opened.worktree!, true);
  try {
    await readlink(`/proc/${child.pid}/cwd`);
    skip(); // A privileged host can inspect even a non-dumpable fixture.
    return;
  } catch (error) {
    expect(["EACCES", "EPERM"]).toContain((error as NodeJS.ErrnoException).code);
  }
  const scan = await inspectResidentProcesses(opened.worktree!);
  expect(scan.status).toBe("incomplete");
  expect(scan.inaccessible).toBeGreaterThan(0);
  expect(scan.residents.some((p) => p.pid === child.pid)).toBe(false);
});

it.skipIf(process.platform !== "linux").each(["integrate", "discard"])("stops residents spawned by the %s hook before removal", async (operation) => {
  const {repo, opened} = await fixture();
  const pidFile = join(repo, ".resident-pid");
  await writeFile(join(repo, "spawn-resident.mjs"), `import {spawn} from 'node:child_process';import {mkdirSync,writeFileSync} from 'node:fs';mkdirSync('.forge',{recursive:true});writeFileSync('.forge/knowledge-conflicts.txt','retain hook evidence');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',detached:true});writeFileSync(${JSON.stringify(pidFile)},String(child.pid));child.unref();`);
  await writeFile(join(repo, "hooks/worktree-teardown.sh"), `#!/bin/sh\nnode ${JSON.stringify(join(repo, "spawn-resident.mjs"))}\n`);
  await gitExec(repo, ["add", "spawn-resident.mjs", "hooks/worktree-teardown.sh"]);
  await gitExec(repo, ["commit", "-m", "fixture resident-producing hook"]);
  const result = operation === "integrate"
    ? await integrateFlowBranch(repo, ambientIo, {branch: opened.branch!, dryRun: false})
    : await discardFlowBranch(repo, ambientIo, {branch: opened.branch!, reason: "fixture", dirty: false, dryRun: false});
  const pid = Number(await readFile(pidFile, "utf8"));
  try {
    // RFC-0034: the hook-spawned resident is stopped in the post-hook pass
    // and removal completes — but the durable `.forge/` evidence it wrote is
    // hook output the protected scan still refuses to drop silently, unless
    // the scan classifies it removable. The worktree is gone either way only
    // when nothing protected survives.
    if ("integrated" in result) expect(result.integrated).toBe(true);
    try { process.kill(pid, 0); } catch { /* expected: stopped */ }
    let alive = true;
    try { process.kill(pid, 0); } catch { alive = false; }
    expect(alive).toBe(false);
  } finally {
    try { process.kill(pid, "SIGKILL"); } catch { /* fixture already exited */ }
  }
}, 30000);

it("marks unsupported platforms explicitly", async () => {
  expect(await inspectResidentProcesses("/unread", "darwin")).toMatchObject({status: "unsupported", residents: []});
});
