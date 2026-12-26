/*
<MODULE_CONTRACT>
<purpose>RFC-0099 AC-3/AC-5/AC-7: flow.integrate --dry-run reports merge
topology first with the drop-the-merge escape, defers a friction.validate
refusal the rebase cures (F-0127) to the rebased candidate — predictive in the
dry-run, re-judged and passing in the real run — and labels review-evidence
refusals that remain while develop moved as pre-rebase predictions.</purpose>
<non-goals>
  <item>The validator verdicts are stubbed through the invoke port; friction.validate itself is covered by the friction probes.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0099 review r1 F-1/N-2: canonical-report evidence for the AC-7 downgrade, unrelated-file negative probe, real-run merge hint parity</item>
  <item>RFC-0099: AC-3/AC-5/AC-7 probes</item>
</CHANGE_SUMMARY>
*/

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import type { CommandRegistry, ForgeCommandDefinition, ForgeInvokeResult, ForgeRegisteredCommandInfo } from "../../../src/types.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";
import { continuumShape, rfcDoc, rfcPath } from "../../rfc/tests/terminal-fixtures.ts";

const NOW = new Date("2026-12-26T12:00:00Z");
const FRICTION = "docs/frictions/F-0001.yaml";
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
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(join(root, dirname(rel)), { recursive: true });
    await writeFile(join(root, rel), content);
  }
}

async function commitAll(root: string, message: string, files: Record<string, string>): Promise<void> {
  await writeAll(root, files);
  await gitExec(root, ["add", "-A"]);
  const r = await gitExec(root, ["commit", "-q", "-m", message]);
  expect(r.exitCode).toBe(0);
}

async function sessionRepo(slug: string, extra: Record<string, string> = {}) {
  const repo = await initRepo({ prefix: "dryrun-prerebase-" });
  dirs.push(repo);
  await writeAll(repo, {
    "forge.yaml": "schema: forge/config@1\nproject:\n  name: fixture\npaths: {}\nbindings:\n  schema: forge/bindings@1\n  commands: {}\n  paths:\n    reviewsDir: docs/reviews\n",
    ...continuumShape(),
    [rfcPath("RFC-0020")]: rfcDoc({ id: "RFC-0020", status: "accepted" }),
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

describe("RFC-0099 AC-3: merge topology is refused first with the drop-the-merge escape", () => {
  it("a branch that merged develop refuses FLOW-INT-21 before the review and terminal gates", async () => {
    const { repo, worktree, branch } = await sessionRepo("merged-develop");
    await commitAll(worktree, "fix: tighten the preview", { "packages/app/src/index.ts": "export const x = 2;\n" });
    const rfc0004 = (await readFile(join(repo, rfcPath("RFC-0004")), "utf8")).replace("THE preview SHALL show the listing", "THE card SHALL be the listing");
    await commitAll(repo, "docs(rfcs): reword terminal RFC-0004 on develop", { [rfcPath("RFC-0004")]: rfc0004 });
    expect((await gitExec(worktree, ["merge", "--no-ff", "-q", "-m", "Merge develop", "develop"])).exitCode).toBe(0);
    const merge = (await gitExec(worktree, ["rev-parse", "HEAD"])).stdout.trim();

    const dry = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: true, now: NOW });
    const topology = dry.preflight!.gates.find((g) => g.gate === "merge-topology");
    expect(topology?.verdict).toBe("refuse");
    expect(topology?.ruleId).toBe("FLOW-INT-21");
    const firstError = dry.diagnostics.find((d) => d.severity === "error");
    expect(firstError?.ruleId).toBe("FLOW-INT-21");
    expect((firstError?.data as { gate?: string })?.gate).toBe("merge-topology");
    expect(firstError?.fixHint).toContain(`drop merge ${merge.slice(0, 12)}`);
    expect(firstError?.fixHint).toContain("flow.integrate rebases the branch onto develop by itself");
    expect(firstError?.fixHint).not.toContain("git revert");
    // the terminal verdict on the merge commit never advises a revert either
    for (const d of dry.diagnostics.filter((x) => x.ruleId === "FLOW-INT-22")) expect(d.fixHint ?? "").not.toContain("git revert");

    const real = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: false, now: NOW });
    expect(real.integrated).toBe(false);
    const refused = real.diagnostics.find((d) => d.ruleId === "FLOW-INT-21");
    expect(topology?.message).toContain(refused!.message);
    expect(refused?.fixHint).toBe(topology?.fixHint);
  }, 60_000);
});

