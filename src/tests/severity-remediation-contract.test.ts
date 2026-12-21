/*
<MODULE_CONTRACT>
<purpose>RFC-0087 AC-4/AC-10 agent-facing severity/remediation contract probe.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial severity/remediation documentation contract tests.</item></CHANGE_SUMMARY>
*/

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const forgeRoot = new URL("../../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, forgeRoot), "utf8");

describe("RFC-0087 agent-facing severity contract", () => {
  it("documents the fixed critical + warning default and explicit fix-all expansion", () => {
    const fix = read("skills/fo/fo-fix/SKILL.md");
    expect(fix).toContain("critical` or `warning");
    expect(fix).toContain("fix all");
    expect(fix).toContain("every recorded `open` or `deferred` finding");
    expect(fix).toContain("Notes remain outside the worklist");
    expect(fix).toContain("not operational fix input");
    expect(fix).not.toContain("legacy format, still supported");
  });

  it("documents deferred observation capture and warning as non-final evidence", () => {
    const review = read("skills/fo/fo-review/SKILL.md");
    expect(review).toContain("forge/review-findings@2");
    expect(review).toContain("status: deferred");
    expect(review).toContain("remediation.capture --review");
    expect(review).toContain("never final implementation-closing evidence");
    expect(review).toContain("open and deferred entry ids, durable findingIds, and claims");
  });

  it("registers the execution lane, topology, and proposal vocabulary in operator-facing docs", () => {
    const agents = read("AGENTS.md");
    const reference = read("docs/reference/remediation-lifecycle.md");
    const remediate = read("skills/fo/fo-remediate/SKILL.md");
    for (const text of [agents, reference, remediate]) expect(text).toContain("fo-remediate");
    expect(reference).toContain("critical + warning");
    expect(reference).toContain("docs/remediation/events");
    expect(reference).toContain("proposalDigest");
    expect(remediate).toContain("remediation-execution.lock");
    expect(remediate).toContain("never hand-edit canonical events");
    expect(remediate).toContain("Before any mutation");
    expect(remediate).toContain("ordinary RFC/ADR governance lane");
    expect(remediate).toContain("forge/remediation-plan@1");
    expect(remediate).toContain("finally path");
    expect(remediate).toContain("successful dispatch receipt before closure");
  });
});
