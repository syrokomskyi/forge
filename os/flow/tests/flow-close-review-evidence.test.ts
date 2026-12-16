/*
<MODULE_CONTRACT>
<purpose>RFC-0081 AC-5 — the close lifecycle refuses the ready-to-integrate
transition for a frozen session lacking closable independent review evidence,
naming the RFC ids; committed conforming evidence carries the transition past
the review gate.</purpose>
<non-goals><item>Reviewer-selection closing rules live in os/rfc/tests/reviewer-selection.test.ts.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0081: close-lifecycle review enforcement probe</item></CHANGE_SUMMARY>
*/

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { closeFlowBranch } from "../handlers/flow-close.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function governedRepo(): Promise<string> {
  const repo = await initRepo({ prefix: "close-review-" });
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

async function implementationSession(repo: string, slug: string) {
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
  await writeFile(join(data.worktree!, "feature.ts"), "export const x = 1;\n");
  await gitExec(data.worktree!, ["add", "feature.ts"]);
  await gitExec(data.worktree!, ["commit", "-m", "implement: RFC-0099 — close review fixture"]);
  return data;
}

describe("RFC-0081 AC-5 close-time review enforcement", () => {
  it("a frozen session lacking closable review evidence refuses ready-to-integrate naming the RFC id", async () => {
    const repo = await governedRepo();
    const session = await implementationSession(repo, "close-no-review");
    const prepare = await closeFlowBranch(repo, ambientIo, { branch: session.branch!, phase: "prepare" });
    expect(prepare.diagnostics.filter((d) => d.severity === "error"), JSON.stringify(prepare.diagnostics)).toEqual([]);
    // the freeze captured the review requirement
    expect(prepare.plan!.evidenceRequirements).toEqual([{ rfcId: "RFC-0099", kind: "independent-review" }]);
    expect(prepare.plan!.evidenceGaps.length).toBeGreaterThan(0);

    const apply = await closeFlowBranch(repo, ambientIo, { branch: session.branch!, phase: "apply" });
    expect(apply.integrated).not.toBe(true);
    const refusal = apply.diagnostics.find((d) => d.ruleId === "FLOW-CLOSE-05");
    expect(refusal, JSON.stringify(apply.diagnostics)).toBeDefined();
    expect(refusal!.message).toContain("ready-to-integrate");
    expect(refusal!.message).toContain("RFC-0099");
    expect(refusal!.fixHint ?? "").toContain("close-time review workflow");
  }, 60_000);

  it("--prepare reports the evidence gap in the close plan before any transition is attempted", async () => {
    const repo = await governedRepo();
    const session = await implementationSession(repo, "close-gap-visible");
    const prepare = await closeFlowBranch(repo, ambientIo, { branch: session.branch!, phase: "prepare" });
    expect(prepare.plan!.evidenceGaps.some((g) => g.rfcId === "RFC-0099")).toBe(true);
  }, 60_000);

  it("a session without implementation claims carries no evidence requirements", async () => {
    const repo = await governedRepo();
    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "close-docs-only",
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

    const prepare = await closeFlowBranch(repo, ambientIo, { branch: session.branch!, phase: "prepare" });
    expect(prepare.plan!.evidenceRequirements).toEqual([]);
    expect(prepare.plan!.evidenceGaps).toEqual([]);
  }, 60_000);
});