describe("RFC-0099 AC-5: a friction-registry repair on develop does not block an older session (F-0127)", () => {
  const brokenRegistryInvoke = (worktree: string) =>
    (async (name: string) => {
      if (name !== "friction.validate") return { ok: true, exitCode: 0 } as ForgeInvokeResult;
      const registry = await readFile(join(worktree, FRICTION), "utf8");
      return (registry.includes("measureKind: bogus")
        ? { ok: false, exitCode: 1, summary: "F-0001: measureKind 'bogus' is not in the vocabulary" }
        : { ok: true, exitCode: 0 }) as ForgeInvokeResult;
    }) as never;

  it("the dry-run warns predictively and the real integrate succeeds after its own rebase", async () => {
    const { repo, worktree, branch } = await sessionRepo("friction-repair", { [FRICTION]: "id: F-0001\nmeasureKind: bogus\n" });
    await commitAll(worktree, "fix: tighten the preview", { "packages/app/src/index.ts": "export const x = 2;\n" });
    await commitAll(repo, "fix(frictions): repair the measureKind vocabulary", { [FRICTION]: "id: F-0001\nmeasureKind: code-change\n" });
    const port = { invoke: brokenRegistryInvoke(worktree), invokeRoot: worktree, commandRegistry: registry(["friction.validate"]) };

    const dry = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: true, now: NOW, ...port });
    const gate = dry.preflight!.gates.find((g) => g.gate === "content-validation");
    expect(gate?.verdict).toBe("warn");
    expect(gate?.ruleId).toBe("FLOW-INT-14");
    expect(gate?.message).toContain("un-rebased branch");
    expect(gate?.message).toContain("rebases first");
    expect((gate?.data as { preRebase?: unknown }).preRebase).toBeDefined();
    expect(dry.diagnostics.some((d) => d.ruleId === "FLOW-INT-14" && d.severity === "error")).toBe(false);

    const real = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: false, now: NOW, ...port });
    expect(real.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(real.integrated).toBe(true);
    expect((await gitExec(repo, ["show", `develop:${FRICTION}`])).stdout).toContain("measureKind: code-change");
  }, 90_000);

  it("a violation the rebase does not cure is refused on the rebased candidate", async () => {
    const { repo, worktree, branch } = await sessionRepo("friction-uncured", { [FRICTION]: "id: F-0001\nmeasureKind: bogus\n" });
    await commitAll(worktree, "fix: tighten the preview", { "packages/app/src/index.ts": "export const x = 2;\n" });
    await commitAll(repo, "docs(frictions): record F-0002", { "docs/frictions/F-0002.yaml": "id: F-0002\nmeasureKind: code-change\n" });
    const port = { invoke: brokenRegistryInvoke(worktree), invokeRoot: worktree, commandRegistry: registry(["friction.validate"]) };
    const developBefore = (await gitExec(repo, ["rev-parse", "develop"])).stdout.trim();
    const real = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: false, now: NOW, ...port });
    expect(real.integrated).toBe(false);
    const refused = real.diagnostics.find((d) => d.ruleId === "FLOW-INT-14");
    expect(refused?.message).toContain("on the rebased candidate");
    expect((await gitExec(repo, ["rev-parse", "develop"])).stdout.trim()).toBe(developBefore);
  }, 90_000);

  it("the branch's own registry violation still refuses FLOW-INT-14", async () => {
    const { repo, worktree, branch } = await sessionRepo("friction-own", { [FRICTION]: "id: F-0001\nmeasureKind: code-change\n" });
    await commitAll(worktree, "docs(frictions): record F-0002", { "docs/frictions/F-0002.yaml": "id: F-0002\nmeasureKind: bogus\n" });
    await commitAll(repo, "fix(frictions): touch the registry on develop", { [FRICTION]: "id: F-0001\nmeasureKind: code-change\nnote: x\n" });
    const invoke = (async (name: string) =>
      (name === "friction.validate" ? { ok: false, exitCode: 1, summary: "F-0002: bogus" } : { ok: true, exitCode: 0 }) as ForgeInvokeResult) as never;
    const port = { invoke, invokeRoot: worktree, commandRegistry: registry(["friction.validate"]) };
    const dry = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: true, now: NOW, ...port });
    const gate = dry.preflight!.gates.find((g) => g.gate === "content-validation");
    expect(gate?.verdict).toBe("refuse");
    expect(gate?.ruleId).toBe("FLOW-INT-14");
    const real = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: false, now: NOW, ...port });
    expect(real.integrated).toBe(false);
    expect(real.diagnostics.some((d) => d.ruleId === "FLOW-INT-14")).toBe(true);
  }, 90_000);
});

