/*
<MODULE_CONTRACT>
<purpose>RFC-0090 AC-1/AC-2/AC-7: flow.integrate --dry-run evaluates the real
preflight's content validators — a FLOW-INT-13 refusal is predicted with the
real run's message before any mutation, an evidence dependent (RFC-0088) is
listed with its deleted path, and a validator that dirties the worktree is
reported as a FLOW-INT-02 warning.</purpose>
<non-goals>
  <item>The validator verdicts are stubbed through the invoke port; rfc.validate itself is covered by the rfc handler probes.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0090: AC-1/AC-2/AC-7 probes</item>
</CHANGE_SUMMARY>
*/

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import type { CommandRegistry, ForgeCommandDefinition, ForgeInvokeResult, ForgeRegisteredCommandInfo } from "../../../src/types.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";
import { continuumShape, rfcDoc, rfcPath } from "../../rfc/tests/terminal-fixtures.ts";

const NOW = new Date("2026-12-22T12:00:00Z");
const TEST_FILE = "packages/app/test/marketplace-preview.test.ts";
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

function registry(names: string[]): CommandRegistry {
  return {
    listCommandNames: () => names,
    listCommands: () => names.map((name) => ({ name, provider: "workspace", description: "", scope: "workspace", flags: {} }) as ForgeRegisteredCommandInfo),
    getCommand: (name: string) => (names.includes(name) ? ({ name } as ForgeCommandDefinition) : undefined),
  };
}

async function writeAll(root: string, files: Record<string, string>): Promise<void> {
  const { mkdir } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(join(root, dirname(rel)), { recursive: true });
    await writeFile(join(root, rel), content);
  }
}

/** Governed develop carrying the Continuum terminal RFC, plus an open session. */
async function sessionRepo(slug: string, extra: Record<string, string> = {}) {
  const repo = await initRepo({ prefix: "dryrun-content-" });
  dirs.push(repo);
  await writeAll(repo, {
    "forge.yaml": "schema: forge/config@1\nproject:\n  name: fixture\npaths: {}\nbindings:\n  schema: forge/bindings@1\n  commands: {}\n  paths:\n    reviewsDir: docs/reviews\n",
    ...continuumShape(),
    ...extra,
  });
  await gitExec(repo, ["add", "-A"]);
  await gitExec(repo, ["commit", "-m", "governed fixture"]);
  await gitExec(repo, ["branch", "develop", "HEAD"]);
  await gitExec(repo, ["switch", "develop"]);
  const data = await openFlowBranch(repo, ambientIo, { kind: "session", slug, brief: null, owner: null, dryRun: false, now: NOW });
  expect(data.opened).toBe(true);
  dirs.push(data.worktree!);
  return { repo, worktree: data.worktree!, branch: data.branch! };
}

