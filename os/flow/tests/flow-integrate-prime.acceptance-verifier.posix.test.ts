/*
<MODULE_CONTRACT>
<purpose>Clean-context acceptance evidence for RFC-0095 (prime integration
phase verdicts from an up-to-date dry-run). Every expectation herein is
derived from the RFC text — the acceptance criteria AC-1..AC-6, the frozen
tuple { freezeFingerprint, branchTip, rebaseBase, gateScriptSha256 }, the
precondition ladder and the execution contract as amended through the review
rounds — never from the implementation team's own probe suite. Tuple keys are
re-computed here from RFC-named sources (git rev-parse for the two tips,
worktreeFreeze for the fingerprint, scriptIdentitySha256 for the script
identity axis) and the real run's lookup primitive is performed by hand, so a
priming writer persisting under a divergent key fails this suite even when
writer and reader share the defect.</purpose>
<non-goals>
  <item>No patching of the implementation — a contradiction with the RFC text is verification evidence, not a fix prompt.</item>
  <item>No coverage of RFC-0083 retry-reuse mechanics — that contour owns its own probes.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0095 high-tier acceptance evidence, verifier-authored: AC-1..AC-6, the adversarial invalidation axes, the lock-free priming contract, the default dry-run non-goal, and the review-round regression pins (freeze-visible disposable dirt, merge topology, self-hiding ignore rules, persistence honesty)</item></CHANGE_SUMMARY>
*/

