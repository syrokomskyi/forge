/*
<MODULE_CONTRACT>
<purpose>RFC-0056 probes — the predictive preflight evaluation produces a
structured pass/refuse/warn/notEvaluated surface with stable rule ids (AC-2),
dry-run carries it before any mutating step (AC-1), real integration reuses the
same evaluation object (AC-3), and post-rebase evidence input divergence is
named explicitly (AC-4).</purpose>
<non-goals><item>Review-evidence detection semantics live in os/rfc/tests/review-evidence-gate.test.ts.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0090: AC-6 — content-validation and correctness-static join the vocabulary; correctness-gate stays notEvaluated</item><item>RFC-0056: structured preflight probes</item></CHANGE_SUMMARY>
*/

import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { evaluateIntegrationPreflight, PREFLIGHT_GATES } from "../integration-preflight.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function governedRepo(): Promise<string> {
  const repo = await initRepo({ prefix: "preflight-model-" });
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

describe("RFC-0056 AC-2 structured gate surface", () => {
  it("every gate carries pass/refuse/warn/notEvaluated with stable ids", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "preflight-surface");
    const evaluation = await evaluateIntegrationPreflight({
      worktree: session.worktree!,
      branch: session.branch!,
      io: ambientIo,
    });
    expect(evaluation.gates.length).toBe(PREFLIGHT_GATES.length);
    for (const gate of evaluation.gates) {
      expect(["pass", "refuse", "warn", "notEvaluated"]).toContain(gate.verdict);
      expect(PREFLIGHT_GATES).toContain(gate.gate);
    }
    // Mutation-bound gates are honestly unevaluated, never silently absent.
    for (const bound of ["rebase-outcome", "repository-gate", "correctness-gate"] as const) {
      expect(evaluation.gates.find((g) => g.gate === bound)?.verdict).toBe("notEvaluated");
    }
    // Observable gates evaluate for real.
    expect(evaluation.gates.find((g) => g.gate === "dirty-tree")?.verdict).toBe("pass");
    expect(evaluation.inputGeneration.headSha).toMatch(/^[0-9a-f]{40}$/);
  }, 30_000);

  it("missing review evidence refuses the review-evidence gate with FLOW-INT-21", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "preflight-review");
    await writeFile(join(session.worktree!, "feature.ts"), "export const x = 1;\n");
    await gitExec(session.worktree!, ["add", "feature.ts"]);
    await gitExec(session.worktree!, ["commit", "-m", "implement: RFC-0099 — preflight fixture"]);
    const evaluation = await evaluateIntegrationPreflight({
      worktree: session.worktree!,
      branch: session.branch!,
      io: ambientIo,
    });
    const review = evaluation.gates.find((g) => g.gate === "review-evidence");
    expect(review?.verdict).toBe("refuse");
    expect(review?.ruleId).toBe("FLOW-INT-21");
  }, 30_000);
});

describe("RFC-0056 AC-1/AC-2 dry-run carries the structured surface", () => {
  it("the dry-run envelope carries gates and a predictive refusal before mutation", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "dryrun-structure");
    await writeFile(join(session.worktree!, "feature.ts"), "export const x = 1;\n");
    await gitExec(session.worktree!, ["add", "feature.ts"]);
    await gitExec(session.worktree!, ["commit", "-m", "implement: RFC-0099 — dryrun fixture"]);

    const result = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      now: NOW,
    });
    expect(result.integrated).toBe(false);
    expect(result.preflight).toBeDefined();
    expect(result.preflight!.gates.length).toBe(PREFLIGHT_GATES.length);
    const verdicts = new Set(result.preflight!.gates.map((g) => g.verdict));
    expect(verdicts.has("refuse")).toBe(true);
    expect(verdicts.has("notEvaluated")).toBe(true);
    const review = result.preflight!.gates.find((g) => g.gate === "review-evidence");
    expect(review?.verdict).toBe("refuse");
    expect(review?.ruleId).toBe("FLOW-INT-21");
    // The predictive diagnostic is surfaced before any mutating step.
    expect(result.diagnostics.some((d) => d.ruleId === "FLOW-INT-21" && (d.data as { predictive?: boolean })?.predictive === true)).toBe(true);
  }, 30_000);

  it("a clean session dry-run reports pass verdicts for observable gates", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "dryrun-clean");
    await writeFile(join(session.worktree!, "feature.txt"), "x\n");
    await gitExec(session.worktree!, ["add", "feature.txt"]);
    await gitExec(session.worktree!, ["commit", "-m", "add feature"]);

    const result = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      now: NOW,
    });
    expect(result.preflight).toBeDefined();
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.preflight!.gates.find((g) => g.gate === "dirty-tree")?.verdict).toBe("pass");
    expect(result.preflight!.gates.find((g) => g.gate === "review-evidence")?.verdict).toBe("pass");
  }, 30_000);
});

describe("RFC-0090 AC-6 gate vocabulary", () => {
  it("contains content-validation and correctness-static", () => {
    expect(PREFLIGHT_GATES).toContain("content-validation");
    expect(PREFLIGHT_GATES).toContain("correctness-static");
    expect(PREFLIGHT_GATES).toContain("correctness-gate");
  });

  it("the dry-run evaluates both new gates and keeps correctness-gate notEvaluated", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "dryrun-vocabulary");
    await writeFile(join(session.worktree!, "feature.txt"), "x\n");
    await gitExec(session.worktree!, ["add", "feature.txt"]);
    await gitExec(session.worktree!, ["commit", "-m", "add feature"]);
    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: true, now: NOW });
    const verdict = (gate: string) => result.preflight!.gates.find((g) => g.gate === gate)?.verdict;
    expect(verdict("content-validation")).toBe("pass");
    expect(verdict("correctness-static")).toBe("pass");
    expect(verdict("correctness-gate")).toBe("notEvaluated");
    expect(result.preflight!.gates.map((g) => g.gate).sort()).toEqual([...PREFLIGHT_GATES].sort());
  }, 30_000);

  it("the real-run evaluation leaves both new gates to their own steps (notEvaluated, never pass)", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "realrun-vocabulary");
    const evaluation = await evaluateIntegrationPreflight({ worktree: session.worktree!, branch: session.branch!, io: ambientIo });
    for (const gate of ["content-validation", "correctness-static", "correctness-gate"] as const) {
      expect(evaluation.gates.find((g) => g.gate === gate)?.verdict).toBe("notEvaluated");
    }
  }, 30_000);
});
