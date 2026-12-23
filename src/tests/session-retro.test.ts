/*
<MODULE_CONTRACT>
<purpose>
RFC-1460/RFC-0091: friction recurrence escalation routing now lives in the
boundary-harvest skill, while fo-session-retro verifies measured coverage and
delegates catch-up triage. The routing rule is skill-authored behavior, so
the test pins it in the canonical SKILL.md files.
</purpose>
<non-goals>
  <item>Does not execute harvest triage — it is agent-authored prose, not a handler.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1460: session-retro autopsy routing-rule tests.</item>
  <item>RFC-1460: recurring frictions escalate to mechanical measures — FRICTION-06/07/08, registry flips, session-retro escalation</item>
</CHANGE_SUMMARY>
*/

import { test, expect, describe } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const FORGE_PKG = join(dirname(fileURLToPath(import.meta.url)), "../..");
const CANONICAL = join(FORGE_PKG, "skills/fo/fo-session-retro/SKILL.md");
const HARVEST = join(FORGE_PKG, "skills/fo/fo-harvest/SKILL.md");

describe("harvest recurrence escalation routing plus retro coverage verification (RFC-1460/RFC-0091)", () => {
  const skill = readFileSync(HARVEST, "utf8");
  const retro = readFileSync(CANONICAL, "utf8");

  test("addressed-entry recurrence routes to status: escalated", () => {
    const matchBlock = skill.match(/Match on `addressed`[\s\S]{0,600}/);
    expect(matchBlock, "fo-harvest lacks the addressed-match routing rule").not.toBeNull();
    expect(matchBlock![0]).toContain("status: escalated");
    expect(matchBlock![0]).toContain("recurrences");
  });

  test("routing rule forbids a second docs-rule measure on the same entry", () => {
    const matchBlock = skill.match(/Match on `addressed`[\s\S]{0,900}/)!;
    expect(matchBlock[0]).toMatch(/NEVER append a second docs-rule measure/i);
  });

  test("routing rule names the mechanical-obligation contract for measure", () => {
    const matchBlock = skill.match(/Match on `addressed`[\s\S]{0,900}/)!;
    expect(matchBlock[0]).toMatch(/RFC\/ADR id|mechanical obligation/);
  });


  test("session retro references measured coverage and delegates catch-up harvest", () => {
    expect(retro).toContain("friction.harvest.status");
    expect(retro).toContain("invoke `fo-harvest` once as catch-up triage");
    expect(retro).not.toContain("Friction autopsy");
  });


  test("registry-backlog processing remains present under an unambiguous non-boundary name", () => {
    expect(retro).toContain("Curated registry-backlog processing");
    expect(retro).toContain("processes already-curated registry backlog");
    expect(retro).toContain("does not triage raw jots");
    expect(retro).toContain("system.friction.scan --create");
    expect(retro).not.toContain('#### Harvest mode («разгребаем» / «трения» / "friction harvest")');
  });

  test("boundary harvest procedure pins writer continuity, unnoticed-friction scan, safe ownership, receipt, and compact report", () => {
    for (const fragment of [
      "Establish writer continuity",
      "Scan the just-completed unit first",
      "Scan repository-wide open jots only when the agent owns them or can attribute them safely",
      "Write exactly one receipt",
      "report records written, insights routed, drops, remaining open jots",
    ]) {
      expect(skill).toContain(fragment);
    }
  });

  test("topology branch defines direct control-plane session-end semantics", () => {
    const topology = retro.match(/## Topology branch[\s\S]*?## Worktree-first preamble/);
    expect(topology, "fo-session-retro lacks the topology branch").not.toBeNull();
    expect(topology![0]).toContain("role: business-control-plane");
    expect(topology![0]).toContain("mode: direct");
    expect(topology![0]).toContain("Do **not** open a session worktree");
    expect(topology![0]).toContain("direct validation and small atomic commits");
    expect(topology![0]).toContain("role: managed-product");
    expect(topology![0]).toContain("--product <id>");
  });

  test("direct control-plane branch forbids superfolder cleanup and runtime-twin edits", () => {
    const topology = retro.match(/## Topology branch[\s\S]*?## Worktree-first preamble/)!;
    expect(topology[0]).toContain("Never scan or clean mission workpieces");
    expect(topology[0]).toContain("Never edit `.agents/skills` as source");
    expect(topology[0]).toContain("never treat a root-level `packages/forge` export/archive path as canonical");
  });
});
