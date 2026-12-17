/*
<MODULE_CONTRACT>
<purpose>RFC-0081 AC-4 — flow.integrate --dry-run reports missing close-time review
evidence as a predictive FLOW-INT-21 refusal before any mutating step, naming the
close-time review workflow.</purpose>
<non-goals><item>Gate-time post-rebase review evaluation is exercised by flow-integrate-terminal-rfc and the rerun suites.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0081: predictive review-evidence dry-run probe</item></CHANGE_SUMMARY>
*/

import { mkdir, writeFile } from "node:fs/promises";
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
  const repo = await initRepo({ prefix: "flow-int-dryrun-review-" });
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

describe("flow.integrate --dry-run predictive review evidence (RFC-0081 AC-4)", () => {
  it("reports missing review evidence as a predictive refusal naming the close-time review workflow", async () => {
    const repo = await governedRepo();
    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "predictive-review",
      brief: null,
      owner: null,
      dryRun: false,
      now: NOW,
    });
    expect(session.opened).toBe(true);
    dirs.push(session.worktree!);
    await writeFile(join(session.worktree!, "feature.ts"), "export const x = 1;\n");
    await gitExec(session.worktree!, ["add", "feature.ts"]);
    const committed = await gitExec(session.worktree!, [
      "commit",
      "-m",
      "implement: RFC-0099 — predictive gate fixture",
    ]);
    expect(committed.exitCode).toBe(0);

    const result = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      now: NOW,
    });

    expect(result.integrated).toBe(false);
    const predictive = result.diagnostics.filter((d) => d.ruleId === "FLOW-INT-21");
    expect(predictive.length, JSON.stringify(result.diagnostics)).toBe(1);
    expect(predictive[0]!.fixHint ?? "").toContain("close-time review workflow");
    expect(predictive[0]!.fixHint ?? "").toContain("rfc.review.dispatch");
    expect((predictive[0]!.data as { predictive?: boolean } | undefined)?.predictive).toBe(true);
  }, 30_000);

  it("a docs-only session delta produces no predictive review refusal", async () => {
    const repo = await governedRepo();
    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "docs-only",
      brief: null,
      owner: null,
      dryRun: false,
      now: NOW,
    });
    expect(session.opened).toBe(true);
    dirs.push(session.worktree!);
    await mkdir(join(session.worktree!, "docs/frictions"), { recursive: true });
    await writeFile(join(session.worktree!, "docs/frictions/note.yaml"), "schema: friction@1\n");
    await gitExec(session.worktree!, ["add", "docs/frictions/note.yaml"]);
    await gitExec(session.worktree!, ["commit", "-m", "docs: friction note"]);

    const result = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      now: NOW,
    });

    expect(result.diagnostics.filter((d) => d.ruleId === "FLOW-INT-21"), JSON.stringify(result.diagnostics)).toEqual([]);
  }, 30_000);

  it("protected ignored state predicts the FLOW-INT-04 teardown refusal with its classification", async () => {
    const repo = await governedRepo();
    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "teardown-predict",
      brief: null,
      owner: null,
      dryRun: false,
      now: NOW,
    });
    expect(session.opened).toBe(true);
    dirs.push(session.worktree!);
    await mkdir(join(session.worktree!, "docs/frictions"), { recursive: true });
    await writeFile(join(session.worktree!, "docs/frictions/note.yaml"), "schema: friction@1\n");
    await writeFile(join(session.worktree!, ".gitignore"), "evidence-pile/\n");
    await gitExec(session.worktree!, ["add", "docs/frictions/note.yaml", ".gitignore"]);
    await gitExec(session.worktree!, ["commit", "-m", "docs: friction note"]);
    // Unrecognized ignored state — the taxonomy's fail-safe default is
    // protected, which refuses cleanup with FLOW-INT-04 in the real run.
    await mkdir(join(session.worktree!, "evidence-pile"), { recursive: true });
    await writeFile(join(session.worktree!, "evidence-pile/blob.bin"), "payload");

    const result = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      now: NOW,
    });

    const predicted = result.diagnostics.filter(
      (d) => d.ruleId === "FLOW-INT-04" && (d.data as { predictive?: boolean } | undefined)?.predictive === true,
    );
    expect(predicted.length, JSON.stringify(result.diagnostics)).toBe(1);
    expect(predicted[0]!.severity).toBe("warning");
    expect(predicted[0]!.message).toContain("evidence-pile");
    const gate = result.preflight?.gates.find((g) => g.gate === "teardown-safety");
    expect(gate?.verdict).toBe("warn");
  }, 30_000);

  it("a mission workpiece predicts the FLOW-INT-02 pnpm self-dirtying class", async () => {
    const repo = await governedRepo();
    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "mission-workpiece-predict",
      brief: null,
      owner: null,
      dryRun: false,
      now: NOW,
    });
    expect(session.opened).toBe(true);
    dirs.push(session.worktree!);
    await mkdir(join(session.worktree!, "docs/frictions"), { recursive: true });
    await writeFile(join(session.worktree!, "docs/frictions/note.yaml"), "schema: friction@1\n");
    await gitExec(session.worktree!, ["add", "docs/frictions/note.yaml"]);
    await gitExec(session.worktree!, ["commit", "-m", "docs: friction note"]);
    await mkdir(join(session.worktree!, "missions/warpgogol-m000999/workpiece"), { recursive: true });

    const result = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      now: NOW,
    });

    const predicted = result.diagnostics.filter(
      (d) => d.ruleId === "FLOW-INT-02" && (d.data as { predictive?: boolean } | undefined)?.predictive === true,
    );
    expect(predicted.length, JSON.stringify(result.diagnostics)).toBe(1);
    expect(predicted[0]!.severity).toBe("warning");
    expect(predicted[0]!.message).toContain("missions/warpgogol-m000999/workpiece");
  }, 30_000);

  it("a clean session teardown surface passes the teardown-safety gate", async () => {
    const repo = await governedRepo();
    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "teardown-clean",
      brief: null,
      owner: null,
      dryRun: false,
      now: NOW,
    });
    expect(session.opened).toBe(true);
    dirs.push(session.worktree!);
    await mkdir(join(session.worktree!, "docs/frictions"), { recursive: true });
    await writeFile(join(session.worktree!, "docs/frictions/note.yaml"), "schema: friction@1\n");
    await gitExec(session.worktree!, ["add", "docs/frictions/note.yaml"]);
    await gitExec(session.worktree!, ["commit", "-m", "docs: friction note"]);

    const result = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: true,
      now: NOW,
    });

    const gate = result.preflight?.gates.find((g) => g.gate === "teardown-safety");
    expect(gate?.verdict, JSON.stringify(result.diagnostics)).toBe("pass");
    expect(
      result.diagnostics.filter((d) => d.ruleId === "FLOW-INT-04"),
      JSON.stringify(result.diagnostics),
    ).toEqual([]);
  }, 30_000);
});
