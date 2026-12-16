/*
<MODULE_CONTRACT>
<purpose>RFC-0083 integration phase-timing envelope tests.</purpose>
<non-goals><item>No verdict-reuse mutation matrix — phase-verdict-reuse.test.ts owns it.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0083: phase timing envelope coverage</item></CHANGE_SUMMARY>
*/

import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { listGateRuns } from "../../gate-run/record.ts";
import { collectDigest } from "../digest.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { collectFlowStatus } from "../handlers/flow-status.ts";
import { commonGitDir } from "../registry.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const dirs: string[] = [];
const exec = promisify(execFile);
const cli = resolve(dirname(fileURLToPath(import.meta.url)), "../../../bin/cli.ts");

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function governedRepo(): Promise<string> {
  const dir = await initRepo({ prefix: "flow-phase-times-" });
  dirs.push(dir);
  await writeFile(
    join(dir, "forge.yaml"),
    'schema: forge/config@1\nproject:\n  name: fixture\npaths: {}\nbindings:\n  schema: forge/bindings@1\n  commands: {}\n  paths:\n    reviewsDir: docs/reviews\n',
  );
  await gitExec(dir, ["add", "forge.yaml"]);
  await gitExec(dir, ["commit", "-m", "chore: bind review evidence path"]);
  await gitExec(dir, ["branch", "develop", "HEAD"]);
  await gitExec(dir, ["switch", "develop"]);
  return dir;
}

async function openSession(repo: string, slug: string) {
  const data = await openFlowBranch(repo, ambientIo, {
    kind: "session",
    slug,
    brief: null,
    owner: null,
    dryRun: false,
    now: NOW,
  });
  expect(data.diagnostics.filter((diagnostic) => diagnostic.ruleId !== "FLOW-OPEN-02")).toEqual([]);
  dirs.push(data.worktree!);
  return data;
}

async function commitIn(worktree: string, file: string, content: string): Promise<void> {
  await writeFile(join(worktree, file), content);
  await gitExec(worktree, ["add", file]);
  const result = await gitExec(worktree, ["commit", "-m", `add ${file}`]);
  if (result.exitCode !== 0) throw new Error(`commit in ${worktree} failed: ${result.stderr}`);
}

describe("flow.integrate phase timings (RFC-0083)", () => {
  it("records every reached phase with duration, outcome, and non-reused first executions", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "phase-times");
    await commitIn(session.worktree!, "candidate.txt", "candidate\n");

    const data = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
    });

    expect(data.diagnostics.filter((diagnostic) => diagnostic.severity === "error")).toEqual([]);
    expect(data.integrated).toBe(true);
    expect(data.phaseTimings).toBeDefined();
    const phases = new Set(data.phaseTimings!.map((entry) => entry.phase));
    for (const phase of [
      "preflight",
      "rebase",
      "regeneration",
      "review-evidence-gate",
      "repository-gate",
      "correctness-gate",
      "finalization",
      "teardown",
    ]) {
      expect(phases.has(phase), `missing ${phase}`).toBe(true);
    }
    for (const entry of data.phaseTimings!) {
      expect(entry.durationMs).toBeGreaterThanOrEqual(0);
      expect(entry.attempt).toBeGreaterThanOrEqual(0);
      expect(entry.outcome).toBe(entry.disposition === "completed" ? "ok" : "refused");
      expect(entry.reused).not.toBe(true);
    }
  });


  it("persists the same phase timings in the durable gate-run record", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "phase-gate-run");
    await commitIn(session.worktree!, "candidate.txt", "candidate\n");

    const invoked = await exec(process.execPath, [cli, "flow.integrate", "--branch", session.branch!, "--json"], {
      cwd: repo,
      env: { ...process.env, NODE_OPTIONS: "" },
      timeout: 30_000,
    }).catch((error) => ({ stdout: String(error.stdout ?? ""), stderr: String(error.stderr ?? ""), code: error.code }));
    expect(invoked.stderr ?? "").toBe("");
    const envelope = JSON.parse(invoked.stdout.slice(invoked.stdout.indexOf("{"))) as {
      phaseTimings?: Array<Record<string, unknown>>;
      exitCode?: number;
    };
    expect(envelope.exitCode ?? 0).toBe(0);
    expect(envelope.phaseTimings?.length).toBeGreaterThan(0);

    const runs = await listGateRuns(await commonGitDir(ambientIo, repo), ambientIo, { command: "flow.integrate" });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.phaseTimings).toEqual(envelope.phaseTimings);
    expect(runs[0]?.phaseTimings?.every((entry) => entry["outcome"] === "ok")).toBe(true);

    const expectedDominant = [...(runs[0]?.phaseTimings ?? [])].sort((a, b) => b.durationMs - a.durationMs)[0];
    expect(expectedDominant).toBeDefined();
    const status = await collectFlowStatus(repo, ambientIo);
    expect(status.data.lastIntegrate?.runId).toBe(runs[0]?.runId);
    expect(status.data.lastIntegrate?.dominantPhase).toEqual(expectedDominant);
    const digest = await collectDigest(repo, ambientIo, { fetch: false, persist: false });
    expect(digest.lastIntegrate?.runId).toBe(runs[0]?.runId);
    expect(digest.lastIntegrate?.dominantPhase).toEqual(expectedDominant);
  }, 45_000);

});
