/*
<MODULE_CONTRACT>
<purpose>RFC-0054 AC-4 wiring probes — flow.open enters sessions into the
authoritative lifecycle as active, flow.status projects the machine-readable
classification, and a successful flow.integrate lands the terminal integrated
transition.</purpose>
<non-goals><item>The close-manifest machinery probes live in session-lifecycle.test.ts; close orchestration belongs to RFC-0055.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0054: command wiring and status projection probes</item></CHANGE_SUMMARY>
*/

import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { collectFlowStatus } from "../handlers/flow-status.ts";
import { readLifecycle } from "../session-lifecycle.ts";
import { commonGitDir } from "../registry.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function governedRepo(): Promise<string> {
  const repo = await initRepo({ prefix: "lifecycle-wiring-" });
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

describe("RFC-0054 lifecycle wiring (AC-4)", () => {
  it("flow.open records the active state and flow.status projects it", async () => {
    const repo = await governedRepo();
    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "lifecycle-open",
      brief: null,
      owner: null,
      dryRun: false,
      now: NOW,
    });
    expect(session.opened).toBe(true);
    dirs.push(session.worktree!);

    const common = await commonGitDir(ambientIo, repo);
    const record = await readLifecycle(ambientIo, common, session.branch!);
    expect(record).not.toBeNull();
    expect(record!.state).toBe("active");

    const status = (await collectFlowStatus(repo, ambientIo, {})).data;
    const projected = status.branches.find((b) => b.name === session.branch);
    expect(projected).toBeDefined();
    expect(projected!.lifecycle.state).toBe("active");
    expect(projected!.lifecycle.migrated).toBe(true);
    expect(projected!.lifecycle.terminal).toBe(false);
  }, 30_000);

  it("a successful integrate lands the terminal integrated lifecycle state", async () => {
    const repo = await governedRepo();
    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "lifecycle-integrate",
      brief: null,
      owner: null,
      dryRun: false,
      now: NOW,
    });
    expect(session.opened).toBe(true);
    dirs.push(session.worktree!);
    await writeFile(join(session.worktree!, "feature.txt"), "x\n");
    await gitExec(session.worktree!, ["add", "feature.txt"]);
    await gitExec(session.worktree!, ["commit", "-m", "add feature"]);

    const result = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!,
      dryRun: false,
      now: NOW,
    });
    expect(result.integrated, JSON.stringify(result.diagnostics)).toBe(true);

    const common = await commonGitDir(ambientIo, repo);
    const record = await readLifecycle(ambientIo, common, session.branch!);
    expect(record).not.toBeNull();
    expect(record!.state).toBe("integrated");
    expect(record!.history.some((h) => h.to === "integrating")).toBe(true);

    const status = (await collectFlowStatus(repo, ambientIo, {})).data;
    const projected = status.branches.find((b) => b.name === session.branch);
    if (projected !== undefined) {
      expect(projected.lifecycle.terminal).toBe(true);
    }
  }, 60_000);
});
