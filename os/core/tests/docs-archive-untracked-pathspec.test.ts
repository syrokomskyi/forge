/*
<MODULE_CONTRACT>
<purpose>RFC-0036 AC-7 — gitignored untracked mission bookkeeping pathspecs are reported as ignored, never as unstageable or skipped, when docs.archive stages move pairs.</purpose>
<non-goals><item>No full docs.archive command fixture — this probes the shared bookkeeping pathspec authority.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0036: mission bookkeeping pathspec probe</item></CHANGE_SUMMARY>
*/

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { gitExec, initRepo, rmrfSettled } from "../../flow/tests/helpers.ts";
import { stageMovedPairs } from "../archive-regen.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
});

describe("docs.archive untracked mission pathspecs (RFC-0036)", () => {
  it("AC-7: a moved-away gitignored missions source is classified ignored, not skipped", async () => {
    const repo = await initRepo({ prefix: "docs-archive-pathspec-" });
    dirs.push(repo);
    await writeFile(join(repo, ".gitignore"), "missions/\n");
    await gitExec(repo, ["add", ".gitignore"]);
    expect((await gitExec(repo, ["commit", "-m", "ignore missions"])).exitCode).toBe(0);

    const source = "missions/m-1/close-report.json";
    const destination = "missions/archive/m-1/close-report.json";
    await mkdir(join(repo, "missions/archive/m-1"), { recursive: true });
    await writeFile(join(repo, destination), '{"closed":true}\n');

    const staged = await stageMovedPairs({
      workspaceRoot: repo,
      movedPaths: [source, destination, "notes/missing-untracked-note.txt"],
    });

    expect(staged.error).toBeUndefined();
    expect(staged.ignored).toContain(source);
    expect(staged.ignored).toContain(destination);
    expect(staged.skipped ?? []).not.toContain(source);
    expect(staged.skipped ?? []).toContain("notes/missing-untracked-note.txt");
  }, 15_000);
});
