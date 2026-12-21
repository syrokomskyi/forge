/*
<MODULE_CONTRACT><purpose>Check observed rule counters through the actual CLI across integration retry and worktree removal.</purpose><non-goals><item>No claim of pass coverage for unevaluated rules.</item></non-goals></MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0415: real CLI counter and cleanup regression.</item></CHANGE_SUMMARY>
*/
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { ambientIo } from "../../../src/utils/io.ts";
import { listGateRuns } from "../../gate-run/record.ts";
import { commonGitDir } from "../registry.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const exec = promisify(execFile);
const cli = resolve(dirname(fileURLToPath(import.meta.url)), "../../../bin/cli.ts");
it("retains teardown refusal counters after a successful cleanup retry", async () => {
  const repo = await initRepo({prefix: "flow-counters-cli-"});
  let wt = "";
  try {
    await writeFile(join(repo, "forge.yaml"), 'schema: "forge/workspace@1"\n');
    await mkdir(join(repo, "hooks"), {recursive: true});
    const hook = join(repo, "hooks/worktree-teardown.sh");
    await writeFile(hook, '#!/bin/sh\ntest -f "$FLOW_PRIMARY/.teardown-once" || (touch "$FLOW_PRIMARY/.teardown-once"; exit 1)\n', {mode: 0o755});
    await gitExec(repo, ["branch", "develop", "HEAD"]); await gitExec(repo, ["switch", "develop"]);
    const opened = await openFlowBranch(repo, ambientIo, {kind: "session", slug: "counter-cli", owner: null, brief: null, dryRun: false});
    wt = opened.worktree!;
    await writeFile(join(wt, "candidate.txt"), "candidate\n");
    await gitExec(wt, ["add", "candidate.txt"]); await gitExec(wt, ["commit", "-m", "add candidate"]);
    const invoke = async () => exec(process.execPath, [cli, "flow.integrate", "--branch", opened.branch!, "--json"], {cwd: wt, env: {...process.env, NODE_OPTIONS: ""}, timeout: 30000}).catch((error) => ({stdout: String(error.stdout ?? ""), stderr: String(error.stderr ?? ""), code: error.code}));
    const first = await invoke();
    expect(first.stdout).toContain("FLOW-INT-04");
    const journal = join(repo, "docs/.index/checks/counters.jsonl");
    expect(await readFile(journal, "utf8")).toContain('"ruleId":"flow/FLOW-INT-04"');
    const second = await invoke();
    expect(second.stdout).toContain('"cleanedUp": true');
    expect(await ambientIo.exists(wt)).toBe(false);
    expect(await readFile(journal, "utf8")).toContain('"ruleId":"flow/FLOW-INT-04"');
    const runs = await listGateRuns(await commonGitDir(ambientIo, repo), ambientIo, {command: "flow.integrate"});
    expect(runs.map((run) => run.status).sort()).toEqual(["failed", "succeeded"]);
    expect(runs.every((run) => run.endedAt !== undefined)).toBe(true);
  } finally { if (wt) await rmrfSettled(wt); await rmrfSettled(repo); }
}, 90000);

it("merge restores a TRACKED worktree journal to HEAD — deletion must not become git dirt", async () => {
  // F-0064 class, deterministic shape: a tracked counters journal carrying fresh
  // verdict lines is merged into the primary, and the worktree must scan CLEAN for
  // the path afterwards — pre-fix the plain deletion itself read as ` D` dirt and
  // `git worktree remove` refused (FLOW-INT-04), however the lines got there.
  const primary = await initRepo({prefix: "counters-merge-primary-"});
  let wt = "";
  try {
    await mkdir(join(primary, "docs/.index/checks"), {recursive: true});
    await writeFile(join(primary, "docs/.index/checks/counters.jsonl"), '{"ruleId":"flow/FLOW-INT-00","at":"t0"}\n');
    // Plumbing, never porcelain: the fixture guard governs governance surfaces and
    // refuses a direct commit carrying docs/.index — the tracked-journal precondition
    // is minted below the hooks, the way flow-fix tests mint untagged states.
    // The fixture gitignores the checks root — the tracked precondition is minted
    // with the same -f the durable-carryover fixture uses for its own forced paths.
    const staged = await gitExec(primary, ["add", "-f", "docs/.index/checks/counters.jsonl"]);
    if (staged.exitCode !== 0) throw new Error(`add failed: ${staged.stderr} ${staged.stdout}`);
    const tree = await gitExec(primary, ["write-tree"]);
    const base = await gitExec(primary, ["rev-parse", "HEAD"]);
    const commit = await gitExec(primary, ["commit-tree", String(tree.stdout).trim(), "-p", String(base.stdout).trim(), "-m", "track the counters journal"]);
    if (commit.exitCode !== 0) throw new Error(`commit-tree failed: ${commit.stderr}`);
    await gitExec(primary, ["update-ref", "HEAD", String(commit.stdout).trim()]);
    const lsFiles = await gitExec(primary, ["ls-files"]);
    if (!String(lsFiles.stdout).includes("counters.jsonl")) throw new Error(`not tracked: ${lsFiles.stdout}`);
    await gitExec(primary, ["branch", "develop", "HEAD"]);
    const wtPath = join(primary, "..", "counters-merge-wt");
    const added = await gitExec(primary, ["worktree", "add", "-b", "session-proof", wtPath, "HEAD"]);
    if (added.exitCode !== 0) throw new Error(`worktree add failed: ${added.stderr}`);
    wt = wtPath;
    // The session's verdict lines land in the WORKTREE copy — tracked, now modified.
    const { appendFile } = await import("node:fs/promises");
    await appendFile(join(wt, "docs/.index/checks/counters.jsonl"), '{"ruleId":"flow/FLOW-INT-04","at":"t1"}\n');
    const { mergeCountersJournal } = await import("../teardown-carryover.ts");
    const result = await mergeCountersJournal(wt, primary, ambientIo);
    expect(result.merged).toBe(true);
    // The lines carried into the primary, once, both generations present.
    const carried = await readFile(join(primary, "docs/.index/checks/counters.jsonl"), "utf8");
    expect(carried).toContain('"ruleId":"flow/FLOW-INT-00"');
    expect(carried).toContain('"ruleId":"flow/FLOW-INT-04"');
    // The verdict of the fix: git sees NO dirt at the path — the restored copy rests
    // at HEAD, so nothing blocks the worktree removal that follows.
    const status = await gitExec(wt, ["status", "--porcelain"]);
    expect(String(status.stdout).trim()).toBe("");
    // And the removal the teardown is preparing for actually succeeds.
    await gitExec(primary, ["worktree", "remove", wt]);
    expect(await ambientIo.exists(wt)).toBe(false);
    wt = "";
  } finally { if (wt) await rmrfSettled(wt); await rmrfSettled(primary); await rmrfSettled(join(primary, "..", "counters-merge-wt")); }
}, 90000);
