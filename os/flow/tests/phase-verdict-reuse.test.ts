/*
<MODULE_CONTRACT>
<purpose>RFC-0083 exact-input phase verdict reuse tests.</purpose>
<non-goals><item>No general timing-shape coverage — flow-integrate-phase-timings.test.ts owns it.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0083: verdict reuse and exact-input invalidation coverage</item></CHANGE_SUMMARY>
*/

import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function governedRepo(): Promise<string> {
  const dir = await initRepo({ prefix: "flow-verdict-reuse-" });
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

async function installCountingGate(repo: string, log: string, failMarker: string): Promise<void> {
  await mkdir(join(repo, "hooks"), { recursive: true });
  const hook = join(repo, "hooks", "integration-gate.sh");
  await writeFile(
    hook,
    `#!/bin/sh\necho gate >> ${JSON.stringify(log)}\nif [ -f ${JSON.stringify(failMarker)} ]; then\n  echo fixture gate failure >&2\n  exit 7\nfi\nexit 0\n`,
  );
  await chmod(hook, 0o755);
  await gitExec(repo, ["add", "hooks/integration-gate.sh"]);
  const commit = await gitExec(repo, ["commit", "-m", "test: install counting integration gate"]);
  if (commit.exitCode !== 0) throw new Error(`hook commit failed: ${commit.stderr}`);
}

async function installCountingCorrectnessForge(repo: string, log: string, mutationDone: string): Promise<void> {
  const bin = join(repo, "node_modules", ".bin", "forge");
  await writeFile(
    bin,
    `#!/bin/sh\nif [ "$1" = "correctness.gate" ]; then\n  echo correctness >> ${JSON.stringify(log)}\n  if [ ! -f ${JSON.stringify(mutationDone)} ]; then\n    echo post-freeze-mutation > "$PWD/post-freeze-mutation.txt"\n    touch ${JSON.stringify(mutationDone)}\n  fi\n  echo '{"command":"correctness.gate","mode":"warn","status":"pass","bundlePath":null,"violations":[],"weakenings":[],"acceptedWeakening":null}'\n  exit 0\nfi\necho "fake forge: unsupported $*" >&2\nexit 64\n`,
  );
  await chmod(bin, 0o755);
}

async function countLines(path: string): Promise<number> {
  try {
    const content = await readFile(path, "utf8");
    return content.split("\n").filter((line) => line.trim() !== "").length;
  } catch {
    return 0;
  }
}

async function setupRetryableIntegration(prefix: string): Promise<{
  repo: string;
  session: Awaited<ReturnType<typeof openSession>>;
  gateLog: string;
  correctnessLog: string;
  failMarker: string;
  mutationDone: string;
}> {
  const repo = await governedRepo();
  const gateLog = join(repo, "gate-invocations.log");
  const correctnessLog = join(repo, "correctness-invocations.log");
  const failMarker = join(repo, `.${prefix}-fail-gate`);
  const mutationDone = join(repo, `.${prefix}-mutation-done`);
  await installCountingGate(repo, gateLog, failMarker);
  await installCountingCorrectnessForge(repo, correctnessLog, mutationDone);
  const session = await openSession(repo, prefix);
  await commitIn(session.worktree!, "candidate.txt", "candidate\n");
  return { repo, session, gateLog, correctnessLog, failMarker, mutationDone };
}

async function failOnceAfterGates(
  repo: string,
  sessionBranch: string,
  sessionWorktree: string,
  _mutationDone: string,
) {
  const first = await integrateFlowBranch(repo, ambientIo, {
    branch: sessionBranch,
    dryRun: false,
    now: NOW,
  });
  expect(first.integrated).toBe(false);
  expect(first.diagnostics.some((diagnostic) => diagnostic.ruleId === "FLOW-INT-28")).toBe(true);
  await rm(join(sessionWorktree, "post-freeze-mutation.txt"), { force: true });
  return first;
}

describe("flow.integrate phase verdict reuse (RFC-0083)", () => {
  it("reuses repository and correctness pass verdicts on an unchanged retry and reports the reuse", async () => {
    const { repo, session, gateLog, correctnessLog, mutationDone } = await setupRetryableIntegration("unchanged-retry");
    const first = await failOnceAfterGates(repo, session.branch!, session.worktree!, mutationDone);
    expect(await countLines(gateLog)).toBe(1);
    expect(await countLines(correctnessLog)).toBe(1);
    expect(first.phaseTimings?.find((entry) => entry.phase === "repository-gate")?.reused).toBe(false);

    const retry = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
    });

    expect(retry.diagnostics.filter((diagnostic) => diagnostic.severity === "error")).toEqual([]);
    expect(retry.integrated).toBe(true);
    expect(await countLines(gateLog)).toBe(1);
    expect(await countLines(correctnessLog)).toBe(1);
    for (const phase of ["review-evidence-gate", "repository-gate", "correctness-gate"] as const) {
      const entry = retry.phaseTimings!.find((timing) => timing.phase === phase);
      expect(entry, `missing ${phase}`).toBeDefined();
      expect(entry?.outcome).toBe("ok");
      expect(entry?.reused).toBe(true);
      expect(typeof entry?.recordedAt).toBe("string");
    }
    for (const phase of ["rebase", "regeneration", "finalization", "teardown"]) {
      expect(retry.phaseTimings!.filter((entry) => entry.phase === phase).every((entry) => entry.reused !== true)).toBe(true);
    }
  });

  it("re-executes when the frozen session input tuple changes", async () => {
    const { repo, session, gateLog, correctnessLog, mutationDone } = await setupRetryableIntegration("changed-input");
    await failOnceAfterGates(repo, session.branch!, session.worktree!, mutationDone);
    expect(await countLines(gateLog)).toBe(1);
    expect(await countLines(correctnessLog)).toBe(1);

    await commitIn(session.worktree!, "changed.txt", "changed input tuple\n");
    const retry = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
    });

    expect(retry.integrated).toBe(true);
    expect(await countLines(gateLog)).toBe(2);
    expect(await countLines(correctnessLog)).toBe(2);
    expect(retry.phaseTimings!.find((entry) => entry.phase === "repository-gate")?.reused).toBe(false);
    expect(retry.phaseTimings!.find((entry) => entry.phase === "correctness-gate")?.reused).toBe(false);
  });

  it("never persists a failing repository verdict", async () => {
    const { repo, session, gateLog, failMarker, mutationDone } = await setupRetryableIntegration("failing-verdict");
    await writeFile(mutationDone, "correctness mutation disabled for this failing-gate fixture\n");
    await writeFile(failMarker, "fail\n");
    const first = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
    });
    expect(first.diagnostics.some((diagnostic) => diagnostic.ruleId === "FLOW-INT-05")).toBe(true);
    expect(await countLines(gateLog)).toBe(1);

    await rm(failMarker, { force: true });
    const retry = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
    });

    expect(retry.integrated).toBe(true);
    expect(await countLines(gateLog)).toBe(2);
  });

  it("--no-phase-reuse bypasses a stored pass verdict", async () => {
    const { repo, session, gateLog, correctnessLog, mutationDone } = await setupRetryableIntegration("no-reuse");
    await failOnceAfterGates(repo, session.branch!, session.worktree!, mutationDone);
    expect(await countLines(gateLog)).toBe(1);
    expect(await countLines(correctnessLog)).toBe(1);

    const retry = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
      noPhaseReuse: true,
    });

    expect(retry.integrated).toBe(true);
    expect(await countLines(gateLog)).toBe(2);
    expect(await countLines(correctnessLog)).toBe(2);
    expect(retry.phaseTimings!.find((entry) => entry.phase === "repository-gate")?.reused).toBe(false);
    expect(retry.phaseTimings!.find((entry) => entry.phase === "correctness-gate")?.reused).toBe(false);
  });


  it("re-executes the correctness gate when its script identity changes", async () => {
    const { repo, session, gateLog, correctnessLog, mutationDone } = await setupRetryableIntegration("script-changed");
    await failOnceAfterGates(repo, session.branch!, session.worktree!, mutationDone);
    expect(await countLines(gateLog)).toBe(1);
    expect(await countLines(correctnessLog)).toBe(1);

    const bin = join(repo, "node_modules", ".bin", "forge");
    await writeFile(bin, `${await readFile(bin, "utf8")}\n# script identity changed\n`);
    await chmod(bin, 0o755);
    const retry = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
    });

    expect(retry.integrated).toBe(true);
    expect(await countLines(gateLog)).toBe(1);
    expect(await countLines(correctnessLog)).toBe(2);
    expect(retry.phaseTimings!.find((entry) => entry.phase === "repository-gate")?.reused).toBe(true);
    expect(retry.phaseTimings!.find((entry) => entry.phase === "correctness-gate")?.reused).toBe(false);
  });

  it("re-executes when the develop rebase base moves", async () => {
    const { repo, session, gateLog, correctnessLog, mutationDone } = await setupRetryableIntegration("base-moved");
    await failOnceAfterGates(repo, session.branch!, session.worktree!, mutationDone);
    expect(await countLines(gateLog)).toBe(1);
    expect(await countLines(correctnessLog)).toBe(1);

    await writeFile(join(repo, "develop-moved.txt"), "develop moved\n");
    await gitExec(repo, ["add", "develop-moved.txt"]);
    const commit = await gitExec(repo, ["commit", "-m", "advance develop"]);
    if (commit.exitCode !== 0) throw new Error(`develop commit failed: ${commit.stderr}`);
    const retry = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
    });

    expect(retry.integrated).toBe(true);
    expect(await countLines(gateLog)).toBe(2);
    expect(await countLines(correctnessLog)).toBe(2);
    expect(retry.phaseTimings!.find((entry) => entry.phase === "repository-gate")?.reused).toBe(false);
    expect(retry.phaseTimings!.find((entry) => entry.phase === "correctness-gate")?.reused).toBe(false);
  });

});
