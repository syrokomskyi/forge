/*
<MODULE_CONTRACT>
<purpose>RFC-0074: strict foreign .git/info/exclude evidence-refusal topology warning. This is POSIX verifier-evidence behavior, not portable advisory topology resolution.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0074: split strict foreign-exclude warning out of the portable state-roots file.</item>
</CHANGE_SUMMARY>
*/

import { afterEach, describe, expect, test } from "vitest";
import { rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { ambientIo } from "../../../src/utils/io.ts";
import { canonicalRepoDir } from "../../../src/utils/repo-path.ts";
import { resolveStateRoots, topologyWarn } from "../worktree-path.ts";
import { gitExec, initRepo } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

describe("resolveStateRoots foreign exclude evidence refusal", () => {
  test("a foreign exclude rule warns loudly, naming the path, and still resolves the primary", async () => {
    const repo = await initRepo({ prefix: "state-roots-excl-posix-" });
    dirs.push(repo);
    const wt = join(dirname(repo), `${basename(repo)}@session-x`);
    const add = await gitExec(repo, ["worktree", "add", "-b", "session-x", wt]);
    expect(add.exitCode).toBe(0);
    dirs.push(wt);

    const prior = topologyWarn.current;
    const warnings: string[] = [];
    topologyWarn.current = (message) => warnings.push(message);
    try {
      await writeFile(join(repo, ".git", "info", "exclude"), "secret-payload.txt\n");
      const roots = await resolveStateRoots(wt, ambientIo);
      expect(roots.primaryRoot).toBe(canonicalRepoDir(repo));
      expect(roots.isPrimary).toBe(false);
      expect(warnings.length).toBeGreaterThan(0);
      expect(warnings[0]).toContain("EVIDENCE-REFUSED");
      expect(warnings[0]).toContain("info/exclude");
    } finally {
      topologyWarn.current = prior;
    }
  });
});
