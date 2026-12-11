/*
<MODULE_CONTRACT>
<purpose>Static regression contract for pipeline continuation across context-window pressure and runtime compaction.</purpose>
<non-goals>
  <item>Does not execute agent behavior; it pins the normative instruction text that governs that behavior.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Context continuation regression coverage — operator-reported pipeline stops at full context windows; no RFC governs this routine instruction-contract repair.</item>
</CHANGE_SUMMARY>
*/

import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";

const FORGE_ROOT = path.join(import.meta.dirname, "..", "..");

function readSkillText(relativePath: string): Promise<string> {
  return readFile(path.join(FORGE_ROOT, relativePath), "utf8");
}

describe("pipeline context-pressure continuation contract", () => {
  test("the operating model classifies compaction as autonomous session maintenance", async () => {
    const text = await readSkillText("skills/_shared/agent-operating-model.md");

    expect(text).toContain("Context-window pressure and runtime compaction are ordinary session maintenance");
    expect(text).toContain("never independent reasons to stop, hand off, park work, or ask the operator");
  });

  test("pipeline conventions forbid context-pressure stops and define the continuation checkpoint", async () => {
    const text = await readSkillText("skills/_shared/fo-pipeline-conventions.md");

    expect(text).toContain("## Context pressure and compaction continuation");
    expect(text).toContain("Context-window pressure is never a stop, park, or handoff condition");
    expect(text).toContain("checkpoint: context-pressure");
    expect(text).toContain("Start large items late in the window");
    expect(text).toContain("preparing a handoff because the window filled is a pipeline contract violation");
  });

  test("implementation and orchestration skills point at the same continuation contract", async () => {
    const implement = await readSkillText("skills/fo/fo-idea-implement/SKILL.md");
    const orchestrator = await readSkillText("skills/fo/fo-idea-i-just-want-to-see-the-result/SKILL.md");

    expect(implement).toContain("Context pressure is not a stop condition");
    expect(implement).toContain("§Context pressure and compaction continuation");
    expect(orchestrator).toContain("Context-window pressure never justifies stopping the batch");
    expect(orchestrator).toContain("compact conversation for another agent");
    expect(orchestrator).not.toContain('"compact conversation", "prepare handoff"');
  });

  test("handoff remains cross-session continuity rather than a context-pressure escape hatch", async () => {
    const text = await readSkillText("skills/fo/fo-handoff/SKILL.md");

    expect(text).toContain("Cross-session only");
    expect(text).toContain("Context-window pressure alone never justifies this skill");
  });
});
