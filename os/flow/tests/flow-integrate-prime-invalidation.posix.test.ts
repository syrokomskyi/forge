/*
<MODULE_CONTRACT>
<purpose>RFC-0095 priming invalidation tests — AC-3 (develop moved / branch behind / dirty tree skips persist nothing) and AC-4 (tip or fingerprint movement between prime and real run re-executes every phase).</purpose>
<non-goals><item>No positive-path priming coverage — flow-integrate-prime.posix.test.ts owns AC-1/AC-2/AC-5.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0095: priming invalidation probes AC-3/AC-4</item></CHANGE_SUMMARY>
*/

import { chmod, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-24T12:00:00Z");
const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function governedRepo(): Promise<string> {
  const dir = await initRepo({ prefix: "flow-prime-inv-" });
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

async function installCountingGate(repo: string, log: string): Promise<void> {
  await mkdir(join(repo, "hooks"), { recursive: true });
  const hook = join(repo, "hooks", "integration-gate.sh");
  await writeFile(hook, `#!/bin/sh\necho gate >> ${JSON.stringify(log)}\nexit 0\n`);
  await chmod(hook, 0o755);
  await gitExec(repo, ["add", "hooks/integration-gate.sh"]);
  const commit = await gitExec(repo, ["commit", "-m", "test: install counting integration gate"]);
  if (commit.exitCode !== 0) throw new Error(`hook commit failed: ${commit.stderr}`);
}

async function installCountingCorrectnessForge(repo: string, log: string): Promise<void> {
  const bin = join(repo, "node_modules", ".bin", "forge");
  await writeFile(
    bin,
    `#!/bin/sh\nif [ "$1" = "correctness.gate" ]; then\n  case " $* " in\n    *" --static "*) ;;\n    *) echo correctness >> ${JSON.stringify(log)} ;;\n  esac\n  echo '{"command":"correctness.gate","mode":"warn","status":"pass","bundlePath":null,"violations":[],"weakenings":[],"acceptedWeakening":null}'\n  exit 0\nfi\necho "fake forge: unsupported $*" >&2\nexit 64\n`,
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

async function verdictFiles(repo: string): Promise<string[]> {
  const store = join(repo, ".git", "forge", "phase-verdicts");
  try {
    return (await readdir(store)).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return [];
  }
}

async function setupPrimeableIntegration(prefix: string): Promise<{
  repo: string;
  session: Awaited<ReturnType<typeof openSession>>;
  gateLog: string;
  correctnessLog: string;
}> {
  const repo = await governedRepo();
  const gateLog = join(repo, "gate-invocations.log");
  const correctnessLog = join(repo, "correctness-invocations.log");
  await installCountingGate(repo, gateLog);
  await installCountingCorrectnessForge(repo, correctnessLog);
  const session = await openSession(repo, prefix);
  await commitIn(session.worktree!, "candidate.txt", "candidate\n");
  return { repo, session, gateLog, correctnessLog };
}

describe("flow.integrate --dry-run --prime invalidation (RFC-0095)", () => {
  it("AC-3a: develop moved beyond the branch — priming skips and persists nothing", async () => {
    const { repo, session, gateLog, correctnessLog } = await setupPrimeableIntegration("ac3-devmoved");
    // Advance develop beyond the point the session branched from.
    await writeFile(join(repo, "develop-moved.txt"), "develop moved\n");
    await gitExec(repo, ["add", "develop-moved.txt"]);
    const commit = await gitExec(repo, ["commit", "-m", "advance develop"]);
    if (commit.exitCode !== 0) throw new Error(`develop commit failed: ${commit.stderr}`);

    const dryRun = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: NOW,
    });

    expect(dryRun.prime?.status).toBe("skipped");
    expect(dryRun.prime?.reason).toContain("develop moved");
    expect(await verdictFiles(repo)).toEqual([]);
    // No gate executed — the skip happens before any verdict phase.
    expect(await countLines(gateLog)).toBe(0);
    expect(await countLines(correctnessLog)).toBe(0);
  });

  it("AC-3b: dirty worktree outside freeze-tolerated paths — priming skips and persists nothing", async () => {
    const { repo, session, gateLog, correctnessLog } = await setupPrimeableIntegration("ac3-dirty");
    await writeFile(join(session.worktree!, "uncommitted-work.txt"), "dirty\n");

    const dryRun = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: NOW,
    });

    expect(dryRun.prime?.status).toBe("skipped");
    // Work-class dirt is itself a predictive preflight refusal (FLOW-INT-01),
    // and the RFC precondition ladder checks the preflight first — the skip
    // reason names that refusal, which IS the dirty-tree cause in the canonical
    // vocabulary. The dedicated dirt precondition further down the ladder covers
    // pipeline-tolerated regenerable dirt the preflight does not refuse on.
    expect(dryRun.prime?.reason).toContain("FLOW-INT-01");
    expect(await verdictFiles(repo)).toEqual([]);
    expect(await countLines(gateLog)).toBe(0);
    expect(await countLines(correctnessLog)).toBe(0);
  });

  it("AC-4: a branch-tip move between priming and the real run re-executes every phase", async () => {
    const { repo, session, gateLog, correctnessLog } = await setupPrimeableIntegration("ac4");

    const dryRun = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: NOW,
    });
    expect(dryRun.prime?.status).toBe("primed");
    expect(await countLines(gateLog)).toBe(1);
    expect(await countLines(correctnessLog)).toBe(1);
    expect((await verdictFiles(repo)).length).toBe(3);

    // The tip moves — the primed tuple becomes unreachable.
    await commitIn(session.worktree!, "second.txt", "second commit moves the tip\n");
    const real = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
    });

    expect(real.integrated).toBe(true);
    expect(await countLines(gateLog)).toBe(2);
    expect(await countLines(correctnessLog)).toBe(2);
    for (const phase of ["repository-gate", "correctness-gate"] as const) {
      const entry = real.phaseTimings!.find((timing) => timing.phase === phase);
      expect(entry?.reused, `${phase} must not be reused after a tip move`).toBe(false);
    }
  });
});
