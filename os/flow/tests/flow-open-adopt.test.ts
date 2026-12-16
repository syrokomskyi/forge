/*
<MODULE_CONTRACT>
<purpose>RFC-0036 AC-5/AC-6 — flow.open --adopt registers existing unregistered auto branches in place or by creating the missing worktree, and refuses non-auto or already registered branches with FLOW-OPEN-13.</purpose>
<non-goals><item>No integrate-gate judgment of adopted commits — adoption is topology registration only.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0036: branch adoption acceptance probes</item></CHANGE_SUMMARY>
*/

import { writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { canonicalRepoDir } from "../../../src/utils/repo-path.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { commonGitDir, readRegistry } from "../registry.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const BRANCH = "auto/session-261216-01-completed-work";
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 15_000);

async function governedRepo(): Promise<string> {
  const repo = await initRepo({ prefix: "flow-open-adopt-" });
  dirs.push(repo);
  await writeFile(join(repo, "forge.yaml"), 'schema: "forge/workspace@1"\n');
  await gitExec(repo, ["add", "forge.yaml"]);
  await gitExec(repo, ["commit", "-m", "governed marker"]);
  await gitExec(repo, ["branch", "develop", "HEAD"]);
  await gitExec(repo, ["switch", "develop"]);
  return repo;
}

async function createOrphanBranch(repo: string, branch = BRANCH): Promise<string> {
  await gitExec(repo, ["switch", "-c", branch, "develop"]);
  await writeFile(join(repo, "completed.txt"), "completed on the orphan branch\n");
  await gitExec(repo, ["add", "completed.txt"]);
  const commit = await gitExec(repo, ["commit", "-m", "completed work"]);
  expect(commit.exitCode).toBe(0);
  const tip = (await gitExec(repo, ["rev-parse", "HEAD"])).stdout.trim();
  await gitExec(repo, ["switch", "develop"]);
  return tip;
}

async function adopt(repo: string, branch: string) {
  return openFlowBranch(repo, ambientIo, {
    kind: "",
    slug: "",
    brief: null,
    owner: null,
    adopt: branch,
    dryRun: false,
    now: NOW,
  });
}

describe("flow.open --adopt (RFC-0036)", () => {
  it("AC-5: creates a worktree for an unregistered auto branch and registers it without changing commits", async () => {
    const repo = await governedRepo();
    const tip = await createOrphanBranch(repo);

    const data = await adopt(repo, BRANCH);
    if (data.worktree !== null) dirs.push(data.worktree);

    expect(data.diagnostics).toEqual([]);
    expect(data.opened).toBe(true);
    expect(data.branch).toBe(BRANCH);
    expect(data.worktree).toBe(canonicalRepoDir(join(dirname(repo), `${basename(repo)}@${BRANCH.replaceAll("/", "-")}`)));
    expect(await ambientIo.exists(join(data.worktree!, "completed.txt"))).toBe(true);
    expect((await gitExec(repo, ["rev-parse", BRANCH])).stdout.trim()).toBe(tip);

    const registry = await readRegistry(ambientIo, await commonGitDir(ambientIo, repo));
    const entry = registry.branches.find((item) => item.name === BRANCH);
    expect(entry).toMatchObject({
      kind: "session",
      base: "develop",
      worktree: data.worktree,
      owner: { kind: "session", id: "unspecified" },
    });
  }, 15_000);

  it("AC-5: registers an existing unregistered worktree in place", async () => {
    const repo = await governedRepo();
    await createOrphanBranch(repo);
    const manual = join(dirname(repo), `${basename(repo)}@manual-adopt`);
    dirs.push(manual);
    const add = await gitExec(repo, ["worktree", "add", manual, BRANCH]);
    expect(add.exitCode).toBe(0);

    const data = await adopt(repo, BRANCH);

    expect(data.diagnostics).toEqual([]);
    expect(data.opened).toBe(true);
    expect(data.worktree).toBe(canonicalRepoDir(manual));
    const registry = await readRegistry(ambientIo, await commonGitDir(ambientIo, repo));
    expect(registry.branches.find((item) => item.name === BRANCH)?.worktree).toBe(canonicalRepoDir(manual));
  }, 15_000);

  it("AC-6: refuses a non-auto branch and an already registered branch with FLOW-OPEN-13 naming the reason", async () => {
    const repo = await governedRepo();
    await gitExec(repo, ["branch", "feature/completed", "develop"]);

    const nonAuto = await adopt(repo, "feature/completed");
    expect(nonAuto.opened).toBe(false);
    expect(nonAuto.diagnostics[0]).toMatchObject({ ruleId: "FLOW-OPEN-13", severity: "error" });
    expect(nonAuto.diagnostics[0]?.message).toContain("not an auto/ branch");

    const registered = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "already-open",
      brief: null,
      owner: null,
      dryRun: false,
      now: NOW,
    });
    if (registered.worktree !== null) dirs.push(registered.worktree);
    expect(registered.opened).toBe(true);
    const duplicate = await adopt(repo, registered.branch!);
    expect(duplicate.opened).toBe(false);
    expect(duplicate.diagnostics[0]).toMatchObject({ ruleId: "FLOW-OPEN-13", severity: "error" });
    expect(duplicate.diagnostics[0]?.message).toContain("already registered");
  }, 15_000);

  it("refuses --adopt combined with --kind or --slug before consulting git", async () => {
    const repo = await governedRepo();
    const data = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "",
      brief: null,
      owner: null,
      adopt: BRANCH,
      dryRun: false,
      now: NOW,
    });
    expect(data.opened).toBe(false);
    expect(data.diagnostics[0]?.ruleId).toBe("FLOW-OPEN-10");
    expect(data.diagnostics[0]?.message).toContain("incompatible");
  }, 15_000);
});
