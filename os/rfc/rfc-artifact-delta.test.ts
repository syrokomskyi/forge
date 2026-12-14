/*
<MODULE_CONTRACT>
<purpose>RFC-0031 unit coverage for terminal RFC artifact lifecycle classification.</purpose>
<non-goals><item>No flow.integrate fixture coverage — flow-integrate-terminal-rfc.posix.test.ts owns integration behavior.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0031: initial classifier lifecycle-shape tests</item>
</CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";

import { classifyRfcArtifactDelta, type RfcArtifactDeltaInput } from "./rfc-artifact-delta.ts";

function doc(input: {
  status: string;
  amendedBy?: string[];
  closedAt?: string;
  supersededBy?: string;
  reviewers?: string[];
  implementedAt?: string;
  updatedAt?: string;
  body?: string;
  checked?: boolean;
}): string {
  const fm = [
    "id: RFC-0100",
    'title: "Fixture"',
    `status: ${input.status}`,
    "kind: architecture",
    "scope: workspace",
    "createdAt: 2026-01-01",
    `updatedAt: ${input.updatedAt ?? "2026-01-01"}`,
    ...(input.implementedAt === undefined ? [] : [`implementedAt: ${input.implementedAt}`]),
    ...(input.closedAt === undefined ? ["closedAt:"] : [`closedAt: ${input.closedAt}`]),
    "supersededBy:",
    ...(input.supersededBy === undefined ? [] : []),
    "amends: []",
    `amendedBy: ${input.amendedBy === undefined ? "[]" : ""}`,
    ...(input.amendedBy ?? []).map((id) => `  - ${id}`),
    "reviewers:",
    ...(input.reviewers ?? ["human:operator"]).map((r) => `  - ${r}`),
  ];
  if (input.supersededBy !== undefined) fm[fm.indexOf("supersededBy:")] = `supersededBy: ${input.supersededBy}`;
  const checked = input.checked === true ? "x" : " ";
  return `---\n${fm.join("\n")}\n---\n\n# RFC-0100\n\n## Acceptance criteria\n\n- [${checked}] AC-1: fixture (evidence: probe:AC-1)\n${input.body ?? "Stable body.\n"}`;
}

function input(over: Partial<RfcArtifactDeltaInput>): RfcArtifactDeltaInput {
  return {
    rfcId: "RFC-0100",
    commit: "0123456789abcdef0123456789abcdef01234567",
    terminalInBase: true,
    beforePath: "docs/rfcs/rfc-0100-fixture.md",
    afterPath: "docs/rfcs/rfc-0100-fixture.md",
    beforeContent: null,
    afterContent: null,
    paths: ["docs/rfcs/rfc-0100-fixture.md"],
    ...over,
  };
}

describe("classifyRfcArtifactDelta", () => {
  it("classifies a byte-identical implemented archive move as lifecycle relocation", () => {
    const content = doc({ status: "implemented", implementedAt: "2026-01-02", checked: true });
    const result = classifyRfcArtifactDelta(input({
      beforePath: "docs/rfcs/rfc-0100-fixture.md",
      afterPath: "docs/rfcs/archive/implemented/rfc-0100-fixture.md",
      beforeContent: content,
      afterContent: content,
      paths: ["docs/rfcs/rfc-0100-fixture.md", "docs/rfcs/archive/implemented/rfc-0100-fixture.md"],
    }));
    expect(result.class).toBe("terminal-archive-relocation");
    expect(result.blocking).toBe(false);
  });

  it("classifies append-only amendedBy mutation as governance-backreference", () => {
    const before = doc({ status: "implemented", implementedAt: "2026-01-02", checked: true });
    const after = doc({ status: "implemented", implementedAt: "2026-01-02", checked: true, amendedBy: ["RFC-0101"], updatedAt: "2026-01-03" });
    const result = classifyRfcArtifactDelta(input({ beforeContent: before, afterContent: after }));
    expect(result.class).toBe("governance-backreference");
    expect(result.blocking).toBe(false);
  });

  it("classifies directional implemented-to-superseded metadata as lifecycle closure", () => {
    const before = doc({ status: "implemented", implementedAt: "2026-01-02", checked: true });
    const after = doc({ status: "superseded", implementedAt: "2026-01-02", checked: true, closedAt: "2026-01-04", supersededBy: "RFC-0102", updatedAt: "2026-01-04" });
    const result = classifyRfcArtifactDelta(input({ beforeContent: before, afterContent: after }));
    expect(result.class).toBe("lifecycle-closure");
    expect(result.blocking).toBe(false);
  });

  it("treats stamp-shaped accepted-to-implemented mutation as implementation certification", () => {
    const before = doc({ status: "accepted", updatedAt: "2026-01-02" });
    const after = doc({ status: "implemented", updatedAt: "2026-01-03", implementedAt: "2026-01-03", checked: true });
    const result = classifyRfcArtifactDelta(input({ terminalInBase: false, beforeContent: before, afterContent: after }));
    expect(result.class).toBe("implementation-certification");
    expect(result.blocking).toBe(false);
  });

  it("refuses terminal body mutation", () => {
    const before = doc({ status: "implemented", implementedAt: "2026-01-02", checked: true });
    const after = doc({ status: "implemented", implementedAt: "2026-01-02", checked: true, body: "Semantic rewrite.\n" });
    const result = classifyRfcArtifactDelta(input({ beforeContent: before, afterContent: after }));
    expect(result.class).toBe("terminal-semantic");
    expect(result.blocking).toBe(true);
  });

  it("fails closed on malformed terminal frontmatter", () => {
    const before = doc({ status: "implemented", implementedAt: "2026-01-02", checked: true });
    const result = classifyRfcArtifactDelta(input({ beforeContent: before, afterContent: "---\nstatus: [\n---\nbody" }));
    expect(result.class).toBe("unclassified");
    expect(result.blocking).toBe(true);
  });
});
