/*
<MODULE_CONTRACT>
<purpose>RFC-0097 probes: integration timing coverage (AC-1, AC-2, AC-5).</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0097: coverage/sub-phase/journal probes</item></CHANGE_SUMMARY>
*/

import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { evaluateContentValidators } from "../preflight.ts";
import { git } from "../git.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function governedRepo(): Promise<string> {
  const dir = await initRepo({ prefix: "flow-timing-cov-" });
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

describe("flow.integrate timing coverage (RFC-0097)", () => {
  it("AC-1: a passing integration covers ≥95% of wall time and states unattributedMs", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "timing-cov");
    await writeFile(join(session.worktree!, "candidate.txt"), "candidate\n");
    await gitExec(session.worktree!, ["add", "candidate.txt"]);
    await gitExec(session.worktree!, ["commit", "-m", "add candidate"]);

    const bracketStart = Date.now();
    const data = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
    });
    const bracketElapsedMs = Date.now() - bracketStart;
    expect(data.integrated).toBe(true);
    expect(data.unattributedMs).toBeTypeOf("number");
    const timings = data.phaseTimings ?? [];
    // Independent wall bracket: the ratio covered/(covered+unattributed) is
    // structurally blind to double-counting (inflates both sides) and to a
    // fabricated zero remainder — only an external clock catches either.
    const startupMs = timings.find((t) => t.phase === "startup")?.durationMs ?? 0;
    const coveredMs = timings.reduce(
      (acc, t) => (t.parent === undefined ? acc + t.durationMs : acc),
      0,
    );
    const wallBudgetMs = startupMs + bracketElapsedMs + 500;
    expect(coveredMs).toBeLessThanOrEqual(wallBudgetMs);
    expect(coveredMs + data.unattributedMs!).toBeLessThanOrEqual(wallBudgetMs);
    // the coverage vocabulary exists: startup + resolve-region/dirty segments + measured phases
    const phases = new Set(timings.map((t) => t.phase));
    expect(phases.has("startup")).toBe(true);
    // RFC-0104: resolution work is attributed to named regions; the bare
    // resolve catch-all is gone from every journal entry.
    expect(phases.has("resolve:registry")).toBe(true);
    expect(phases.has("resolve")).toBe(false);
    expect(phases.has("dirty-consult")).toBe(true);
    expect(coverageOf(timings, data.unattributedMs!)).toBeGreaterThanOrEqual(0.95);
  }, 120_000);

  it("AC-2: content validator invocations are sub-phase attributed", async () => {
    const repo = await governedRepo();
    const calls: Array<{ name: string; durationMs: number }> = [];
    const result = await evaluateContentValidators({
      primary: repo,
      branch: "develop",
      io: ambientIo,
      contentInvoke: (async (_name: string) => {
        await new Promise((r) => setTimeout(r, 5));
        return { ok: true } as never;
      }) as never,
      commandNames: new Set(["ecosystem.manifest.validate"]),
      onSubPhase: (name, durationMs) => calls.push({ name, durationMs }),
      runGit: git,
    });
    expect(result.checked).toContain("ecosystem.manifest.validate");
    const sub = calls.find((c) => c.name === "ecosystem.manifest.validate");
    expect(sub).toBeDefined();
    expect(sub!.durationMs).toBeGreaterThanOrEqual(0);
  }, 30_000);
});