import { chmod, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { makeBusinessContext } from "../../../src/tests/helpers/business-test.ts";
import { integrateFlowBranch, runFlowIntegrate } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { commonGitDir, INTEGRATE_LOCK_RELATIVE_PATH } from "../registry.ts";
import { worktreeFreeze } from "../worktree-freeze.ts";
import { resolveGateEngine } from "../gate-engine.ts";
import {
  phaseVerdictKey,
  readPhaseVerdict,
  scriptIdentitySha256,
  type ReusableIntegratePhase,
} from "../phase-verdicts.ts";
import { REVIEW_EVIDENCE_GATE_SCRIPT_PATH } from "../../rfc/review-evidence-gate.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const FIXED_NOW = new Date("2026-12-24T12:00:00Z");
const REUSABLE_PHASES: ReusableIntegratePhase[] = [
  "review-evidence-gate",
  "repository-gate",
  "correctness-gate",
];
const SHA256_HEX = /^[0-9a-f]{64}$/;

const cleanupPaths: string[] = [];
afterEach(async () => {
  for (const path of cleanupPaths.splice(0)) await rmrfSettled(path);
}, 20_000);

// ===========================================================================
// Fixture plumbing — throwaway governed repositories, counting oracles.
// The duplication-file-locally harness shape is the sanctioned pattern across
// the flow suites; the oracle shims count invocations so "paid once, never
// twice" is observable rather than inferred.
// ===========================================================================

type IntegrateOutcome = Awaited<ReturnType<typeof integrateFlowBranch>>;

/** A governed primary: forge.yaml binding the review-evidence path, with
 * develop as the integration target line. */
async function mkGovernedRepo(tag: string): Promise<string> {
  const repo = await initRepo({ prefix: `prime-acc-${tag}-` });
  cleanupPaths.push(repo);
  const forgeYaml = [
    "schema: forge/config@1",
    "project:",
    "  name: acceptance-fixture",
    "paths: {}",
    "bindings:",
    "  schema: forge/bindings@1",
    "  commands: {}",
    "  paths:",
    "    reviewsDir: docs/reviews",
    "",
  ].join("\n");
  await writeFile(join(repo, "forge.yaml"), forgeYaml);
  await gitExec(repo, ["add", "forge.yaml"]);
  const bind = await gitExec(repo, ["commit", "-m", "chore: review evidence binding"]);
  if (bind.exitCode !== 0) throw new Error(`binding commit failed: ${bind.stderr}`);
  await gitExec(repo, ["branch", "develop", "HEAD"]);
  await gitExec(repo, ["switch", "develop"]);
  return repo;
}

async function addSession(repo: string, slug: string) {
  const opened = await openFlowBranch(repo, ambientIo, {
    kind: "session",
    slug,
    brief: null,
    owner: null,
    dryRun: false,
    now: FIXED_NOW,
  });
  const unexpected = opened.diagnostics.filter((d) => d.ruleId !== "FLOW-OPEN-02");
  expect(unexpected, `session open produced diagnostics: ${JSON.stringify(unexpected)}`).toEqual([]);
  cleanupPaths.push(opened.worktree!);
  return opened;
}

async function writeCommit(worktree: string, relPath: string, content: string, message?: string): Promise<void> {
  await writeFile(join(worktree, relPath), content);
  await gitExec(worktree, ["add", relPath]);
  const committed = await gitExec(worktree, ["commit", "-m", message ?? `add ${relPath}`]);
  if (committed.exitCode !== 0) throw new Error(`commit of ${relPath} failed: ${committed.stderr}`);
}

async function shaOf(repo: string, rev: string): Promise<string> {
  const parsed = await gitExec(repo, ["rev-parse", rev]);
  if (parsed.exitCode !== 0) throw new Error(`rev-parse ${rev}: ${parsed.stderr}`);
  return parsed.stdout.trim();
}

async function hitCount(counterFile: string): Promise<number> {
  try {
    const text = await readFile(counterFile, "utf8");
    return text.split("\n").filter((line) => line.length > 0).length;
  } catch {
    return 0;
  }
}

/**
 * Committed counting integration gate. Must land on develop BEFORE the
 * session branches off — installing it later would move develop past the
 * branch tip and every priming would skip on the ancestor precondition for
 * fixture reasons rather than RFC reasons.
 */
async function installCommittedCountingGate(repo: string, counterFile: string): Promise<void> {
  await mkdir(join(repo, "hooks"), { recursive: true });
  const hookPath = join(repo, "hooks", "integration-gate.sh");
  const script = [
    "#!/bin/sh",
    `printf 'gate-hit\\n' >> ${JSON.stringify(counterFile)}`,
    "exit 0",
    "",
  ].join("\n");
  await writeFile(hookPath, script);
  await chmod(hookPath, 0o755);
  await gitExec(repo, ["add", "hooks/integration-gate.sh"]);
  const committed = await gitExec(repo, ["commit", "-m", "test scaffolding: counting integration gate"]);
  if (committed.exitCode !== 0) throw new Error(`gate hook commit failed: ${committed.stderr}`);
}

/**
 * Untracked, ignored, rewritable gate hook — the isolation instrument for the
 * gateScriptSha256 axis. Because it never enters the index, rewriting its
 * bytes moves no ref and no fingerprint; the ONLY tuple component that can
 * change is the script identity hash. The `/hooks/` ignore line rides the
 * fixture's self-ignoring .gitignore, itself invisible to every dirt scan.
 */
async function writeEphemeralGateHook(repo: string, counterFile: string, variantTag: string): Promise<void> {
  const ignorePath = join(repo, ".gitignore");
  const ignoreNow = await readFile(ignorePath, "utf8");
  if (!ignoreNow.includes("/hooks/")) await writeFile(ignorePath, `${ignoreNow}/hooks/\n`);
  await mkdir(join(repo, "hooks"), { recursive: true });
  const hookPath = join(repo, "hooks", "integration-gate.sh");
  await writeFile(
    hookPath,
    [
      "#!/bin/sh",
      `# variant ${variantTag} — byte-level identity marker`,
      `printf 'gate-hit\\n' >> ${JSON.stringify(counterFile)}`,
      "exit 0",
      "",
    ].join("\n"),
  );
  await chmod(hookPath, 0o755);
}

/**
 * Counting correctness shim replacing the fake primary forge. Only the real
 * (non---static) gate invocation is counted — the static preflight evaluation
 * is a different oracle and must not pollute the payment evidence. With
 * `failWhen` present at invocation time the gate reports a failing verdict
 * and exits nonzero, the way a real refusing gate would.
 */
async function installCountingCorrectnessCli(repo: string, counterFile: string, failWhen?: string): Promise<void> {
  const cliPath = join(repo, "node_modules", ".bin", "forge");
  const passPayload = '{"status":"pass","command":"correctness.gate","mode":"warn","violations":[],"weakenings":[],"bundlePath":null,"acceptedWeakening":null}';
  const failPayload = '{"status":"fail","command":"correctness.gate","mode":"warn","violations":[{"rule":"CORR-GATE-01","severity":"error","message":"shim-forced correctness failure"}],"weakenings":[],"bundlePath":null,"acceptedWeakening":null}';
  const lines = [
    "#!/bin/sh",
    'if [ "$1" != "correctness.gate" ]; then',
    '  echo "correctness shim: unsupported invocation $*" >&2',
    "  exit 64",
    "fi",
    // The static preflight evaluation is a different oracle: it is not counted,
    // and it always passes — arming the failure must arm only the real gate,
    // or the predictive preflight refuses before priming even starts.
    'case " $* " in',
    '  *" --static "*)',
    `    printf '%s\\n' '${passPayload}'`,
    "    exit 0",
    "    ;;",
    "esac",
    `printf 'correctness-hit\\n' >> ${JSON.stringify(counterFile)}`,
  ];
  if (failWhen !== undefined) {
    lines.push(
      `if [ -f ${JSON.stringify(failWhen)} ]; then`,
      `  printf '%s\\n' '${failPayload}'`,
      "  exit 1",
      "fi",
    );
  }
  lines.push(`printf '%s\\n' '${passPayload}'`, "exit 0", "");
  await writeFile(cliPath, lines.join("\n"));
  await chmod(cliPath, 0o755);
}

async function verdictStoreListing(repo: string): Promise<string[]> {
  const common = await commonGitDir(ambientIo, repo);
  try {
    const entries = await readdir(join(common, "forge", "phase-verdicts"));
    return entries.filter((name) => name.endsWith(".json")).sort();
  } catch {
    return [];
  }
}

/**
 * Independent re-derivation of one phase's frozen tuple, from the sources the
 * RFC names: branch tip and develop tip read through git, the fingerprint
 * frozen from the live worktree, the script identity hashed through the
 * RFC-documented expressions (repository-gate carrying the
 * mode/target/engine extra string the real run concatenates).
 */
async function tupleInputsFor(
  repo: string,
  worktree: string,
  branch: string,
  phase: ReusableIntegratePhase,
): Promise<{ freezeFingerprint: string; branchTip: string; rebaseBase: string; gateScriptSha256: string }> {
  const [branchTip, rebaseBase, freezeFingerprint] = await Promise.all([
    shaOf(repo, branch),
    shaOf(repo, "develop"),
    worktreeFreeze(worktree),
  ]);
  let gateScriptSha256: string;
  if (phase === "review-evidence-gate") {
    gateScriptSha256 = await scriptIdentitySha256(ambientIo, REVIEW_EVIDENCE_GATE_SCRIPT_PATH);
  } else if (phase === "repository-gate") {
    const engine = await resolveGateEngine(worktree, repo, ambientIo);
    const extra = `mode=legacy;target=develop;engine=${engine.source}`;
    gateScriptSha256 = await scriptIdentitySha256(ambientIo, join(repo, "hooks", "integration-gate.sh"), extra);
  } else {
    gateScriptSha256 = await scriptIdentitySha256(ambientIo, join(repo, "node_modules", ".bin", "forge"));
  }
  return { freezeFingerprint, branchTip, rebaseBase, gateScriptSha256 };
}

/** The standard primeable world: clean branch one commit ahead of a develop
 * it fully contains, counting oracles on both payment surfaces. */
async function primeableWorld(tag: string): Promise<{
  repo: string;
  branch: string;
  worktree: string;
  gateCounter: string;
  correctnessCounter: string;
  gateHits: () => Promise<number>;
  correctnessHits: () => Promise<number>;
  prime: (opts?: { onProgress?: (m: string) => void }) => Promise<IntegrateOutcome>;
  integrate: (opts?: { onProgress?: (m: string) => void }) => Promise<IntegrateOutcome>;
}> {
  const repo = await mkGovernedRepo(tag);
  const gateCounter = join(repo, "oracle-gate.count");
  const correctnessCounter = join(repo, "oracle-correctness.count");
  await installCommittedCountingGate(repo, gateCounter);
  await installCountingCorrectnessCli(repo, correctnessCounter);
  const session = await addSession(repo, tag);
  await writeCommit(session.worktree!, "candidate.txt", "session candidate payload\n");
  const branch = session.branch!;
  const worktree = session.worktree!;
  return {
    repo,
    branch,
    worktree,
    gateCounter,
    correctnessCounter,
    gateHits: () => hitCount(gateCounter),
    correctnessHits: () => hitCount(correctnessCounter),
    prime: (opts) =>
      integrateFlowBranch(repo, ambientIo, {
        branch,
        dryRun: true,
        prime: true,
        now: FIXED_NOW,
        ...(opts?.onProgress !== undefined ? { onProgress: opts.onProgress } : {}),
      }),
    integrate: (opts) =>
      integrateFlowBranch(repo, ambientIo, {
        branch,
        dryRun: false,
        now: FIXED_NOW,
        ...(opts?.onProgress !== undefined ? { onProgress: opts.onProgress } : {}),
      }),
  };
}

function errorDiagnostics(run: IntegrateOutcome) {
  return run.diagnostics.filter((d) => d.severity === "error");
}

function timingFor(run: IntegrateOutcome, phase: ReusableIntegratePhase) {
  return run.phaseTimings?.find((entry) => entry.phase === phase);
}

// ===========================================================================
// The acceptance suites.
// ===========================================================================

describe("RFC-0095 acceptance — the primed tuple contract", () => {
  it("AC-1: priming a clean up-to-date branch persists one pass verdict per phase, keyed under the tuple the real run computes", async () => {
    const world = await primeableWorld("ac1");

    // Evidence frozen BEFORE the run, from the RFC's own tuple sources.
    const tipAtPrime = await shaOf(world.repo, world.branch);
    const developAtPrime = await shaOf(world.repo, "develop");

    const run = await world.prime();

    // RFC Output: the dry-run integrates nothing, reports primed, and carries
    // the tuple plus one entry per reusable phase.
    expect(run.integrated).toBe(false);
    expect(run.prime?.status).toBe("primed");
    expect(run.prime?.branchTip).toBe(tipAtPrime);
    expect(run.prime?.rebaseBase).toBe(developAtPrime);
    expect(run.prime?.freezeFingerprint).toMatch(SHA256_HEX);
    for (const phase of REUSABLE_PHASES) {
      const reported = run.prime?.phases?.find((p) => p.phase === phase);
      expect(reported, `prime report carries no ${phase} entry`).toBeDefined();
      expect(reported?.outcome, `${phase} outcome`).toBe("ok");
      expect(typeof reported?.durationMs, `${phase} carries no durationMs`).toBe("number");
    }

    // AC-1 SHALL: one pass verdict per phase in <git-common-dir>/forge/phase-verdicts.
    const listing = await verdictStoreListing(world.repo);
    expect(listing.length, `expected exactly 3 verdict files, saw ${listing.join(", ")}`).toBe(3);
    const common = await commonGitDir(ambientIo, world.repo);
    for (const phase of REUSABLE_PHASES) {
      const own = listing.filter((name) => name.startsWith(`${phase}-`));
      expect(own.length, `${phase}: verdict file count ${own.length} ≠ 1`).toBe(1);
      const bytes = JSON.parse(await readFile(join(common, "forge", "phase-verdicts", own[0]!), "utf8"));
      expect(bytes.schema).toBe("forge/phase-verdict@1");
      expect(bytes.verdict).toBe("pass");

      // Every tuple component matches the independently derived value.
      const derived = await tupleInputsFor(world.repo, world.worktree, world.branch, phase);
      expect(bytes.inputs.freezeFingerprint, `${phase} fingerprint diverges`).toBe(derived.freezeFingerprint);
      expect(bytes.inputs.branchTip, `${phase} branchTip diverges`).toBe(tipAtPrime);
      expect(bytes.inputs.rebaseBase, `${phase} rebaseBase diverges`).toBe(developAtPrime);
      expect(bytes.inputs.gateScriptSha256, `${phase} script identity diverges`).toBe(derived.gateScriptSha256);
      // No fifth input — the RFC closes the tuple at four components.
      expect(Object.keys(bytes.inputs).sort()).toEqual(
        ["branchTip", "freezeFingerprint", "gateScriptSha256", "rebaseBase"].sort(),
      );
      // The on-disk name is the key the real run's lookup computes.
      expect(own[0]).toBe(`${phase}-${phaseVerdictKey(bytes.inputs)}.json`);
      // Strongest reading of "the tuple the real run computes": perform the
      // lookup primitive with the independently derived inputs — a hit proves
      // writer and reader agree on the key, not merely on the file name.
      const lookup = await readPhaseVerdict(ambientIo, common, phase, derived);
      expect(lookup, `${phase}: hand-performed real-run lookup misses`).not.toBeNull();
      expect(lookup?.verdict).toBe("pass");
    }

    // A dry-run mutates nothing and manufactures no errors.
    expect(await shaOf(world.repo, world.branch)).toBe(tipAtPrime);
    expect(await shaOf(world.repo, "develop")).toBe(developAtPrime);
    expect(errorDiagnostics(run)).toEqual([]);
  }, 40_000);

  it("AC-2: the immediately following real run reuses all three verdicts and pays no oracle twice", async () => {
    const world = await primeableWorld("ac2");

    const priming = await world.prime();
    expect(priming.prime?.status).toBe("primed");
    expect(await world.gateHits()).toBe(1);
    expect(await world.correctnessHits()).toBe(1);

    const progressLines: string[] = [];
    const real = await world.integrate({ onProgress: (line) => progressLines.push(line) });

    expect(errorDiagnostics(real)).toEqual([]);
    expect(real.integrated).toBe(true);
    // The payment evidence: neither oracle ran a second time.
    expect(await world.gateHits(), "repository gate paid twice").toBe(1);
    expect(await world.correctnessHits(), "correctness gate paid twice").toBe(1);
    // RFC Real run: phaseTimings mark reuse with reused:true plus recordedAt,
    // and the operator-visible line proves it per phase.
    for (const phase of REUSABLE_PHASES) {
      const timing = timingFor(real, phase);
      expect(timing, `no phaseTiming entry for ${phase}`).toBeDefined();
      expect(timing?.reused, `${phase} was not reused`).toBe(true);
      expect(typeof timing?.recordedAt, `${phase} lacks recordedAt`).toBe("string");
      const reuseLine = progressLines.some(
        (line) => line.includes(phase) && line.includes("reusing pass verdict recorded at"),
      );
      expect(reuseLine, `no operator-visible reuse proof for ${phase}; progress was: ${progressLines.join(" | ")}`).toBe(true);
    }
  }, 40_000);
});

describe("RFC-0095 acceptance — CLI surface, lock freedom, and the untouched default", () => {
  it("AC-6: --prime without --dry-run is a usage error, never an integration refusal; with --dry-run it primes", async () => {
    const world = await primeableWorld("ac6");

    // RFC CLI surface: valid only together with --dry-run. The throw is a
    // usage Error — a programmer error — and must not masquerade as a
    // FLOW-INT refusal diagnostic.
    const rejected = await runFlowIntegrate(
      { argv: [], flags: { branch: world.branch, prime: true } },
      makeBusinessContext(world.repo),
    ).then(
      () => null,
      (error: unknown) => error,
    );
    expect(rejected).toBeInstanceOf(Error);
    expect((rejected as Error).message).toMatch(/--dry-run/);
    expect((rejected as Error).message).not.toMatch(/FLOW-INT-\d/);
    expect((rejected as Error).message).not.toMatch(/FLOW-07/);

    const accepted = await runFlowIntegrate(
      { argv: [], flags: { branch: world.branch, prime: true, "dry-run": true } },
      makeBusinessContext(world.repo),
    );
    expect(accepted.data?.prime?.status).toBe("primed");

    // The command module declares the flag (RFC Files table).
    const moduleSource = await readFile(join(import.meta.dirname, "..", "flow.module.ts"), "utf8");
    expect(moduleSource).toContain("prime");
  }, 40_000);

  it("non-goal pin: a plain dry-run on a primeable branch runs no oracle and persists nothing", async () => {
    // RFC nonGoals: without --prime the dry-run stays the RFC-0090 predictive
    // preflight — no oracle executions, no verdict store writes, no prime key.
    const world = await primeableWorld("nongoal");

    const plain = await integrateFlowBranch(world.repo, ambientIo, {
      branch: world.branch,
      dryRun: true,
      now: FIXED_NOW,
    });

    expect(plain.prime).toBeUndefined();
    expect(plain.integrated).toBe(false);
    expect(await verdictStoreListing(world.repo)).toEqual([]);
    expect(await world.gateHits()).toBe(0);
    expect(await world.correctnessHits()).toBe(0);
  }, 40_000);

  it("ADV-lock: priming takes no integration lock — a live foreign holder neither blocks nor is disturbed", async () => {
    // RFC Execution: "It takes no integration lock." A foreign holder's lock
    // file must survive untouched while priming succeeds — had priming passed
    // through the lock machinery it would wait or refuse with FLOW-INT-08.
    const world = await primeableWorld("advlock");
    const common = await commonGitDir(ambientIo, world.repo);
    await mkdir(join(common, "forge"), { recursive: true });
    const lockPath = join(common, INTEGRATE_LOCK_RELATIVE_PATH);
    const foreignHolder = JSON.stringify({
      pid: process.pid,
      host: hostname(),
      at: new Date().toISOString(),
    });
    await writeFile(lockPath, foreignHolder);

    const run = await integrateFlowBranch(world.repo, ambientIo, {
      branch: world.branch,
      dryRun: true,
      prime: true,
      now: FIXED_NOW,
      // A consulted lock refuses fast with this budget — priming must never consult it.
      lockWaitMs: 1,
    });

    expect(run.prime?.status).toBe("primed");
    expect((await verdictStoreListing(world.repo)).length).toBe(3);
    expect(await world.gateHits()).toBe(1);
    expect(await world.correctnessHits()).toBe(1);
    expect(run.diagnostics.filter((d) => d.ruleId === "FLOW-INT-08")).toEqual([]);
    expect(await readFile(lockPath, "utf8"), "the foreign lock was stolen or rewritten").toBe(foreignHolder);
  }, 40_000);
});

describe("RFC-0095 acceptance — precondition skips persist nothing (AC-3)", () => {
  it("AC-3/develop-ahead: when develop moved beyond the branch, priming skips with the RFC's example reason shape", async () => {
    const world = await primeableWorld("ac3dev");
    await writeCommit(world.repo, "develop-advanced.txt", "develop moved on\n", "advance develop");
    const developTip = await shaOf(world.repo, "develop");

    const run = await world.prime();

    expect(run.prime?.status).toBe("skipped");
    // The RFC's own example: "develop moved: branch does not contain develop tip <sha>".
    expect(run.prime?.reason).toContain("develop moved");
    expect(run.prime?.reason).toContain(developTip.slice(0, 8));
    // THE SHALL: persist no verdict — and pay no oracle for a skipped prime.
    expect(await verdictStoreListing(world.repo)).toEqual([]);
    expect(await world.gateHits()).toBe(0);
    expect(await world.correctnessHits()).toBe(0);
    // Skips never refuse: no error diagnostics at all on an otherwise clean tree.
    expect(errorDiagnostics(run)).toEqual([]);
    expect(run.integrated).toBe(false);
  }, 40_000);

  it("AC-3/dirty-tree: a dirty worktree skips priming and adds no error beyond the plain dry-run's predictive refusal", async () => {
    const world = await primeableWorld("ac3dirty");
    await writeFile(join(world.worktree, "uncommitted-work.txt"), "work in progress\n");

    // RFC precondition 1: an RFC-0090 refusal is "reported as usual" — so the
    // honest baseline is the non-prime dry-run over the same dirty tree.
    const baseline = await integrateFlowBranch(world.repo, ambientIo, {
      branch: world.branch,
      dryRun: true,
      now: FIXED_NOW,
    });
    const baselineErrors = errorDiagnostics(baseline).map((d) => `${d.ruleId}:${d.message}`);
    expect(baseline.prime).toBeUndefined();
    expect(baselineErrors.length, "fixture premise: the dirty tree must produce a predictive refusal").toBeGreaterThan(0);

    const run = await world.prime();

    expect(run.prime?.status).toBe("skipped");
    expect(typeof run.prime?.reason).toBe("string");
    expect((run.prime?.reason ?? "").length).toBeGreaterThan(0);
    expect(await verdictStoreListing(world.repo)).toEqual([]);
    expect(await world.gateHits()).toBe(0);
    expect(await world.correctnessHits()).toBe(0);
    // "Any failure skips priming, never refuses": the prime run's errors are
    // exactly the preflight's own predictive output — priming invented none.
    const primeErrors = errorDiagnostics(run).map((d) => `${d.ruleId}:${d.message}`);
    expect(primeErrors).toEqual(baselineErrors);
    for (const diagnostic of errorDiagnostics(run)) {
      expect((diagnostic.data as { predictive?: boolean } | undefined)?.predictive).toBe(true);
    }
  }, 40_000);

  it("regression pin: freeze-visible disposable debris (scratch.log) skips priming even though the preflight tolerates it", async () => {
    // RFC precondition 3 as amended: the test is freeze-VISIBILITY, decided by
    // the freeze's own exclusion predicate — not the remediation dirt class.
    // scratch.log classifies disposable (the preflight only warns; the real
    // run would auto-clean it), yet the freeze hashes it, so any verdict
    // primed over it would be invalidated by the real run's own remediation.
    // Priming must skip instead of paying for deterministically dead tuples.
    const world = await primeableWorld("regscratch");
    await writeFile(join(world.worktree, "scratch.log"), "transient tool output\n");

    const run = await world.prime();

    expect(run.prime?.status).toBe("skipped");
    // The skip reason naming scratch.log proves the freeze-visible scan — not
    // the preflight-refusal precondition — fired: disposable-only dirt never
    // produces a preflight refusal.
    expect(run.prime?.reason, `skip reason should name the freeze-visible debris, got: ${run.prime?.reason}`).toContain("scratch.log");
    expect(await verdictStoreListing(world.repo)).toEqual([]);
    expect(await world.gateHits()).toBe(0);
    expect(await world.correctnessHits()).toBe(0);
  }, 40_000);

  it("regression pin: a branch carrying merge commits in the develop range skips priming (the real run refuses linearization first)", async () => {
    // RFC precondition 2 as amended: no merge commits in <develop tip>..HEAD,
    // because the real run refuses linearization before the reusable phases
    // (FLOW-INT-21) — priming such a branch is deterministic waste.
    const world = await primeableWorld("regmerge");

    // Construct a real merge commit inside the range without leaving the
    // session branch: a vacuous side commit on HEAD's own tree, a diverging
    // mainline commit, then a --no-ff merge of the side.
    const wt = world.worktree;
    const headBefore = await shaOf(wt, "HEAD");
    const treeId = (await gitExec(wt, ["rev-parse", "HEAD^{tree}"])).stdout.trim();
    const sideCommit = (
      await gitExec(wt, ["commit-tree", treeId, "-p", headBefore, "-m", "vacuous side line"])
    ).stdout.trim();
    expect(sideCommit.length).toBe(40);
    await writeCommit(wt, "diverging-mainline.txt", "mainline divergence\n", "mainline moves on");
    const merged = await gitExec(wt, ["merge", "--no-ff", "-m", "merge the vacuous side line", sideCommit]);
    if (merged.exitCode !== 0) throw new Error(`fixture merge failed: ${merged.stderr}`);

    // Fixture premise: the range really carries a merge commit now.
    const mergeCount = await gitExec(wt, ["rev-list", "--merges", "--count", "develop..HEAD"]);
    expect(mergeCount.stdout.trim(), "fixture failed to manufacture merge topology").not.toBe("0");

    const run = await world.prime();

    expect(run.prime?.status).toBe("skipped");
    expect(run.prime?.reason, `merge-topology skip should be honest about the cause, got: ${run.prime?.reason}`).toMatch(/merge/);
    expect(await verdictStoreListing(world.repo)).toEqual([]);
    expect(await world.gateHits()).toBe(0);
    expect(await world.correctnessHits()).toBe(0);
  }, 40_000);

  it("regression pin: validator-planted self-hiding .gitignore rules do not slip past priming", async () => {
    // RFC precondition 3 as amended: the scan oracle is the same hardened
    // statusDirty the real dirty gate uses — raw porcelain is blind to
    // session-planted self-hiding ignore rules. The fixture plants a rule
    // file that hides itself and its payload from plain git status; priming
    // must still refuse to prime, and the refusal evidence must SEE the plant.
    const world = await primeableWorld("reghide");
    await mkdir(join(world.worktree, "probehide"), { recursive: true });
    await writeFile(join(world.worktree, "probehide", ".gitignore"), "*\n");
    await writeFile(join(world.worktree, "probehide", "hidden.txt"), "payload the rule conceals\n");

    // Fixture premise: naive porcelain really is blind to the plant.
    const naiveStatus = await gitExec(world.worktree, ["status", "--porcelain"]);
    expect(naiveStatus.stdout, "the plant is visible to naive porcelain — fixture premise broken").not.toContain("probehide");

    const run = await world.prime();

    expect(run.prime?.status).toBe("skipped");
    expect(await verdictStoreListing(world.repo)).toEqual([]);
    expect(await world.gateHits()).toBe(0);
    expect(await world.correctnessHits()).toBe(0);
    // The load-bearing regression oracle: the governance layer — preflight
    // evidence or the prime skip reason — names the hidden paths plain git
    // never reported.
    const governanceEvidence = `${run.prime?.reason ?? ""}\n${JSON.stringify(run.diagnostics)}`;
    expect(
      governanceEvidence.includes("probehide"),
      `the self-hiding plant escaped every governance eye; reason=${run.prime?.reason ?? "∅"}`,
    ).toBe(true);
  }, 40_000);
});

describe("RFC-0095 acceptance — tuple invalidation between prime and real run", () => {
  it("AC-4: a branch-tip move after priming re-executes every phase and reuses nothing", async () => {
    const world = await primeableWorld("ac4");

    const priming = await world.prime();
    expect(priming.prime?.status).toBe("primed");
    expect((await verdictStoreListing(world.repo)).length).toBe(3);

    // The tip moves. In a clean integrable tree the fingerprint is a pure
    // function of committed content, so the tip-moving commit is the only
    // realizable clean-tree movement of either tuple axis.
    await writeCommit(world.worktree, "second-candidate.txt", "the move\n");

    const progressLines: string[] = [];
    const real = await world.integrate({ onProgress: (line) => progressLines.push(line) });

    expect(errorDiagnostics(real)).toEqual([]);
    expect(real.integrated).toBe(true);
    // RFC AC-4 SHALL: execute every phase again, reuse nothing.
    expect(await world.gateHits()).toBe(2);
    expect(await world.correctnessHits()).toBe(2);
    for (const phase of REUSABLE_PHASES) {
      expect(timingFor(real, phase)?.reused, `${phase} must not be reused after the tip move`).not.toBe(true);
    }
    expect(progressLines.some((line) => line.includes("reusing pass verdict"))).toBe(false);
  }, 40_000);

  it("ADV-2: develop moving after priming strands every entry — the real run rebases and re-executes", async () => {
    // RFC Execution: priming holds no lock, so a concurrent integration can
    // move develop; that changes rebaseBase and makes the primed entry
    // unreachable — "which is the correct outcome".
    const world = await primeableWorld("adv2");

    const priming = await world.prime();
    expect(priming.prime?.status).toBe("primed");
    expect(await world.gateHits()).toBe(1);
    expect((await verdictStoreListing(world.repo)).length).toBe(3);

    await writeCommit(world.repo, "develop-moved-after.txt", "post-prime develop movement\n", "advance develop post-prime");

    const progressLines: string[] = [];
    const real = await world.integrate({ onProgress: (line) => progressLines.push(line) });

    expect(errorDiagnostics(real)).toEqual([]);
    expect(real.integrated).toBe(true);
    // The mechanism the RFC names: the real run rebases onto the new develop.
    expect(real.rebased).toBe(true);
    expect(await world.gateHits()).toBe(2);
    expect(await world.correctnessHits()).toBe(2);
    for (const phase of REUSABLE_PHASES) {
      expect(timingFor(real, phase)?.reused, `${phase} must re-execute once rebaseBase moved`).not.toBe(true);
    }
    expect(progressLines.some((line) => line.includes("reusing pass verdict"))).toBe(false);
  }, 40_000);

  it("ADV-3: rewriting the gate hook bytes re-executes only the repository gate", async () => {
    // RFC Context: gateScriptSha256 is a tuple component of its own. The
    // untracked hook isolates that axis — overwriting its bytes moves no ref,
    // no index entry, no fingerprint — so exactly one phase's tuple dies.
    const repo = await mkGovernedRepo("adv3");
    const gateCounter = join(repo, "oracle-gate.count");
    const correctnessCounter = join(repo, "oracle-correctness.count");
    await installCountingCorrectnessCli(repo, correctnessCounter);
    const session = await addSession(repo, "adv3");
    await writeCommit(session.worktree!, "candidate.txt", "session candidate payload\n");
    await writeEphemeralGateHook(repo, gateCounter, "alpha");

    const priming = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: FIXED_NOW,
    });
    expect(priming.prime?.status).toBe("primed");
    expect(await hitCount(gateCounter)).toBe(1);
    expect(await hitCount(correctnessCounter)).toBe(1);
    expect((await verdictStoreListing(repo)).length).toBe(3);

    // Mutate ONLY the script bytes; prove nothing else in any tuple moved.
    await writeEphemeralGateHook(repo, gateCounter, "beta");
    expect(await shaOf(repo, session.branch!)).toBe(priming.prime?.branchTip);
    expect(await shaOf(repo, "develop")).toBe(priming.prime?.rebaseBase);

    const real = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: FIXED_NOW,
    });

    expect(errorDiagnostics(real)).toEqual([]);
    expect(real.integrated).toBe(true);
    expect(await hitCount(gateCounter), "repository gate must re-run when its script identity moves").toBe(2);
    expect(timingFor(real, "repository-gate")?.reused).not.toBe(true);
    // …while the phases whose script identities are unchanged keep reusing.
    expect(await hitCount(correctnessCounter)).toBe(1);
    for (const phase of ["review-evidence-gate", "correctness-gate"] as const) {
      expect(timingFor(real, phase)?.reused, `${phase} tuple never carried the hook bytes`).toBe(true);
    }
  }, 40_000);

  it("ADV-4: rewriting the correctness cli bytes re-executes only the correctness gate", async () => {
    // The symmetric axis: the correctness phase hashes the authority cli into
    // its gateScriptSha256 (RFC Design: "the correctness CLI path hashing").
    const world = await primeableWorld("adv4");

    const priming = await world.prime();
    expect(priming.prime?.status).toBe("primed");
    expect(await world.gateHits()).toBe(1);
    expect(await world.correctnessHits()).toBe(1);
    expect((await verdictStoreListing(world.repo)).length).toBe(3);

    // A comment-only prefix still moves the sha256 of the script identity.
    const cliPath = join(world.repo, "node_modules", ".bin", "forge");
    const original = await readFile(cliPath, "utf8");
    await writeFile(cliPath, `# rebuilt shim generation two\n${original}`);
    await chmod(cliPath, 0o755);
    expect(await shaOf(world.repo, world.branch)).toBe(priming.prime?.branchTip);
    expect(await shaOf(world.repo, "develop")).toBe(priming.prime?.rebaseBase);

    const real = await world.integrate();

    expect(errorDiagnostics(real)).toEqual([]);
    expect(real.integrated).toBe(true);
    expect(await world.correctnessHits(), "correctness gate must re-run when its cli identity moves").toBe(2);
    expect(timingFor(real, "correctness-gate")?.reused).not.toBe(true);
    expect(await world.gateHits()).toBe(1);
    for (const phase of ["review-evidence-gate", "repository-gate"] as const) {
      expect(timingFor(real, phase)?.reused, `${phase} tuple never carried the cli bytes`).toBe(true);
    }
  }, 40_000);

  it("ADV-1: a commit landing in the worktree DURING priming deletes the written entries and reports the movement", async () => {
    // RFC Execution: after the gates the tuple is re-checked — tip,
    // fingerprint, develop tip; on movement the entries written are deleted
    // and the report is skipped with the reason naming the movement. The
    // concurrent writer here is the gate hook itself, committing inside the
    // session worktree mid-ladder — exactly the race the no-lock design admits.
    const repo = await mkGovernedRepo("adv1");
    const gateCounter = join(repo, "oracle-gate.count");
    const correctnessCounter = join(repo, "oracle-correctness.count");
    await installCountingCorrectnessCli(repo, correctnessCounter);
    const session = await addSession(repo, "adv1");
    await writeCommit(session.worktree!, "candidate.txt", "session candidate payload\n");

    // The sabotage hook: untracked+ignored so installing it moves nothing,
    // and itself the concurrent writer the RFC's race window describes.
    const ignoreNow = await readFile(join(repo, ".gitignore"), "utf8");
    if (!ignoreNow.includes("/hooks/")) await writeFile(join(repo, ".gitignore"), `${ignoreNow}/hooks/\n`);
    await mkdir(join(repo, "hooks"), { recursive: true });
    const hookPath = join(repo, "hooks", "integration-gate.sh");
    const sabotageEvidence = join(repo, "sabotage-ran.marker");
    await writeFile(
      hookPath,
      [
        "#!/bin/sh",
        `printf 'gate-hit\\n' >> ${JSON.stringify(gateCounter)}`,
        `(cd ${JSON.stringify(session.worktree!)} && echo midrun >> concurrent-write.txt && git add concurrent-write.txt && git commit -q -m "concurrent mid-prime write") || true`,
        `printf 'done\\n' > ${JSON.stringify(sabotageEvidence)}`,
        "exit 0",
        "",
      ].join("\n"),
    );
    await chmod(hookPath, 0o755);

    const tipAtStart = await shaOf(repo, session.branch!);
    const run = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: FIXED_NOW,
    });

    // The sabotage premise must hold — the tip really moved during the run.
    expect(await shaOf(repo, session.branch!)).not.toBe(tipAtStart);
    expect(run.prime?.status).toBe("skipped");
    expect(run.prime?.reason, `reason must name the mid-run movement, got: ${run.prime?.reason}`).toContain("branch changed during priming");
    // RFC: the entries written during this run are deleted. Every phase passed
    // and wrote before the re-check fired, so an empty store proves deletion.
    expect(await verdictStoreListing(repo)).toEqual([]);
    // The oracle cost WAS paid — the re-check fires after the gates, and the
    // honest report does not pretend the work never happened.
    expect(await hitCount(gateCounter)).toBe(1);
    expect(await hitCount(correctnessCounter)).toBe(1);
    expect(errorDiagnostics(run)).toEqual([]);
  }, 40_000);
});

