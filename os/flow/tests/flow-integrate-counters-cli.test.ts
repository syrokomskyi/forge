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
