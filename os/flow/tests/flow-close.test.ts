/*
<MODULE_CONTRACT>
<purpose>RFC-0055 probes — flow.close --prepare emits the machine-readable close
plan and freezes the session (AC-1); --apply against a changed session refuses
before mutation (AC-2); work-class dirty requires explicit disposition (AC-3);
failure leaves resumable frozen/blocked state (AC-4).</purpose>
<non-goals><item>Review-evidence close enforcement (RFC-0081 AC-5) lives in flow-close-review-evidence.test.ts.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0055: close orchestration probes</item></CHANGE_SUMMARY>
*/

import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { closeFlowBranch } from "../handlers/flow-close.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { readLifecycle } from "../session-lifecycle.ts";
import { commonGitDir } from "../registry.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function governedRepo(): Promise<string> {
  const repo = await initRepo({ prefix: "flow-close-" });
  dirs.push(repo);
  await writeFile(
    join(repo, "forge.yaml"),
    'schema: forge/config@1\nproject:\n  name: fixture\npaths: {}\nbindings:\n  schema: forge/bindings@1\n  commands: {}\n  paths:\n    reviewsDir: docs/reviews\n',
  );
  await gitExec(repo, ["add", "forge.yaml"]);
  await gitExec(repo, ["commit", "-m", "governed fixture"]);
  await gitExec(repo, ["branch", "develop", "HEAD"]);
  await gitExec(repo, ["switch", "develop"]);
  return repo;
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
  expect(data.opened).toBe(true);
  dirs.push(data.worktree!);
  return data;
}

describe("RFC-0055 AC-1 close plan", () => {
  it("--prepare emits the machine-readable plan and freezes the session", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "close-prepare");
    await writeFile(join(session.worktree!, "feature.txt"), "x\n");
    await gitExec(session.worktree!, ["add", "feature.txt"]);
    await gitExec(session.worktree!, ["commit", "-m", "add feature"]);

    const result = await closeFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      phase: "prepare",
    });
    expect(result.diagnostics.filter((d) => d.severity === "error"), JSON.stringify(result.diagnostics)).toEqual([]);
    expect(result.plan).toBeDefined();
    expect(result.plan!.branch).toBe(session.branch);
    expect(result.plan!.state).toBe("frozen-for-close");
    expect(Array.isArray(result.plan!.dirtyInventory)).toBe(true);
    expect(Array.isArray(result.plan!.evidenceRequirements)).toBe(true);
    expect(result.plan!.integrationPrediction).toBeDefined();
    expect((result.plan!.integrationPrediction as { gates: unknown[] }).gates.length).toBeGreaterThan(0);
    expect(result.plan!.teardownPrediction.exists).toBe(true);

    const common = await commonGitDir(ambientIo, repo);
    const record = await readLifecycle(ambientIo, common, session.branch!);
    expect(record!.state).toBe("frozen-for-close");
    expect(record!.manifest).toBeDefined();
    expect(record!.manifest!.headSha).toMatch(/^[0-9a-f]{40}$/);
  }, 30_000);
});

describe("RFC-0055 AC-2 changed session refuses before mutation", () => {
  it("--apply after a post-freeze mutation refuses SESSION-CLOSE-01", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "close-changed");
    await writeFile(join(session.worktree!, "feature.txt"), "x\n");
    await gitExec(session.worktree!, ["add", "feature.txt"]);
    await gitExec(session.worktree!, ["commit", "-m", "add feature"]);
    await closeFlowBranch(repo, ambientIo, { branch: session.branch!, phase: "prepare" });

    // mutate the session after the freeze
    await writeFile(join(session.worktree!, "late-change.txt"), "mutation\n");

    const result = await closeFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      phase: "apply",
      leaveDirty: true,
    });
    expect(result.integrated).not.toBe(true);
    const refusal = result.diagnostics.find((d) => d.ruleId === "SESSION-CLOSE-01");
    expect(refusal, JSON.stringify(result.diagnostics)).toBeDefined();
    expect(refusal!.message).toContain("session-changed-after-freeze");
  }, 30_000);
});

describe("RFC-0055 AC-3 work-class dirty disposition", () => {
  it("--apply refuses work-class dirty without an explicit disposition", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "close-dirty");
    await writeFile(join(session.worktree!, "feature.txt"), "x\n");
    await gitExec(session.worktree!, ["add", "feature.txt"]);
    await gitExec(session.worktree!, ["commit", "-m", "add feature"]);
    // freeze with the dirty file already present so the manifest records it
    await writeFile(join(session.worktree!, "dirty-work.txt"), "dirty\n");
    await closeFlowBranch(repo, ambientIo, { branch: session.branch!, phase: "prepare" });

    const result = await closeFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      phase: "apply",
    });
    expect(result.integrated).not.toBe(true);
    const refusal = result.diagnostics.find((d) => d.ruleId === "FLOW-CLOSE-04");
    expect(refusal, JSON.stringify(result.diagnostics)).toBeDefined();
    expect(refusal!.message).toContain("dirty-work.txt");
    expect(refusal!.fixHint ?? "").toContain("leave-dirty");
  }, 30_000);
});

describe("RFC-0055 AC-4 resumable state after failure", () => {
  it("a failed apply leaves the session in an explicit non-terminal state", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "close-resumable");
    await writeFile(join(session.worktree!, "feature.txt"), "x\n");
    await gitExec(session.worktree!, ["add", "feature.txt"]);
    await gitExec(session.worktree!, ["commit", "-m", "add feature"]);
    await closeFlowBranch(repo, ambientIo, { branch: session.branch!, phase: "prepare" });

    // apply with no evidence gaps — integration runs the canonical machinery;
    // in this fixture no integration gate exists, so refusal paths surface.
    const result = await closeFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      phase: "apply",
    });
    const common = await commonGitDir(ambientIo, repo);
    const record = await readLifecycle(ambientIo, common, session.branch!);
    expect(record).not.toBeNull();
    if (result.integrated === true) {
      expect(record!.state).toBe("integrated");
    } else {
      // failure leaves frozen/blocked/integrating — never a silent active reset
      expect(["frozen-for-close", "blocked", "ready-to-integrate", "integrating"]).toContain(record!.state);
    }
  }, 60_000);
});
