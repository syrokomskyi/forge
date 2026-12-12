import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ambientIo } from "./utils/io.ts";
import { captureRuleCounters } from "./rule-counters.ts";
import type { ForgeCommandDefinition } from "./types.ts";

it("retains integrate diagnostics in the primary checkout after the session is removed", async () => {
  const root = await mkdtemp(join(tmpdir(), "forge-counter-worktree-"));
  const session = `${root}-session`;
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], {encoding: "utf8"});
  try {
    git("init", "-q", "-b", "develop"); git("config", "user.name", "fixture"); git("config", "user.email", "fixture@example.invalid");
    git("commit", "--allow-empty", "-qm", "initial"); git("worktree", "add", "-qb", "session", session);
    const command: ForgeCommandDefinition = {name: "flow.integrate", description: "fixture", scope: "workspace", contract: "flow", rules: [{id: "COUNTER-FIXTURE-901", severity: "error"}, {id: "COUNTER-FIXTURE-902", severity: "error"}], execute: () => {}};
    await captureRuleCounters({command, cwd: session, io: ambientIo, dryRun: false, execute: async () => {
      git("worktree", "remove", session);
      return {exitCode: 1, data: {diagnostics: [{ruleId: "COUNTER-FIXTURE-901"}]}};
    }});
    const lines = (await readFile(join(root, "docs/.index/checks/counters.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ruleId: "flow/COUNTER-FIXTURE-901", outcome: "diagnostic"});
    await expect(mkdir(session)).resolves.toBeUndefined();
  } finally { await rm(session, {recursive: true, force: true}); await rm(root, {recursive: true, force: true}); }
});
