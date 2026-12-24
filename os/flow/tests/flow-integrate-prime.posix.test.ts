/*
<MODULE_CONTRACT>
<purpose>RFC-0095 verdict priming tests — AC-1 (priming persists one pass verdict per phase under the real run's tuple), AC-2 (the real run reuses all three), AC-5 (a refusing phase persists nothing and reports the real rule id).</purpose>
<non-goals><item>No invalidation-matrix coverage — flow-integrate-prime-invalidation.posix.test.ts owns AC-3/AC-4.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0095: priming acceptance probes AC-1/AC-2/AC-5</item></CHANGE_SUMMARY>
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
  const dir = await initRepo({ prefix: "flow-prime-" });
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

/** A correctness shim that counts invocations without mutating the worktree —
 * priming must see a stable fingerprint across the prime/real-run boundary. */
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
  const gitDir = join(repo, ".git");
  const store = join(gitDir, "forge", "phase-verdicts");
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
  failMarker: string;
}> {
  const repo = await governedRepo();
  const gateLog = join(repo, "gate-invocations.log");
  const correctnessLog = join(repo, "correctness-invocations.log");
  const failMarker = join(repo, `.${prefix}-fail-gate`);
  await installCountingGate(repo, gateLog, failMarker);
  await installCountingCorrectnessForge(repo, correctnessLog);
  const session = await openSession(repo, prefix);
  await commitIn(session.worktree!, "candidate.txt", "candidate\n");
  return { repo, session, gateLog, correctnessLog, failMarker };
}

describe("flow.integrate --dry-run --prime (RFC-0095)", () => {
  it("AC-1: priming persists one pass verdict per reusable phase under the frozen tuple", async () => {
    const { repo, session, gateLog, correctnessLog } = await setupPrimeableIntegration("ac1");

    const dryRun = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: NOW,
    });

    expect(dryRun.integrated).toBe(false);
    expect(dryRun.prime?.status).toBe("primed");
    expect(typeof dryRun.prime?.freezeFingerprint).toBe("string");
    expect(dryRun.prime?.freezeFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(dryRun.prime?.branchTip).toMatch(/^[0-9a-f]{40}$/);
    expect(dryRun.prime?.rebaseBase).toMatch(/^[0-9a-f]{40}$/);
    for (const phase of ["review-evidence-gate", "repository-gate", "correctness-gate"]) {
      const entry = dryRun.prime?.phases?.find((p) => p.phase === phase);
      expect(entry, `missing prime phase ${phase}`).toBeDefined();
      expect(entry?.outcome).toBe("ok");
    }
    // Every phase ran exactly once (no reuse inside a first priming).
    expect(await countLines(gateLog)).toBe(1);
    expect(await countLines(correctnessLog)).toBe(1);
    // One verdict file per phase under the store, keyed by the tuple hash.
    const files = await verdictFiles(repo);
    for (const phase of ["review-evidence-gate", "repository-gate", "correctness-gate"]) {
      expect(files.some((name) => name.startsWith(`${phase}-`)), `no verdict file for ${phase}: ${files.join(",")}`).toBe(true);
    }
    expect(files.length).toBe(3);
    // The persisted record carries the exact inputs and a pass verdict.
    const storeDir = join(repo, ".git", "forge", "phase-verdicts");
    const record = JSON.parse(await readFile(join(storeDir, files.find((n) => n.startsWith("correctness-gate-"))!), "utf8"));
    expect(record.schema).toBe("forge/phase-verdict@1");
    expect(record.verdict).toBe("pass");
    expect(record.inputs.freezeFingerprint).toBe(dryRun.prime?.freezeFingerprint);
    expect(record.inputs.branchTip).toBe(dryRun.prime?.branchTip);
    expect(record.inputs.rebaseBase).toBe(dryRun.prime?.rebaseBase);
    // Nothing integrated, nothing mutated beyond the machine-local store.
    expect(dryRun.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("AC-2: the real integration on an unchanged branch reuses all three primed verdicts", async () => {
    const { repo, session, gateLog, correctnessLog } = await setupPrimeableIntegration("ac2");

    const dryRun = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: NOW,
    });
    expect(dryRun.prime?.status).toBe("primed");
    expect(await countLines(gateLog)).toBe(1);
    expect(await countLines(correctnessLog)).toBe(1);

    const real = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
    });

    expect(real.diagnostics.filter((diagnostic) => diagnostic.severity === "error")).toEqual([]);
    expect(real.integrated).toBe(true);
    // The gates did not execute again — the primed verdicts answered.
    expect(await countLines(gateLog)).toBe(1);
    expect(await countLines(correctnessLog)).toBe(1);
    for (const phase of ["review-evidence-gate", "repository-gate", "correctness-gate"] as const) {
      const entry = real.phaseTimings!.find((timing) => timing.phase === phase);
      expect(entry, `missing ${phase}`).toBeDefined();
      expect(entry?.outcome).toBe("ok");
      expect(entry?.reused).toBe(true);
      expect(typeof entry?.recordedAt).toBe("string");
    }
  });

  it("AC-5: a refusing phase persists nothing and is reported with the real run's rule id", async () => {
    const { repo, session, failMarker } = await setupPrimeableIntegration("ac5");
    await writeFile(failMarker, "fail\n");

    const dryRun = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: NOW,
    });

    expect(dryRun.prime?.status).toBe("skipped");
    expect(dryRun.prime?.reason).toContain("FLOW-INT-05");
    const gatePhase = dryRun.prime?.phases?.find((p) => p.phase === "repository-gate");
    expect(gatePhase?.outcome).toBe("refused");
    expect(gatePhase?.ruleId).toBe("FLOW-INT-05");
    const files = await verdictFiles(repo);
    // The refusing phase persisted nothing; correctness never ran (short-circuit).
    expect(files.some((name) => name.startsWith("repository-gate-"))).toBe(false);
    expect(files.some((name) => name.startsWith("correctness-gate-"))).toBe(false);
    // The earlier passing phase legitimately persisted — the criterion forbids
    // persistence only for the refusing phase.
    expect(files.some((name) => name.startsWith("review-evidence-gate-"))).toBe(true);
    // Priming is never itself a refusal — no error diagnostics from the prime path.
    expect(dryRun.diagnostics.filter((d) => d.severity === "error" && d.message.includes("prime"))).toEqual([]);
  });
});
