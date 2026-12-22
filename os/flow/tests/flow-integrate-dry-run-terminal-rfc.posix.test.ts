/*
<MODULE_CONTRACT>
<purpose>RFC-0090 AC-3: flow.integrate --dry-run refuses FLOW-INT-22 through the
review-evidence gate when a branch commit mutates a terminal RFC or names one
in an X-RFC trailer — before any mutating step.</purpose>
<non-goals>
  <item>The terminal scan itself is covered by the RFC-0031/RFC-0088 probes.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0090: AC-3 probe</item>
</CHANGE_SUMMARY>
*/

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";
import { continuumShape, rfcPath } from "../../rfc/tests/terminal-fixtures.ts";

const NOW = new Date("2026-12-22T12:00:00Z");
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function session(slug: string) {
  const repo = await initRepo({ prefix: "dryrun-terminal-" });
  dirs.push(repo);
  const files: Record<string, string> = {
    "forge.yaml": "schema: forge/config@1\nproject:\n  name: fixture\npaths: {}\nbindings:\n  schema: forge/bindings@1\n  commands: {}\n  paths:\n    reviewsDir: docs/reviews\n",
    ...continuumShape(),
  };
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(join(repo, dirname(rel)), { recursive: true });
    await writeFile(join(repo, rel), content);
  }
  await gitExec(repo, ["add", "-A"]);
  await gitExec(repo, ["commit", "-m", "governed fixture"]);
  await gitExec(repo, ["branch", "develop", "HEAD"]);
  await gitExec(repo, ["switch", "develop"]);
  const data = await openFlowBranch(repo, ambientIo, { kind: "session", slug, brief: null, owner: null, dryRun: false, now: NOW });
  expect(data.opened).toBe(true);
  dirs.push(data.worktree!);
  return { repo, worktree: data.worktree!, branch: data.branch! };
}

async function dryRunReview(repo: string, branch: string) {
  const developBefore = (await gitExec(repo, ["rev-parse", "develop"])).stdout.trim();
  const dry = await integrateFlowBranch(repo, ambientIo, { branch, dryRun: true, now: NOW });
  expect((await gitExec(repo, ["rev-parse", "develop"])).stdout.trim()).toBe(developBefore);
  expect(dry.integrated).toBe(false);
  return { dry, gate: dry.preflight!.gates.find((g) => g.gate === "review-evidence") };
}

describe("RFC-0090 AC-3: the dry-run refuses FLOW-INT-22", () => {
  it("a semantic edit of a terminal RFC", async () => {
    const { repo, worktree, branch } = await session("terminal-edit");
    const file = join(worktree, rfcPath("RFC-0004"));
    await writeFile(file, (await readFile(file, "utf8")).replace("THE preview SHALL show the listing", "THE card SHALL be the listing"));
    await gitExec(worktree, ["commit", "-am", "docs: reword RFC-0004 AC-12"]);
    const { dry, gate } = await dryRunReview(repo, branch);
    expect(gate?.verdict).toBe("refuse");
    expect(gate?.ruleId).toBe("FLOW-INT-22");
    expect(dry.diagnostics.some((d) => d.ruleId === "FLOW-INT-22" && (d.data as { predictive?: boolean })?.predictive === true)).toBe(true);
  }, 60_000);

  it("an X-RFC trailer naming a terminal RFC", async () => {
    const { repo, worktree, branch } = await session("terminal-claim");
    await writeFile(join(worktree, "packages/app/src/index.ts"), "export const x = 2;\n");
    await gitExec(worktree, ["commit", "-am", "fix: preview\n\nX-RFC: RFC-0004"]);
    const { gate } = await dryRunReview(repo, branch);
    expect(gate?.verdict).toBe("refuse");
    expect(gate?.ruleId).toBe("FLOW-INT-22");
    expect(gate?.message).toContain("RFC-0004");
  }, 60_000);
});
