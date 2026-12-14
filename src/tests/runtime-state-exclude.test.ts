/*
<MODULE_CONTRACT>
<purpose>
RFC-0077 (F-0479) — the runtime-state `info/exclude` allowance: only an
exclude whose every effective rule stays inside an allow-listed runtime
state directory (`.claude/`) is accepted by the evidence surface judge.
</purpose>
portability-justification: pure ignore-rule grammar logic; no verifier process or POSIX filesystem semantics execute.
<non-goals>
  <item>Not a contract source of truth — verifier-git owns the judgment.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0077: runtime-state exclude grammar tests</item>
</CHANGE_SUMMARY>
*/

import { describe, expect, test } from "vitest";

import { isRuntimeStateExclude } from "../utils/verifier-git.ts";

describe("isRuntimeStateExclude (RFC-0077)", () => {
  test("accepts the Claude Code runtime block with git's default comments", () => {
    const body = [
      "# git ls-files --others --exclude-from=.git/info/exclude",
      "# *~",
      "# claude-code-runtime",
      "**/.claude/scheduled_tasks.lock",
      "**/.claude/routines/.state/",
      "**/.claude/agent-memory-local",
      "/.claude/worktrees/",
      ".claude/mailbox/",
      "",
    ].join("\n");
    expect(isRuntimeStateExclude(body)).toBe(true);
  });

  test.each([
    ["a foreign path", "**/.claude/x\nsecret.txt\n"],
    ["a catch-all", "*\n"],
    ["a negation", "!**/.claude/x\n"],
    ["the bare dir name (matches outside a dir prefix)", ".claude\n"],
    ["an empty tail", "**/.claude/\n"],
    ["a sibling lookalike", "**/.claudex/state\n"],
    ["a nested anchor elsewhere", "src/.claude/x\n"],
    ["trailing whitespace", "**/.claude/x \n"],
    ["a backslash escape", "**/.claude/x\\\n"],
    ["an indented comment (a literal rule)", "  # .claude/x\n"],
    ["a CRLF rule", "**/.claude/x\r\n"],
  ])("refuses %s", (_label, body) => {
    expect(isRuntimeStateExclude(body)).toBe(false);
  });

  test("a comment-only file is not a runtime-state exclude (caller accepts it separately)", () => {
    expect(isRuntimeStateExclude("# only comments\n")).toBe(false);
  });
});