describe("RFC-0090 AC-1: the dry-run predicts the real FLOW-INT-13 refusal", () => {
  it("content-validation refuses with the real run's rule and message before any mutation", async () => {
    const { repo, worktree, branch } = await sessionRepo("content-refusal", { [rfcPath("RFC-0020")]: rfcDoc({ id: "RFC-0020", status: "draft" }) });
    await writeAll(worktree, { [rfcPath("RFC-0020")]: rfcDoc({ id: "RFC-0020", status: "draft", title: "edited" }) });
    await gitExec(worktree, ["commit", "-am", "docs: edit RFC-0020"]);
    const invoke = async (name: string) =>
      (name === "rfc.validate" ? { ok: false, exitCode: 1, summary: "RFC-0020: 1 error" } : { ok: true, exitCode: 0 }) as ForgeInvokeResult;
    const port = { invoke: invoke as never, invokeRoot: worktree, commandRegistry: registry(["rfc.validate"]) };
    const developBefore = (await gitExec(repo, ["rev-parse", "develop"])).stdout.trim();
    const headBefore = (await gitExec(worktree, ["rev-parse", "HEAD"])).stdout.trim();

    const dry = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: true, now: NOW, ...port });
    const gate = dry.preflight!.gates.find((g) => g.gate === "content-validation");
    expect(gate?.verdict).toBe("refuse");
    expect(gate?.ruleId).toBe("FLOW-INT-13");
    expect((gate?.data as { targets?: string[] }).targets).toEqual(["RFC-0020"]);
    const predicted = dry.diagnostics.find((d) => d.ruleId === "FLOW-INT-13");
    expect((predicted?.data as { predictive?: boolean })?.predictive).toBe(true);
    // nothing moved
    expect((await gitExec(repo, ["rev-parse", "develop"])).stdout.trim()).toBe(developBefore);
    expect((await gitExec(worktree, ["rev-parse", "HEAD"])).stdout.trim()).toBe(headBefore);

    const real = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: false, now: NOW, ...port });
    expect(real.integrated).toBe(false);
    const refused = real.diagnostics.find((d) => d.ruleId === "FLOW-INT-13");
    expect(refused?.message).toBe(gate?.message);
    expect(refused?.message).toBe(predicted?.message);
  }, 60_000);
});

describe("RFC-0090 AC-2: dependents are listed", () => {
  it("a deleted evidence path of an unchanged terminal RFC refuses and names RFC and path", async () => {
    const { repo, worktree, branch } = await sessionRepo("content-dependent");
    await gitExec(worktree, ["rm", "-q", TEST_FILE]);
    await gitExec(worktree, ["commit", "-m", "chore: drop the preview page"]);
    const invoke = async (name: string, flags?: Record<string, unknown>) =>
      (name === "rfc.validate" && flags?.["id"] === "RFC-0004"
        ? { ok: false, exitCode: 1, summary: "V-59" }
        : { ok: true, exitCode: 0 }) as ForgeInvokeResult;
    const dry = await integrateFlowBranch(repo, ambientIo, {
      branch,
      dryRun: true,
      now: NOW,
      invoke: invoke as never,
      invokeRoot: worktree,
      commandRegistry: registry(["rfc.validate"]),
    });
    const gate = dry.preflight!.gates.find((g) => g.gate === "content-validation");
    expect(gate?.verdict).toBe("refuse");
    expect((gate?.data as { dependents?: unknown }).dependents).toEqual([{ rfcId: "RFC-0004", deletedPath: TEST_FILE }]);
    expect(gate?.message).toContain(`the branch deletes ${TEST_FILE}, which RFC-0004 names as evidence`);
  }, 60_000);
});

describe("RFC-0090 AC-7: a self-dirtying validator is a FLOW-INT-02 warning", () => {
  it("names the changed path", async () => {
    const { repo, worktree, branch } = await sessionRepo("content-dirty");
    await writeAll(worktree, { "notes.txt": "x\n" });
    await gitExec(worktree, ["add", "notes.txt"]);
    await gitExec(worktree, ["commit", "-m", "chore: notes"]);
    const invoke = async (name: string) => {
      if (name === "friction.validate") await writeFile(join(worktree, "stray-output.json"), "{}\n");
      return { ok: true, exitCode: 0 } as ForgeInvokeResult;
    };
    const dry = await integrateFlowBranch(repo, ambientIo, {
      branch,
      dryRun: true,
      now: NOW,
      invoke: invoke as never,
      invokeRoot: worktree,
      commandRegistry: registry(["friction.validate"]),
    });
    const gate = dry.preflight!.gates.find((g) => g.gate === "content-validation");
    expect(gate?.verdict).toBe("warn");
    expect(gate?.ruleId).toBe("FLOW-INT-02");
    expect(gate?.message).toContain("stray-output.json");
    expect(dry.diagnostics.some((d) => d.ruleId === "FLOW-INT-02" && d.severity === "warning" && d.message.includes("stray-output.json"))).toBe(true);
  }, 60_000);
});
