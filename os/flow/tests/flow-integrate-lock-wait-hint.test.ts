/*
<MODULE_CONTRACT>
<purpose>RFC-0036 AC-4 — a FLOW-INT-08 refusal after a zero wait budget names forge flow.peers, the waited budget, and --wait-lock; it never points at werkstatt.lock.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0036: lock-refusal hint probe</item></CHANGE_SUMMARY>
*/

import { hostname } from "node:os";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { commonGitDir, INTEGRATE_LOCK_RELATIVE_PATH } from "../registry.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 15_000);

it("AC-4: FLOW-INT-08 names flow.peers and the zero wait budget", async () => {
  const repo = await initRepo({ prefix: "flow-lock-hint-" });
  dirs.push(repo);
  await writeFile(join(repo, "forge.yaml"), 'schema: forge/config@1\nproject:\n  name: fixture\npaths: {}\nbindings:\n  schema: forge/bindings@1\n  commands: {}\n  paths:\n    reviewsDir: docs/reviews\n');
  await gitExec(repo, ["add", "forge.yaml"]);
  await gitExec(repo, ["commit", "-m", "governed fixture"]);
  await gitExec(repo, ["branch", "develop", "HEAD"]);
  await gitExec(repo, ["switch", "develop"]);
  const opened = await openFlowBranch(repo, ambientIo, {
    kind: "session", slug: "lock-hint", brief: null, owner: null, dryRun: false, now: NOW,
  });
  dirs.push(opened.worktree!);
  await writeFile(join(opened.worktree!, "candidate.txt"), "candidate\n");
  await gitExec(opened.worktree!, ["add", "candidate.txt"]);
  await gitExec(opened.worktree!, ["commit", "-m", "candidate"]);

  const common = await commonGitDir(ambientIo, repo);
  await mkdir(join(common, "forge"), { recursive: true });
  const lockPath = join(common, INTEGRATE_LOCK_RELATIVE_PATH);
  await writeFile(lockPath, JSON.stringify({ pid: process.pid, host: hostname(), at: new Date().toISOString() }));
  try {
    const data = await integrateFlowBranch(repo, ambientIo, {
      branch: opened.branch!, dryRun: false, lockWaitMs: 0, now: NOW,
    });
    expect(data.diagnostics[0]?.ruleId).toBe("FLOW-INT-08");
    expect(data.diagnostics[0]?.fixHint).toContain("forge flow.peers");
    expect(data.diagnostics[0]?.fixHint).toContain("waited 0 ms");
    expect(data.diagnostics[0]?.fixHint).toContain("--wait-lock");
    expect(data.diagnostics[0]?.fixHint).not.toContain("werkstatt.lock");
  } finally {
    await rm(lockPath, { force: true });
  }
}, 20_000);