describe("RFC-0099 AC-7: remaining review-evidence refusals are labelled pre-rebase", () => {
  async function unreviewedBranch(slug: string) {
    const s = await sessionRepo(slug);
    await commitAll(s.worktree, "fix: tighten the preview\n\nX-RFC: RFC-0020", {
      "packages/app/src/index.ts": "export const x = 2;\n",
      [rfcPath("RFC-0020")]: rfcDoc({ id: "RFC-0020", status: "accepted", title: "refined on the branch" }),
    });
    return s;
  }

  it("carries data.preRebase and names the rebase escape when develop moved", async () => {
    const { repo, branch } = await unreviewedBranch("review-moved");
    await commitAll(repo, "chore: unrelated develop move", { "notes/develop.txt": "moved\n" });
    const dry = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: true, now: NOW });
    const gate = dry.preflight!.gates.find((g) => g.gate === "review-evidence");
    expect(gate?.verdict).toBe("refuse");
    expect(gate?.ruleId).toBe("FLOW-INT-21");
    expect(gate?.message).toContain("judged on the un-rebased branch");
    expect(gate?.fixHint).toContain("rebases onto develop by itself");
    expect((gate?.data as { preRebase?: { fork?: string } }).preRebase?.fork).toMatch(/^[0-9a-f]{40}$/);
  }, 60_000);

  it("warns instead of refusing when develop's own delta adds a canonical report binding the refused RFC", async () => {
    const { repo, branch } = await unreviewedBranch("review-supplied");
    await commitAll(repo, "docs(reviews): land a review on develop", {
      "docs/reviews/code/app/review-2026-12-26-11-00-app.md": "---\nreviewId: REVIEW-X\nrfcIds:\n- RFC-0020\n---\n\n# review\n",
    });
    const dry = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: true, now: NOW });
    const gate = dry.preflight!.gates.find((g) => g.gate === "review-evidence");
    expect(gate?.verdict).toBe("warn");
    expect(gate?.ruleId).toBe("FLOW-INT-21");
    expect((gate?.data as { rebaseMaySupplyEvidence?: boolean }).rebaseMaySupplyEvidence).toBe(true);
    expect(dry.diagnostics.some((d) => d.ruleId === "FLOW-INT-21" && d.severity === "warning")).toBe(true);
  }, 60_000);

  it("an unrelated file under the reviews directory on develop keeps the refusal (review r1 F-1)", async () => {
    const { repo, branch } = await unreviewedBranch("review-unrelated");
    await commitAll(repo, "docs(reviews): readme and another RFC's review", {
      "docs/reviews/README.md": "reviews\n",
      "docs/reviews/code/app/review-2026-12-26-11-05-app.md": "---\nreviewId: REVIEW-Y\nrfcIds:\n- RFC-0038\n---\n\n# review\n",
    });
    const dry = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: true, now: NOW });
    const gate = dry.preflight!.gates.find((g) => g.gate === "review-evidence");
    expect(gate?.verdict).toBe("refuse");
    expect(gate?.message).toContain("judged on the un-rebased branch");
    expect((gate?.data as { rebaseMaySupplyEvidence?: boolean }).rebaseMaySupplyEvidence).toBeUndefined();
  }, 60_000);

  it("a report outside the canonical <reviewsDir>/code/<module>/ path keeps the refusal (review r2 F-3)", async () => {
    const { repo, branch } = await unreviewedBranch("review-noncanonical");
    await commitAll(repo, "docs(reviews): scratch report", {
      "docs/reviews/scratch/review-2026-12-26-11-00-app.md": "---\nreviewId: REVIEW-Z\nrfcIds:\n- RFC-0020\n---\n\n# review\n",
    });
    const dry = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: true, now: NOW });
    expect(dry.preflight!.gates.find((g) => g.gate === "review-evidence")?.verdict).toBe("refuse");
  }, 60_000);

  it("a develop report binding only some of the refused RFCs keeps the refusal (review r2 F-2)", async () => {
    const { repo, worktree, branch } = await unreviewedBranch("review-partial");
    await commitAll(worktree, "fix: second change\n\nX-RFC: RFC-0021", { "packages/app/src/index.ts": "export const x = 3;\n" });
    await commitAll(repo, "docs(reviews): land a review on develop", {
      "docs/reviews/code/app/review-2026-12-26-11-00-app.md": "---\nreviewId: REVIEW-X\nrfcIds:\n- RFC-0020\n---\n\n# review\n",
    });
    const dry = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: true, now: NOW });
    const gate = dry.preflight!.gates.find((g) => g.gate === "review-evidence");
    expect((gate?.data as { requiredReviews?: string[] }).requiredReviews).toEqual(["RFC-0020", "RFC-0021"]);
    expect(gate?.verdict).toBe("refuse");
  }, 60_000);

  it("is unchanged when develop did not move", async () => {
    const { repo, branch } = await unreviewedBranch("review-still");
    const dry = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: true, now: NOW });
    const gate = dry.preflight!.gates.find((g) => g.gate === "review-evidence");
    expect(gate?.verdict).toBe("refuse");
    expect(gate?.message).not.toContain("un-rebased");
    expect((gate?.data as { preRebase?: unknown }).preRebase).toBeUndefined();
  }, 60_000);
});
