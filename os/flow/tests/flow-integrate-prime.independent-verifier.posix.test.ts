/*
<MODULE_CONTRACT>
<purpose>Independent clean-context acceptance verification for RFC-0095 — every
assertion derived from the RFC text alone (docs/rfcs/rfc-0095-prime-integration-
phase-verdicts-from-an-up-to-date-dry-run.md), never from the implementation
team's own probes. The tuple derivation below re-computes the RFC-named inputs
({freezeFingerprint, branchTip, rebaseBase, gateScriptSha256}, RFC "Context";
worktreeFreeze + develop tip, RFC "Design") and performs the real run's lookup
mechanic by hand, so a priming writer that persists under a divergent tuple
fails here even when the implementer's own probes pass.</purpose>
<non-goals><item>No patching of the implementation — a contradiction with the RFC text is reported, not fixed.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0095 high-tier independent acceptance probes AC-1..AC-6 plus the RFC-implied adversarial angles (mid-run branch change, post-prime develop move, gate-script identity)</item></CHANGE_SUMMARY>
*/

import { chmod, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { makeBusinessContext } from "../../../src/tests/helpers/business-test.ts";
import { integrateFlowBranch, runFlowIntegrate } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { commonGitDir } from "../registry.ts";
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

const NOW = new Date("2026-12-24T12:00:00Z");
const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

// ---------------------------------------------------------------------------
// Fixture scaffolding — the throwaway-repo pattern shared across the flow
// suites (duplication file-locally is the sanctioned harness shape).
// ---------------------------------------------------------------------------

async function governedRepo(): Promise<string> {
  const dir = await initRepo({ prefix: "flow-prime-ind-" });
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

/** Counting integration gate, committed on develop before the session opens
 * (a later develop move would otherwise strand the branch behind the tip). */
async function installCommittedCountingGate(repo: string, log: string, extraScriptLines = ""): Promise<void> {
  await mkdir(join(repo, "hooks"), { recursive: true });
  const hook = join(repo, "hooks", "integration-gate.sh");
  await writeFile(
    hook,
    `#!/bin/sh\necho gate >> ${JSON.stringify(log)}\n${extraScriptLines}exit 0\n`,
  );
  await chmod(hook, 0o755);
  await gitExec(repo, ["add", "hooks/integration-gate.sh"]);
  const commit = await gitExec(repo, ["commit", "-m", "test: install counting integration gate"]);
  if (commit.exitCode !== 0) throw new Error(`hook commit failed: ${commit.stderr}`);
}

/**
 * Untracked + ignored integration gate written AFTER the session exists —
 * never committed, so overwriting its bytes moves neither develop nor any
 * index. That isolates the gateScriptSha256 tuple axis: RFC-0095 "Context"
 * keys every verdict on the script bytes, and this fixture can mutate those
 * bytes with zero git-visible side effects. The `/hooks/` ignore line lands
 * in the fixture's already-untracked self-ignoring .gitignore, invisible to
 * every dirt scan (porcelain never lists ignored paths as untracked).
 */
async function installUntrackedCountingGate(repo: string, log: string, variant: string): Promise<void> {
  const gitignore = join(repo, ".gitignore");
  const current = await readFile(gitignore, "utf8");
  if (!current.includes("/hooks/")) await writeFile(gitignore, `${current}/hooks/\n`);
  await mkdir(join(repo, "hooks"), { recursive: true });
  const hook = join(repo, "hooks", "integration-gate.sh");
  await writeFile(
    hook,
    `#!/bin/sh\n# gate variant ${variant}\necho gate >> ${JSON.stringify(log)}\nexit 0\n`,
  );
  await chmod(hook, 0o755);
}

/** Correctness shim counting only real (non---static) gate invocations; with
 * failMarker present the non-static run reports a failing gate verdict. */
async function installCountingCorrectnessForge(repo: string, log: string, failMarker?: string): Promise<void> {
  const bin = join(repo, "node_modules", ".bin", "forge");
  const passJson = '{"command":"correctness.gate","mode":"warn","status":"pass","bundlePath":null,"violations":[],"weakenings":[],"acceptedWeakening":null}';
  const failJson = '{"command":"correctness.gate","mode":"warn","status":"fail","bundlePath":null,"violations":[{"rule":"CORR-GATE-01","severity":"error","message":"fixture correctness violation"}],"weakenings":[],"acceptedWeakening":null}';
  await writeFile(
    bin,
    [
      "#!/bin/sh",
      'if [ "$1" = "correctness.gate" ]; then',
      '  case " $* " in',
      '    *" --static "*)',
      `      echo '${passJson}'`,
      "      exit 0",
      "      ;;",
      "  esac",
      `  echo correctness >> ${JSON.stringify(log)}`,
      ...(failMarker !== undefined
        ? [
            `  if [ -f ${JSON.stringify(failMarker)} ]; then`,
            `    echo '${failJson}'`,
            "    exit 1",
            "  fi",
          ]
        : []),
      `  echo '${passJson}'`,
      "  exit 0",
      "fi",
      'echo "fake forge: unsupported $*" >&2',
      "exit 64",
      "",
    ].join("\n"),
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

async function revParse(repo: string, rev: string): Promise<string> {
  const result = await gitExec(repo, ["rev-parse", rev]);
  if (result.exitCode !== 0) throw new Error(`rev-parse ${rev} failed: ${result.stderr}`);
  return result.stdout.trim();
}

// ---------------------------------------------------------------------------
// RFC-0095-independent tuple derivation. The RFC pins: the frozen tuple
// { freezeFingerprint, branchTip, rebaseBase, gateScriptSha256 } ("Context");
// freezeFingerprint = worktreeFreeze(branchWorktree), branchTip, rebaseBase =
// develop tip ("Design"); the repository-gate extra string
// `mode=${gateModeEnv};target=${target};engine=${engine.source}` through
// resolveGateEngine, and the correctness CLI path hashing ("Design").
// ---------------------------------------------------------------------------

const HEX64 = /^[0-9a-f]{64}$/;

async function deriveTupleInputs(repo: string, worktree: string, branch: string, phase: ReusableIntegratePhase) {
  const branchTip = await revParse(repo, branch);
  const rebaseBase = await revParse(repo, "develop");
  const freezeFingerprint = await worktreeFreeze(worktree);
  let gateScriptSha256: string;
  if (phase === "review-evidence-gate") {
    gateScriptSha256 = await scriptIdentitySha256(ambientIo, REVIEW_EVIDENCE_GATE_SCRIPT_PATH);
  } else if (phase === "repository-gate") {
    const engine = await resolveGateEngine(worktree, repo, ambientIo);
    gateScriptSha256 = await scriptIdentitySha256(
      ambientIo,
      join(repo, "hooks", "integration-gate.sh"),
      `mode=legacy;target=develop;engine=${engine.source}`,
    );
  } else {
    gateScriptSha256 = await scriptIdentitySha256(
      ambientIo,
      join(repo, "node_modules", ".bin", "forge"),
    );
  }
  return { freezeFingerprint, branchTip, rebaseBase, gateScriptSha256 };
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
  await installCommittedCountingGate(repo, gateLog);
  await installCountingCorrectnessForge(repo, correctnessLog);
  const session = await openSession(repo, prefix);
  await commitIn(session.worktree!, "candidate.txt", "candidate\n");
  return { repo, session, gateLog, correctnessLog };
}

const PHASES: ReusableIntegratePhase[] = ["review-evidence-gate", "repository-gate", "correctness-gate"];

describe("RFC-0095 independent acceptance — flow.integrate --dry-run --prime", () => {
  it("AC-1: priming persists one pass verdict per phase under the tuple the real run computes", async () => {
    const { repo, session } = await setupPrimeableIntegration("ind-ac1");

    // Independently captured pre-run git evidence (RFC: the tuple binds the
    // branch tip and the develop tip as the real run's rev-parse would read them).
    const tipBefore = await revParse(repo, session.branch!);
    const developBefore = await revParse(repo, "develop");

    const dryRun = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: NOW,
    });

    // RFC "Output": status primed, the tuple fields on the report, one entry per phase.
    expect(dryRun.integrated).toBe(false);
    expect(dryRun.prime?.status).toBe("primed");
    expect(dryRun.prime?.branchTip).toBe(tipBefore);
    expect(dryRun.prime?.rebaseBase).toBe(developBefore);
    expect(dryRun.prime?.gateMode).toBe("legacy");
    for (const phase of PHASES) {
      const entry = dryRun.prime?.phases?.find((p) => p.phase === phase);
      expect(entry, `prime report misses ${phase}`).toBeDefined();
      expect(entry?.outcome).toBe("ok");
    }

    // Exactly one pass verdict per phase in <git-common-dir>/forge/phase-verdicts/.
    const files = await verdictFiles(repo);
    expect(files.length).toBe(3);
    const storeDir = join(repo, ".git", "forge", "phase-verdicts");
    const common = await commonGitDir(ambientIo, repo);
    for (const phase of PHASES) {
      const matching = files.filter((name) => name.startsWith(`${phase}-`));
      expect(matching.length, `${phase}: expected exactly one verdict file, saw ${matching.join(",")}`).toBe(1);
      const record = JSON.parse(await readFile(join(storeDir, matching[0]!), "utf8"));
      expect(record.schema).toBe("forge/phase-verdict@1");
      expect(record.verdict).toBe("pass");

      // The tuple components, each independently derived from RFC-named sources:
      // branch tip / develop tip through git rev-parse, fingerprint through a
      // fresh worktreeFreeze of the unchanged session tree.
      const expected = await deriveTupleInputs(repo, session.worktree!, session.branch!, phase);
      expect(record.inputs.freezeFingerprint, `${phase} fingerprint`).toBe(expected.freezeFingerprint);
      expect(record.inputs.freezeFingerprint).toMatch(HEX64);
      expect(record.inputs.branchTip, `${phase} branchTip`).toBe(tipBefore);
      expect(record.inputs.rebaseBase, `${phase} rebaseBase`).toBe(developBefore);
      // gateScriptSha256 is a tuple component of its own (RFC "Context") —
      // present, 64-hex, and equal to the independently hashed script identity.
      expect(record.inputs.gateScriptSha256, `${phase} gateScriptSha256`).toMatch(HEX64);
      expect(record.inputs.gateScriptSha256, `${phase} gateScriptSha256 value`).toBe(expected.gateScriptSha256);
      // No tuple component beyond the four the RFC names.
      expect(Object.keys(record.inputs).sort()).toEqual(
        ["branchTip", "freezeFingerprint", "gateScriptSha256", "rebaseBase"].sort(),
      );

      // The file sits under the key the real run's lookup computes for these
      // exact inputs — otherwise the reuse path would never find it.
      expect(matching[0]).toBe(`${phase}-${phaseVerdictKey(record.inputs)}.json`);

      // Strongest end-to-end reading of "under the tuple the real run computes":
      // perform the real run's lookup primitive with the independently derived
      // inputs — it must hit, not merely find a same-named file.
      const hit = await readPhaseVerdict(ambientIo, common, phase, expected);
      expect(hit, `${phase}: real-run lookup with independently derived tuple misses`).not.toBeNull();
      expect(hit?.verdict).toBe("pass");
    }

    // A dry-run mutates nothing: tips unchanged, no error diagnostics.
    expect(await revParse(repo, session.branch!)).toBe(tipBefore);
    expect(await revParse(repo, "develop")).toBe(developBefore);
    expect(dryRun.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  }, 30_000);

  it("AC-2: the real integration right after priming reuses all three verdicts with reused true", async () => {
    const { repo, session, gateLog, correctnessLog } = await setupPrimeableIntegration("ind-ac2");

    const dryRun = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: NOW,
    });
    expect(dryRun.prime?.status).toBe("primed");
    expect(await countLines(gateLog)).toBe(1);
    expect(await countLines(correctnessLog)).toBe(1);

    const progress: string[] = [];
    const real = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
      onProgress: (m) => progress.push(m),
    });

    expect(real.diagnostics.filter((diagnostic) => diagnostic.severity === "error")).toEqual([]);
    expect(real.integrated).toBe(true);
    // No oracle paid twice: the counting fakes were never invoked again.
    expect(await countLines(gateLog)).toBe(1);
    expect(await countLines(correctnessLog)).toBe(1);
    // RFC "Real run": phaseTimings mark reused phases with reused: true and recordedAt.
    for (const phase of PHASES) {
      const entry = real.phaseTimings!.find((timing) => timing.phase === phase);
      expect(entry, `missing phaseTiming for ${phase}`).toBeDefined();
      expect(entry?.reused, `${phase} must be reused`).toBe(true);
      expect(typeof entry?.recordedAt, `${phase} must carry recordedAt`).toBe("string");
      // RFC "Real run": the onProgress line "reusing pass verdict recorded at …"
      // is the operator-visible proof — one per phase.
      expect(
        progress.some((m) => m.includes(phase) && m.includes("reusing pass verdict recorded at")),
        `no operator-visible reuse line for ${phase}; saw: ${progress.join(" | ")}`,
      ).toBe(true);
    }
  }, 30_000);

  it("AC-3a: develop moved — priming skips with the reason, persists nothing, never errors", async () => {
    const { repo, session, gateLog, correctnessLog } = await setupPrimeableIntegration("ind-ac3a");
    // Advance develop beyond the point the session branched from. (The RFC's
    // "the branch lacks the develop tip" phrasing is the same precondition —
    // the RFC's own example reason covers both with one sentence:
    // "develop moved: branch does not contain develop tip <sha>".)
    await writeFile(join(repo, "develop-moved.txt"), "develop moved\n");
    await gitExec(repo, ["add", "develop-moved.txt"]);
    const commit = await gitExec(repo, ["commit", "-m", "advance develop"]);
    if (commit.exitCode !== 0) throw new Error(`develop commit failed: ${commit.stderr}`);
    const developTip = await revParse(repo, "develop");

    const dryRun = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: NOW,
    });

    expect(dryRun.prime?.status).toBe("skipped");
    expect(typeof dryRun.prime?.reason).toBe("string");
    // RFC example reason: "develop moved: branch does not contain develop tip <sha>".
    expect(dryRun.prime?.reason).toContain("develop moved");
    expect(dryRun.prime?.reason).toContain(developTip.slice(0, 8));
    // THE SHALL: persist no verdict.
    expect(await verdictFiles(repo)).toEqual([]);
    // The skip precedes the gates — no oracle cost is paid for a skipped prime.
    expect(await countLines(gateLog)).toBe(0);
    expect(await countLines(correctnessLog)).toBe(0);
    // "any failure skips priming, never refuses" — the skip is not an error
    // diagnostic, and this case carries no preflight refusal either.
    expect(dryRun.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(dryRun.integrated).toBe(false);
  }, 30_000);

  it("AC-3b: dirty worktree — priming skips with a reason, persists nothing", async () => {
    const { repo, session, gateLog, correctnessLog } = await setupPrimeableIntegration("ind-ac3b");
    await writeFile(join(session.worktree!, "uncommitted-work.txt"), "dirty\n");

    // RFC precondition 1: "an RFC-0090 refusal is reported as usual" — so the
    // baseline is the plain dry-run on the same dirty tree. Whatever errors
    // THAT reports are the preflight's own; priming may not add to them.
    const plain = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      now: NOW,
    });
    const plainErrors = plain.diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => `${d.ruleId}:${d.message}`);
    expect(plain.prime).toBeUndefined();

    const dryRun = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: NOW,
    });

    expect(dryRun.prime?.status).toBe("skipped");
    expect(typeof dryRun.prime?.reason).toBe("string");
    expect((dryRun.prime?.reason ?? "").length).toBeGreaterThan(0);
    expect(await verdictFiles(repo)).toEqual([]);
    expect(await countLines(gateLog)).toBe(0);
    expect(await countLines(correctnessLog)).toBe(0);
    // "any failure skips priming, never refuses": the prime run's error
    // diagnostics are byte-identical to the non-prime dry-run's — priming
    // manufactured none of its own. (The dirty-tree refusal itself is the
    // RFC-0090 predictive preflight output both runs share.)
    const primeErrors = dryRun.diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => `${d.ruleId}:${d.message}`);
    expect(primeErrors).toEqual(plainErrors);
    // And every one of them is predictive preflight output, never a prime-path verdict.
    for (const diagnostic of dryRun.diagnostics.filter((d) => d.severity === "error")) {
      expect((diagnostic.data as { predictive?: boolean } | undefined)?.predictive).toBe(true);
    }
  }, 30_000);

  it("AC-4: a branch-tip move between priming and the real run re-executes every phase", async () => {
    const { repo, session, gateLog, correctnessLog } = await setupPrimeableIntegration("ind-ac4");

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

    // The branch tip moves. (RFC names "branch tip or worktree fingerprint";
    // in a clean integrable tree the fingerprint is a pure function of the
    // committed content, so any fingerprint change that still integrates
    // arrives exactly through a tip-moving commit — the tip move is the only
    // realizable clean-tree reading. The orthogonal rebaseBase axis is
    // covered by the post-prime develop-move probe below.)
    await commitIn(session.worktree!, "second.txt", "second commit moves the tip\n");

    const progress: string[] = [];
    const real = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
      onProgress: (m) => progress.push(m),
    });

    expect(real.diagnostics.filter((diagnostic) => diagnostic.severity === "error")).toEqual([]);
    expect(real.integrated).toBe(true);
    // "THE real run SHALL execute every phase again and reuse nothing."
    expect(await countLines(gateLog)).toBe(2);
    expect(await countLines(correctnessLog)).toBe(2);
    for (const phase of PHASES) {
      const entry = real.phaseTimings!.find((timing) => timing.phase === phase);
      expect(entry, `missing phaseTiming for ${phase}`).toBeDefined();
      expect(entry?.reused, `${phase} must not be reused after the tip move`).not.toBe(true);
    }
    expect(progress.some((m) => m.includes("reusing pass verdict"))).toBe(false);
  }, 30_000);

  it("AC-5: a refusing correctness-gate persists no verdict for that phase and reports FLOW-INT-18", async () => {
    const repo = await governedRepo();
    const gateLog = join(repo, "gate-invocations.log");
    const correctnessLog = join(repo, "correctness-invocations.log");
    const failMarker = join(repo, ".ind-ac5-fail-correctness");
    await installCommittedCountingGate(repo, gateLog);
    await installCountingCorrectnessForge(repo, correctnessLog, failMarker);
    const session = await openSession(repo, "ind-ac5");
    await commitIn(session.worktree!, "candidate.txt", "candidate\n");
    // The correctness gate will refuse (the real run would report FLOW-INT-18).
    await writeFile(failMarker, "fail\n");

    const dryRun = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: NOW,
    });

    // RFC "Design": a refused phase is reported with its rule id, exactly as
    // the real run would refuse; nothing is persisted for it.
    const phaseEntry = dryRun.prime?.phases?.find((p) => p.phase === "correctness-gate");
    expect(phaseEntry?.outcome).toBe("refused");
    expect(phaseEntry?.ruleId).toBe("FLOW-INT-18");
    expect(dryRun.prime?.reason ?? "").toContain("FLOW-INT-18");
    const files = await verdictFiles(repo);
    expect(files.some((name) => name.startsWith("correctness-gate-")), "the refusing phase must persist nothing").toBe(false);
    // "for that phase" — the two phases that passed before it legitimately persist.
    expect(files.some((name) => name.startsWith("review-evidence-gate-"))).toBe(true);
    expect(files.some((name) => name.startsWith("repository-gate-"))).toBe(true);
    // The prime report cannot be "primed" when a phase persisted nothing — the
    // only other reading the report shape admits is "skipped".
    expect(dryRun.prime?.status).toBe("skipped");
    // Priming never refuses: on an otherwise clean, up-to-date branch the
    // refusing phase lives only inside the prime report — the dry-run carries
    // no error diagnostics at all.
    expect(
      dryRun.diagnostics.filter((d) => d.severity === "error"),
      `priming manufactured error diagnostics: ${JSON.stringify(dryRun.diagnostics)}`,
    ).toEqual([]);
  }, 30_000);

  it("AC-6: --prime without --dry-run throws a usage error; with --dry-run it does not", async () => {
    const { repo, session } = await setupPrimeableIntegration("ind-ac6");

    // RFC "CLI surface": --prime is valid only together with --dry-run;
    // otherwise the command throws a usage Error (a programmer error, not an
    // integration outcome — no FLOW id is invented for it).
    await expect(
      runFlowIntegrate(
        { argv: [], flags: { branch: session.branch!, prime: true } },
        makeBusinessContext(repo),
      ),
    ).rejects.toThrow(/--dry-run/);

    // The thrown usage error is a plain Error — it must not surface as an
    // integration refusal carrying a FLOW-07/FLOW-INT diagnostic payload.
    const thrown = await runFlowIntegrate(
      { argv: [], flags: { branch: session.branch!, prime: true } },
      makeBusinessContext(repo),
    ).then(
      () => null,
      (error: unknown) => error,
    );
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).not.toMatch(/FLOW-INT-\d/);
    expect((thrown as Error).message).not.toMatch(/FLOW-07/);

    // With --dry-run the same flag combination is accepted — no throw.
    const accepted = await runFlowIntegrate(
      { argv: [], flags: { branch: session.branch!, prime: true, "dry-run": true } },
      makeBusinessContext(repo),
    );
    expect(accepted.data?.prime?.status).toBe("primed");

    // The module declares the flag (RFC probe surface: flow.module.ts carries "prime").
    const moduleSource = await readFile(
      join(import.meta.dirname, "..", "flow.module.ts"),
      "utf8",
    );
    expect(moduleSource).toContain("prime");
  }, 30_000);

  it("nonGoal pin: the default dry-run without --prime runs no oracle and persists nothing", async () => {
    // RFC nonGoals: "No change to the default dry-run: without --prime it
    // stays the RFC-0090 predictive preflight and runs no oracle." On a clean
    // primeable branch a plain dry-run must leave the verdict store empty and
    // never invoke the gate hook or the real (non-static) correctness oracle.
    const { repo, session, gateLog, correctnessLog } = await setupPrimeableIntegration("ind-nongoal");

    const dryRun = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      now: NOW,
    });

    expect(dryRun.prime).toBeUndefined();
    expect(dryRun.integrated).toBe(false);
    expect(await verdictFiles(repo)).toEqual([]);
    expect(await countLines(gateLog)).toBe(0);
    expect(await countLines(correctnessLog)).toBe(0);
  }, 30_000);

  it("ADV-lock: priming takes no integration lock — a live foreign holder does not block it", async () => {
    // RFC "Execution": "It takes no integration lock." If priming passed
    // through the lock machinery at all, a live foreign holder would make it
    // wait or refuse; the correct outcome is a successful prime with the
    // foreign lock file untouched.
    const { repo, session, gateLog, correctnessLog } = await setupPrimeableIntegration("ind-advlock");
    const { hostname } = await import("node:os");
    const { INTEGRATE_LOCK_RELATIVE_PATH } = await import("../registry.ts");
    const common = await commonGitDir(ambientIo, repo);
    await mkdir(join(common, "forge"), { recursive: true });
    const lockPath = join(common, INTEGRATE_LOCK_RELATIVE_PATH);
    const holderBytes = JSON.stringify({ pid: process.pid, host: hostname(), at: new Date().toISOString() });
    await writeFile(lockPath, holderBytes);

    const dryRun = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: NOW,
      // A held lock refuses fast when machinery does consult it — this run
      // must never even look.
      lockWaitMs: 1,
    });

    expect(dryRun.prime?.status).toBe("primed");
    expect((await verdictFiles(repo)).length).toBe(3);
    expect(await countLines(gateLog)).toBe(1);
    expect(await countLines(correctnessLog)).toBe(1);
    expect(dryRun.diagnostics.filter((d) => d.ruleId === "FLOW-INT-08")).toEqual([]);
    // The foreign holder's lock file is untouched — priming neither stole,
    // broke, nor rewrote it.
    expect(await readFile(lockPath, "utf8")).toBe(holderBytes);
  }, 30_000);

  it("ADV-1: a commit landing in the worktree DURING priming deletes the written entries and skips", async () => {
    // RFC "Execution": after the gates the tuple is re-checked; if the tip or
    // the fingerprint changed during the run, the entries written are deleted
    // and the report is skipped with reason "branch changed during priming".
    // The concurrent writer here is the counting gate hook itself: mid-run it
    // commits inside the session worktree, exactly the race the RFC describes
    // (priming takes no integration lock). The hook is untracked+ignored and
    // installed after the session opened, so installing it moves nothing.
    const repo = await governedRepo();
    const gateLog = join(repo, "gate-invocations.log");
    const correctnessLog = join(repo, "correctness-invocations.log");
    const sabotageLog = join(repo, "sabotage-commit.log");
    await installCountingCorrectnessForge(repo, correctnessLog);
    const session = await openSession(repo, "ind-adv1");
    await commitIn(session.worktree!, "candidate.txt", "candidate\n");
    const gitignore = await readFile(join(repo, ".gitignore"), "utf8");
    if (!gitignore.includes("/hooks/")) await writeFile(join(repo, ".gitignore"), `${gitignore}/hooks/\n`);
    await mkdir(join(repo, "hooks"), { recursive: true });
    const hook = join(repo, "hooks", "integration-gate.sh");
    await writeFile(
      hook,
      [
        "#!/bin/sh",
        `echo gate >> ${JSON.stringify(gateLog)}`,
        // The concurrent writer: a commit lands on the session branch while
        // priming is inside its gate ladder.
        `(cd ${JSON.stringify(session.worktree!)} && echo concurrent >> prime-sabotage.txt && git add prime-sabotage.txt && git commit -q -m "concurrent session write" > ${JSON.stringify(sabotageLog)} 2>&1)`,
        "exit 0",
        "",
      ].join("\n"),
    );
    await chmod(hook, 0o755);

    const tipBefore = await revParse(repo, session.branch!);
    const dryRun = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      prime: true,
      now: NOW,
    });

    // The sabotage premise must hold: the branch tip really moved mid-run.
    expect(await revParse(repo, session.branch!)).not.toBe(tipBefore);
    // RFC: report skipped, reason names the branch change.
    expect(dryRun.prime?.status).toBe("skipped");
    expect(dryRun.prime?.reason).toContain("branch changed during priming");
    // RFC: the entries written during this run are deleted — the store holds
    // nothing after the mid-run move (all three phases passed and wrote
    // before the re-check, so zero files proves the deletion covered all three).
    expect(await verdictFiles(repo)).toEqual([]);
    // The gates themselves DID run — the re-check happens after them (RFC
    // ordering), so priming paid the oracle cost and then discarded it.
    expect(await countLines(gateLog)).toBe(1);
    expect(await countLines(correctnessLog)).toBe(1);
    // Never a refusal.
    expect(dryRun.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  }, 30_000);

  it("ADV-2: develop moving AFTER priming makes every primed entry unreachable — the real run re-executes", async () => {
    // RFC "Execution": priming takes no integration lock; a concurrent move of
    // develop changes rebaseBase for this branch and makes the primed entry
    // unreachable, "which is the correct outcome". End-to-end: prime, advance
    // develop, integrate — the real run rebases onto the new develop and must
    // re-execute every phase.
    const { repo, session, gateLog, correctnessLog } = await setupPrimeableIntegration("ind-adv2");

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

    // Develop moves after priming — the rebaseBase half of every tuple dies.
    await writeFile(join(repo, "develop-moved.txt"), "develop moved after priming\n");
    await gitExec(repo, ["add", "develop-moved.txt"]);
    const commit = await gitExec(repo, ["commit", "-m", "advance develop after priming"]);
    if (commit.exitCode !== 0) throw new Error(`develop commit failed: ${commit.stderr}`);

    const progress: string[] = [];
    const real = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
      onProgress: (m) => progress.push(m),
    });

    expect(real.diagnostics.filter((diagnostic) => diagnostic.severity === "error")).toEqual([]);
    expect(real.integrated).toBe(true);
    // The mechanism the RFC names: the real run rebases onto the new develop.
    expect(real.rebased).toBe(true);
    // Every phase re-executed; nothing was reused.
    expect(await countLines(gateLog)).toBe(2);
    expect(await countLines(correctnessLog)).toBe(2);
    for (const phase of PHASES) {
      const entry = real.phaseTimings!.find((timing) => timing.phase === phase);
      expect(entry, `missing phaseTiming for ${phase}`).toBeDefined();
      expect(entry?.reused, `${phase} must not be reused after develop moved`).not.toBe(true);
    }
    expect(progress.some((m) => m.includes("reusing pass verdict"))).toBe(false);
  }, 30_000);

  it("ADV-3: a gate-script change between priming and the real run re-executes only the repository gate", async () => {
    // RFC "Context": gateScriptSha256 is a tuple component of its own — a gate
    // script change must invalidate the repository-gate verdict while the
    // review-evidence and correctness tuples (whose script identities did not
    // move) keep reusing. The untracked+ignored hook isolates exactly this
    // axis: overwriting its bytes moves no ref, no index, no fingerprint.
    const repo = await governedRepo();
    const gateLog = join(repo, "gate-invocations.log");
    const correctnessLog = join(repo, "correctness-invocations.log");
    await installCountingCorrectnessForge(repo, correctnessLog);
    const session = await openSession(repo, "ind-adv3");
    await commitIn(session.worktree!, "candidate.txt", "candidate\n");
    await installUntrackedCountingGate(repo, gateLog, "one");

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

    // The script bytes change; nothing else in the tuple inputs does.
    await installUntrackedCountingGate(repo, gateLog, "two");
    expect(await revParse(repo, session.branch!)).toBe(dryRun.prime?.branchTip);
    expect(await revParse(repo, "develop")).toBe(dryRun.prime?.rebaseBase);

    const real = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
    });

    expect(real.diagnostics.filter((diagnostic) => diagnostic.severity === "error")).toEqual([]);
    expect(real.integrated).toBe(true);
    // Repository-gate re-executed (its script identity moved)…
    expect(await countLines(gateLog)).toBe(2);
    const gateEntry = real.phaseTimings!.find((timing) => timing.phase === "repository-gate");
    expect(gateEntry?.reused, "repository-gate must re-execute when its script bytes change").not.toBe(true);
    // …while the two phases whose script identities are unchanged reuse.
    expect(await countLines(correctnessLog)).toBe(1);
    for (const phase of ["review-evidence-gate", "correctness-gate"] as const) {
      const entry = real.phaseTimings!.find((timing) => timing.phase === phase);
      expect(entry?.reused, `${phase} must still reuse — its tuple did not move`).toBe(true);
    }
  }, 30_000);

  it("ADV-4: a correctness-cli change between priming and the real run re-executes only the correctness gate", async () => {
    // The symmetric axis to ADV-3: the correctness phase hashes the authority
    // cli bytes into its gateScriptSha256 (RFC "Design": "resolveIntegrationAuthority
    // and the correctness CLI path hashing"). Rewriting those bytes must kill
    // only the correctness verdict; the repository-gate and review-evidence
    // tuples never carried those bytes.
    const { repo, session, gateLog, correctnessLog } = await setupPrimeableIntegration("ind-adv4");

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

    // Rewrite the correctness cli bytes — a comment-only change still moves
    // the sha256 of the script identity; the shim semantics stay passing.
    const cli = join(repo, "node_modules", ".bin", "forge");
    const bytes = await readFile(cli, "utf8");
    await writeFile(cli, `# correctness cli variant two\n${bytes}`);
    await chmod(cli, 0o755);
    expect(await revParse(repo, session.branch!)).toBe(dryRun.prime?.branchTip);
    expect(await revParse(repo, "develop")).toBe(dryRun.prime?.rebaseBase);

    const real = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
    });

    expect(real.diagnostics.filter((diagnostic) => diagnostic.severity === "error")).toEqual([]);
    expect(real.integrated).toBe(true);
    // correctness-gate re-executed (its script identity moved)…
    expect(await countLines(correctnessLog)).toBe(2);
    const correctnessEntry = real.phaseTimings!.find((timing) => timing.phase === "correctness-gate");
    expect(correctnessEntry?.reused, "correctness-gate must re-execute when the cli bytes change").not.toBe(true);
    // …the other two phases reuse — their tuples never carried the cli bytes.
    expect(await countLines(gateLog)).toBe(1);
    for (const phase of ["review-evidence-gate", "repository-gate"] as const) {
      const entry = real.phaseTimings!.find((timing) => timing.phase === phase);
      expect(entry?.reused, `${phase} must still reuse — its tuple did not move`).toBe(true);
    }
  }, 30_000);
});
