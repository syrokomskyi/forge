/*
<MODULE_CONTRACT>
<purpose>RFC-0091 generated-guidance evidence — the behavioral core carries only the two-line capture trigger, and session-close verifies measured harvest coverage instead of performing a transcript friction procedure.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0091: harvest guidance and session-retro evidence tests</item></CHANGE_SUMMARY>
*/

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const root = join(import.meta.dirname, "..", "..");
const behavioral = readFileSync(join(root, "src/onboarding/templates/behavioral-layer-core.md"), "utf8");
const retro = readFileSync(join(root, "skills/fo/fo-session-retro/SKILL.md"), "utf8");
const harvest = readFileSync(join(root, "skills/fo/fo-harvest/SKILL.md"), "utf8");
const portHarvest = readFileSync(join(root, "skills/fo/fo-port-harvest/SKILL.md"), "utf8");

describe("RFC-0091 harvest guidance", () => {
  test("the behavioral core names the jot journal, friction.jot, and the boundary-harvest skill in a two-line rule", () => {
    const sectionStart = behavioral.indexOf("### Live friction capture");
    const sectionEnd = behavioral.indexOf("{{extendedLayer}}", sectionStart);
    const section = behavioral.slice(sectionStart, sectionEnd);
    expect(sectionStart).toBeGreaterThanOrEqual(0);
    expect(section).toContain("`.agents/jots/`");
    expect(section).toContain("`friction.jot`");
    expect(section).toContain("`fo-harvest`");
    expect(section.indexOf("`.agents/jots/`")).toBeLessThan(section.indexOf("`fo-harvest`"));
    const ruleLines = section.split("\n").filter((line) => line.includes("`friction.jot`") || line.includes("`fo-harvest`"));
    expect(ruleLines).toHaveLength(2);
    expect(section).not.toContain("friction.add --");
    expect(section).not.toContain("outcome");
  });

  test("session retro verifies friction.harvest.status and no longer carries the friction content procedure", () => {
    expect(retro).toContain("friction.harvest.status");
    expect(retro).not.toContain("Friction autopsy");
    expect(retro).not.toContain("friction autopsy");
    expect(retro).not.toContain("Sweep the session against the signal checklist");
    expect(retro).not.toContain("Normalize a signature per friction");
    expect(retro).toContain("invoke `fo-harvest` once as catch-up triage");
  });

  test("the namespace split is explicit: boundary harvest and portable-pattern harvest are separate skills", () => {
    expect(harvest).toContain("name: fo-harvest");
    expect(harvest).toContain("friction.harvest.receipt");
    expect(portHarvest).toContain("name: fo-port-harvest");
    expect(portHarvest).toContain("port.scaffold");
  });
});