describe("RFC-0095 acceptance — refusals and outcome honesty", () => {
  it("AC-5: a refusing correctness gate persists nothing for that phase and reports the real run's rule id", async () => {
    const repo = await mkGovernedRepo("ac5");
    const gateCounter = join(repo, "oracle-gate.count");
    const correctnessCounter = join(repo, "oracle-correctness.count");
    const failMarker = join(repo, ".ac5-force-correctness-failure");
    await installCommittedCountingGate(repo, gateCounter);
    await installCountingCorrectnessCli(repo, correctnessCounter, failMarker);
    const session = await addSession(repo, "ac5");
    await writeCommit(session.worktree!, "candidate.txt", "session candidate payload\n");
    // Arm the refusal — the real run would report FLOW-INT-18 for this tree.
    await writeFile(failMarker, "armed\n");

    const run = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: FIXED_NOW,
    });

    // RFC Design: a refused phase is reported with its rule id, exactly as
    // the real run would refuse; nothing is persisted for it.
    const correctnessEntry = run.prime?.phases?.find((p) => p.phase === "correctness-gate");
    expect(correctnessEntry?.outcome).toBe("refused");
    expect(correctnessEntry?.ruleId).toBe("FLOW-INT-18");
    expect(run.prime?.reason ?? "").toContain("FLOW-INT-18");
    const listing = await verdictStoreListing(repo);
    expect(
      listing.some((name) => name.startsWith("correctness-gate-")),
      "the refusing phase persisted a verdict — the AC-5 violation itself",
    ).toBe(false);
    // "for that phase" — phases that passed before it legitimately persist.
    expect(listing.some((name) => name.startsWith("review-evidence-gate-"))).toBe(true);
    expect(listing.some((name) => name.startsWith("repository-gate-"))).toBe(true);
    // A report whose correctness phase persisted nothing cannot claim primed.
    expect(run.prime?.status).toBe("skipped");
    // Priming never refuses: the refusal lives inside the prime report only.
    expect(errorDiagnostics(run)).toEqual([]);
  }, 40_000);

  it("regression pin: when no verdict can be persisted the report never claims primed", async () => {
    // RFC Execution as amended: "persistence re-verified after each phase;
    // top-level primed requires at least one verdict actually persisted."
    // The fixture makes persistence impossible — a plain file squats where
    // the verdict store directory must be — while every oracle passes. A
    // report of "primed" here would be a lie about reuse that can never happen.
    const world = await primeableWorld("reghonest");
    const common = await commonGitDir(ambientIo, world.repo);
    await mkdir(join(common, "forge"), { recursive: true });
    await writeFile(join(common, "forge", "phase-verdicts"), "squatter: not a directory\n");

    const progressLines: string[] = [];
    const run = await world.prime({ onProgress: (line) => progressLines.push(line) });

    // The core honesty pin: execution succeeded everywhere, yet nothing was
    // persisted — so the report must not claim primed.
    expect(run.prime?.status, "outcome dishonesty: primed reported with zero persisted verdicts").not.toBe("primed");
    expect(run.prime?.status).toBe("skipped");
    expect(run.prime?.reason ?? "", `the honesty skip should say why, got: ${run.prime?.reason}`).toMatch(/persist/i);
    // The oracle cost was genuinely paid — the skip is purely about persistence.
    expect(await world.gateHits()).toBe(1);
    expect(await world.correctnessHits()).toBe(1);
    // No phase may claim a persisted or reused outcome: whatever the vocabulary,
    // "ok"/"reused" assert store state that does not exist.
    for (const phase of REUSABLE_PHASES) {
      const reported = run.prime?.phases?.find((p) => p.phase === phase);
      expect(reported, `no per-phase entry for ${phase}`).toBeDefined();
      expect(reported?.outcome, `${phase} claims persistence that never happened`).toBe("not-persisted");
    }
    // The operator-visible trail acknowledges the persistence failure.
    expect(
      progressLines.some((line) => line.includes("could not be persisted")),
      `no operator-visible persistence-failure note; progress was: ${progressLines.join(" | ")}`,
    ).toBe(true);
    expect(errorDiagnostics(run)).toEqual([]);
  }, 40_000);
});
