/*
<MODULE_CONTRACT>
<purpose>RFC-0097 probes: journal timing payloads (AC-5).</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0097: journal timing probes</item></CHANGE_SUMMARY>
*/

import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { readJournal, commonGitDir } from "../registry.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function governedRepo(): Promise<string> {
  const dir = await initRepo({ prefix: "flow-timing-journal-" });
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
  dirs.push(data.worktree!);
  return data;
}

const coverageOf = (timings: Array<{ durationMs: number; parent?: string }>, unattributedMs: number): number => {
  const covered = timings.reduce((acc, t) => (t.parent === undefined ? acc + t.durationMs : acc), 0);
  return covered / (covered + unattributedMs);
};

describe("flow.integrate journal timing payloads (RFC-0097)", () => {
  it("AC-5: integrate and integrate-refusal journal events carry phaseTimings and unattributedMs", async () => {
    const repo = await governedRepo();
    const common = await commonGitDir(ambientIo, repo);
    // passing integration first
    const session = await openSession(repo, "timing-journal");
    await writeFile(join(session.worktree!, "candidate.txt"), "candidate\n");
    await gitExec(session.worktree!, ["add", "candidate.txt"]);
    await gitExec(session.worktree!, ["commit", "-m", "add candidate"]);
    const ok = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
    });
    expect(ok.integrated).toBe(true);
    const journal = await readJournal(ambientIo, common);
    const integrateEvent = journal.find((e) => e.event === "integrate" && e.branch === session.branch);
    expect(integrateEvent?.phaseTimings?.length).toBeGreaterThan(0);
    expect(integrateEvent?.unattributedMs).toBeTypeOf("number");

    // refused integration: dirty session worktree → FLOW-INT-01
    const dirty = await openSession(repo, "timing-refusal");
    await writeFile(join(dirty.worktree!, "committed.txt"), "committed\n");
    await gitExec(dirty.worktree!, ["add", "committed.txt"]);
    await gitExec(dirty.worktree!, ["commit", "-m", "add committed"]);
    await writeFile(join(dirty.worktree!, "dirty.txt"), "uncommitted\n");
    await gitExec(dirty.worktree!, ["add", "dirty.txt"]);
    const refused = await integrateFlowBranch(repo, ambientIo, {
      branch: dirty.branch!,
      dryRun: false,
      now: NOW,
    });
    expect(refused.integrated).toBe(false);
    const journal2 = await readJournal(ambientIo, common);
    const refusalEvent = journal2.find((e) => e.event === "integrate-refusal" && e.branch === dirty.branch);
    expect(refusalEvent?.phaseTimings?.length).toBeGreaterThan(0);
    expect(refusalEvent?.unattributedMs).toBeTypeOf("number");
    // refusal-path coverage holds as well
    expect(coverageOf(refusalEvent!.phaseTimings!, refusalEvent!.unattributedMs!)).toBeGreaterThanOrEqual(0.95);
  }, 120_000);
});
