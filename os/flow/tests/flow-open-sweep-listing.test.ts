/*
<MODULE_CONTRACT>
<purpose>RFC-0036 AC-9 — FLOW-OPEN-01 enumerates every swept untracked path and tells the operator how to unstage foreign entries before the first commit.</purpose>
<non-goals><item>No sweep mechanics matrix — flow-open.posix.test.ts owns byte/move semantics.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0036: sweep listing acceptance probe</item></CHANGE_SUMMARY>
*/

import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 15_000);

describe("flow.open sweep listing (RFC-0036 AC-9)", () => {
  it("lists every swept path untruncated, carries sweep.untracked[], and uses unstage guidance", async () => {
    const repo = await initRepo({ prefix: "flow-open-sweep-listing-" });
    dirs.push(repo);
    await writeFile(join(repo, "forge.yaml"), 'schema: "forge/workspace@1"\n');
    await gitExec(repo, ["add", "forge.yaml"]);
    await gitExec(repo, ["commit", "-m", "governed marker"]);
    await gitExec(repo, ["branch", "develop", "HEAD"]);
    const untracked = Array.from({ length: 12 }, (_, index) => `swept-${String(index).padStart(2, "0")}.txt`);
    for (const path of untracked) await writeFile(join(repo, path), `${path}\n`);

    const data = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "sweep-listing",
      brief: null,
      owner: null,
      dryRun: false,
      now: NOW,
    });
    if (data.worktree !== null) dirs.push(data.worktree);

    expect(data.opened).toBe(true);
    expect(new Set(data.sweep?.untracked)).toEqual(new Set(untracked));
    const warning = data.diagnostics.find((d) => d.ruleId === "FLOW-OPEN-01" && d.severity === "warning");
    expect(warning).toBeDefined();
    for (const path of untracked) expect(warning?.message).toContain(path);
    expect(warning?.message).not.toContain("more");
    expect(warning?.fixHint).toBe(
      "Before the first commit, run `git status --short`; unstage swept entries that are not yours with `git rm --cached <path>`.",
    );
  }, 15_000);
});
