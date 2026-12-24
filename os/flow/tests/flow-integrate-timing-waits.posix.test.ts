/*
<MODULE_CONTRACT>
<purpose>RFC-0097 probes: wait-phase attribution — lock-wait and foreign-wait carry waitedFor/budgetMs/endedBy (AC-3, AC-4).</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0097: wait-phase probes</item></CHANGE_SUMMARY>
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
}, 20_000);

async function governedRepo(): Promise<string> {
  const dir = await initRepo({ prefix: "flow-timing-waits-" });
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

async function committedSession(repo: string, slug: string) {
  const session = await openSession(repo, slug);
  await writeFile(join(session.worktree!, "candidate.txt"), "candidate\n");
  await gitExec(session.worktree!, ["add", "candidate.txt"]);
  await gitExec(session.worktree!, ["commit", "-m", "add candidate"]);
  return session;
}

describe("flow.integrate wait-phase attribution (RFC-0097)", () => {
  it("AC-3: a contended lock acquisition is a lock-wait phase naming holder, budget, and cleared outcome", async () => {
    const repo = await governedRepo();
    const session = await committedSession(repo, "lock-cleared");
    const common = await commonGitDir(ambientIo, repo);
    await mkdir(join(common, "forge"), { recursive: true });
    const lockPath = join(common, INTEGRATE_LOCK_RELATIVE_PATH);
    await writeFile(
      lockPath,
      JSON.stringify({ pid: process.pid, host: hostname(), at: new Date().toISOString() }),
    );
    // Release the foreign hold shortly after the wait begins — the poll
    // interval is sub-second, so 2.5s is comfortably inside the 10s budget
    // yet comfortably past the first contended acquisition attempts.
    const clearer = (async () => {
      await new Promise((r) => setTimeout(r, 2500));
      await rm(lockPath, { force: true });
    })();
    try {
      const data = await integrateFlowBranch(repo, ambientIo, {
        branch: session.branch!,
        dryRun: false,
        lockWaitMs: 10_000,
        now: NOW,
      });
      await clearer;
      const wait = (data.phaseTimings ?? []).find((t) => t.phase === "lock-wait");
      expect(wait).toBeDefined();
      expect(wait!.endedBy).toBe("cleared");
      expect(wait!.budgetMs).toBe(10_000);
      expect(wait!.waitedFor).toContain(`pid ${process.pid}`);
      expect(wait!.durationMs).toBeGreaterThan(0);
    } finally {
      await rm(lockPath, { force: true });
    }
  }, 40_000);

  it("AC-4: a lock wait exhausting its budget refuses FLOW-INT-08 with endedBy budget", async () => {
    const repo = await governedRepo();
    const session = await committedSession(repo, "lock-budget");
    const common = await commonGitDir(ambientIo, repo);
    await mkdir(join(common, "forge"), { recursive: true });
    const lockPath = join(common, INTEGRATE_LOCK_RELATIVE_PATH);
    await writeFile(
      lockPath,
      JSON.stringify({ pid: process.pid, host: hostname(), at: new Date().toISOString() }),
    );
    try {
      const data = await integrateFlowBranch(repo, ambientIo, {
        branch: session.branch!,
        dryRun: false,
        lockWaitMs: 1500,
        now: NOW,
      });
      expect(data.integrated).toBe(false);
      expect(data.diagnostics[0]?.ruleId).toBe("FLOW-INT-08");
      const wait = (data.phaseTimings ?? []).find((t) => t.phase === "lock-wait");
      expect(wait).toBeDefined();
      expect(wait!.endedBy).toBe("budget");
      expect(wait!.budgetMs).toBe(1500);
      expect(wait!.waitedFor).toContain(`pid ${process.pid}`);
      expect(wait!.durationMs).toBeGreaterThanOrEqual(1000);
    } finally {
      await rm(lockPath, { force: true });
    }
  }, 30_000);

  it("AC-4: a foreign-held primary past the wait budget is a foreign-wait phase ended by budget", async () => {
    const repo = await governedRepo();
    const session = await committedSession(repo, "foreign-budget");
    const { claimOp, releaseOp } = await import("../ops-registry.ts");
    await commitIn(repo, "claimed.txt", "base");
    await claimOp(repo, ambientIo, {
      opId: "ship-001",
      command: "leitstand.ship",
      workspaceRoot: repo,
      paths: ["claimed.txt"],
    });
    await writeFile(join(repo, "claimed.txt"), "dirty-in-flight");
    try {
      const data = await integrateFlowBranch(repo, ambientIo, {
        branch: session.branch!,
        dryRun: false,
        now: NOW,
        waitForeignSeconds: 8,
      });
      expect(data.integrated).toBe(false);
      const refusal = data.diagnostics.find((d) => d.ruleId === "FLOW-INT-03");
      expect(refusal).toBeDefined();
      // AC-4: the refusal names the waited duration, not only the holder.
      expect(refusal?.fixHint).toContain("waited");
      expect(refusal?.fixHint).toContain("foreign budget");
      const wait = (data.phaseTimings ?? []).find((t) => t.phase === "foreign-wait");
      expect(wait).toBeDefined();
      expect(wait!.endedBy).toBe("budget");
      expect(wait!.budgetMs).toBe(8000);
      expect(wait!.waitedFor).toContain("leitstand.ship");
      expect(wait!.parent).toBe("preflight");
    } finally {
      await releaseOp(repo, ambientIo, "ship-001").catch(() => {});
      await gitExec(repo, ["checkout", "--", "claimed.txt"]).catch(() => {});
    }
  }, 30_000);

  it("AC-3: foreign-held primary dirt clearing mid-wait is a foreign-wait phase ended by cleared", async () => {
    const repo = await governedRepo();
    const session = await committedSession(repo, "foreign-cleared");
    const { claimOp, releaseOp } = await import("../ops-registry.ts");
    await commitIn(repo, "claimed.txt", "base");
    await claimOp(repo, ambientIo, {
      opId: "ship-002",
      command: "leitstand.ship",
      workspaceRoot: repo,
      paths: ["claimed.txt"],
    });
    await writeFile(join(repo, "claimed.txt"), "dirty-in-flight");

    let foreignWaitObserved!: () => void;
    const foreignWait = new Promise<void>((resolve) => {
      foreignWaitObserved = resolve;
    });
    const clearer = (async () => {
      await foreignWait;
      await writeFile(join(repo, "claimed.txt"), "committed-away");
      await gitExec(repo, ["add", "claimed.txt"]);
      await gitExec(repo, ["commit", "-m", "foreign op lands its write"]);
      await releaseOp(repo, ambientIo, "ship-002");
    })();

    const data = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
      waitForeignSeconds: 8,
      onProgress: (message) => {
        if (message.includes("primary held by foreign op(s)")) foreignWaitObserved();
      },
    });
    await clearer;
    expect(data.integrated).toBe(true);
    const wait = (data.phaseTimings ?? []).find((t) => t.phase === "foreign-wait");
    expect(wait).toBeDefined();
    expect(wait!.endedBy).toBe("cleared");
    expect(wait!.waitedFor).toContain("leitstand.ship");
    expect(wait!.durationMs).toBeGreaterThan(0);
  }, 40_000);
});

async function commitIn(repo: string, file: string, content: string): Promise<void> {
  await writeFile(join(repo, file), content);
  await gitExec(repo, ["add", file]);
  const result = await gitExec(repo, ["commit", "-m", `add ${file}`]);
  if (result.exitCode !== 0) throw new Error(`commit in ${repo} failed: ${result.stderr}`);
}
