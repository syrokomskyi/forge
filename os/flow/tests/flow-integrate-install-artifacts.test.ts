/*
<MODULE_CONTRACT>
<purpose>RFC-0036 AC-2/AC-3 and RFC-0082 AC-5 — install artifacts under node_modules neither refuse integration nor block worktree teardown; deep services/* node_modules residue is regenerable at removal.</purpose>
<non-goals><item>No general disposable-dirt matrix — dirty-classify.posix.test.ts owns classification.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0036/RFC-0082: install-artifact integration probes</item></CHANGE_SUMMARY>
*/

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const ARTIFACT = "node_modules/.pnpm/robots-parser@3.0.1/node_modules/robots-parser/.gitignore";
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function governedRepo(): Promise<string> {
  const repo = await initRepo({ prefix: "flow-int-install-" });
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

async function commitIn(worktree: string, file: string, content: string): Promise<void> {
  await writeFile(join(worktree, file), content);
  await gitExec(worktree, ["add", file]);
  const result = await gitExec(worktree, ["commit", "-m", `add ${file}`]);
  expect(result.exitCode).toBe(0);
}

async function writeArtifact(root: string, rel = ARTIFACT): Promise<void> {
  await mkdir(join(root, rel, ".."), { recursive: true });
  await writeFile(join(root, rel), "*\n");
}

describe("flow.integrate install artifacts (RFC-0036/RFC-0082)", () => {
  it("AC-2: an untracked package-shipped .gitignore under node_modules is cleaned instead of FLOW-INT-01", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "install-artifact-clean");
    await commitIn(session.worktree!, "candidate.txt", "candidate\n");
    await writeArtifact(session.worktree!);

    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });

    expect(result.diagnostics.filter((d) => d.ruleId === "FLOW-INT-01")).toEqual([]);
    expect(result.integrated, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.cleaned).toEqual([ARTIFACT]);
  }, 30_000);

  it("AC-3: the same untracked artifact in the primary does not refuse FLOW-INT-03", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "install-artifact-primary");
    await commitIn(session.worktree!, "candidate.txt", "candidate\n");
    await writeArtifact(repo);

    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });

    expect(result.diagnostics.filter((d) => d.ruleId === "FLOW-INT-03")).toEqual([]);
    expect(result.integrated, JSON.stringify(result.diagnostics)).toBe(true);
    expect(await ambientIo.exists(join(repo, ARTIFACT))).toBe(true);
  }, 30_000);

  it("RFC-0082 AC-5: ignored services/*/node_modules residue is regenerable and does not block teardown", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "deep-node-modules");
    await commitIn(session.worktree!, ".gitignore", "services/*/node_modules/\n");
    await commitIn(session.worktree!, "candidate.txt", "candidate\n");
    const residue = "services/api/node_modules/pkg/package.json";
    await mkdir(join(session.worktree!, "services/api/node_modules/pkg"), { recursive: true });
    await writeFile(join(session.worktree!, residue), '{"name":"pkg"}\n');

    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });

    expect(result.integrated, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.cleanedUp, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.diagnostics.filter((d) => d.ruleId === "FLOW-INT-04")).toEqual([]);
  }, 30_000);
});
