/*
<MODULE_CONTRACT>
<purpose>RFC-0045 item 9 round-1 real-git flow.integrate regression coverage:
install-owned hook bytes and the governed→exempt marker transition never
enter develop through session integration (FLOW-INT-22, FLOW-INT-23).</purpose>
<non-goals><item>No generic flow.integrate topology coverage — flow-integrate.test.ts owns it.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0045: initial hook-authenticity integration refusal pins</item>
</CHANGE_SUMMARY>
*/

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-09T12:00:00Z");
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function plainRepo(): Promise<string> {
  const dir = await initRepo({ prefix: "flow-hook-auth-" });
  dirs.push(dir);
  await writeFile(join(dir, "forge.yaml"), 'schema: forge/config@1\nproject:\n  name: fixture\npaths: {}\nbindings:\n  schema: forge/bindings@1\n  commands: {}\n');
  await gitExec(dir, ["add", "forge.yaml"]);
  await gitExec(dir, ["commit", "-m", "chore: fixture"]);
  await gitExec(dir, ["branch", "develop", "HEAD"]);
  await gitExec(dir, ["switch", "develop"]);
  return dir;
}

async function sessionWithFiles(repo: string, slug: string, files: Record<string, string>) {
  const data = await openFlowBranch(repo, ambientIo, { kind: "session", slug, brief: null, owner: null, dryRun: false, now: NOW });
  dirs.push(data.worktree!);
  for (const [file, content] of Object.entries(files)) {
    await mkdir(join(data.worktree!, file.split("/").slice(0, -1).join("/")), { recursive: true });
    await writeFile(join(data.worktree!, file), content);
  }
  await gitExec(data.worktree!, ["add", ...Object.keys(files)]);
  const commit = await gitExec(data.worktree!, ["commit", "-m", "payload"]);
  expect(commit.exitCode).toBe(0);
  return data;
}

describe("flow.integrate hook authenticity ownership (RFC-0045 item 9 round-1)", () => {
  it("refuses FLOW-INT-22 when the branch modifies install-owned hook bytes", async () => {
    const repo = await plainRepo();
    const session = await sessionWithFiles(repo, "hook-bytes", {
      "hooks/flow-guard.sh": "#!/bin/sh\nexit 0\n",
    });
    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });
    expect(result.integrated).not.toBe(true);
    expect(JSON.stringify(result)).toContain("FLOW-INT-22");
  });

  it("refuses FLOW-INT-23 when the branch introduces forge.generated.yaml onto a governed develop", async () => {
    const repo = await plainRepo();
    const session = await sessionWithFiles(repo, "marker-transition", {
      "forge.generated.yaml": 'schema: "forge/generated@1"\ngenerator: "extract"\nsource: "werkstatt"\n',
    });
    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });
    expect(result.integrated).not.toBe(true);
    expect(JSON.stringify(result)).toContain("FLOW-INT-23");
  });

  it("a clean branch with neither violation integrates normally (control)", async () => {
    const repo = await plainRepo();
    const session = await sessionWithFiles(repo, "clean-control", {
      "docs/note.txt": "ordinary content\n",
    });
    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });
    expect(result.integrated).toBe(true);
  });
});
