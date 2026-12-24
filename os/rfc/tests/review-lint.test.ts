/*
<MODULE_CONTRACT>
<purpose>RFC-0092 probes: document-contract and findings rules (AC-2, AC-3).</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0092: review-lint unit probes.</item></CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";

import { lintReviewReport } from "../review-lint.ts";
import { gitStub, makeWorkspace, reportDocument } from "./review-lint-fixture.ts";

describe("rfc.review.lint contract and findings rules (RFC-0092)", () => {
  it("AC-2/AC-3 positive control: a well-formed report passes with zero error findings", async () => {
    const ws = makeWorkspace();
    try {
      ws.writeReport(reportDocument());
      const result = await lintReviewReport({
        workspaceRoot: ws.root,
        file: "docs/reviews/code/packages-forge/review-2026-12-24-09-00-packages-forge.md",
        git: gitStub(),
      });
      const errors = result.findings.filter((f) => f.severity === "error");
      expect(errors).toEqual([]);
      expect(result.verdict).toBe("pass");
      expect(result.head).toHaveLength(40);
    } finally {
      ws.cleanup();
    }
  });

  it("AC-2: a non-canonical path fails REVIEW-LINT-01", async () => {
    const ws = makeWorkspace();
    try {
      ws.writeReportAt(
        "docs/reviews/code/packages-forge/review-2026-12-24-09-00-wrongname.md",
        reportDocument(),
      );
      const result = await lintReviewReport({
        workspaceRoot: ws.root,
        // wrong basename folder repetition
        file: "docs/reviews/code/packages-forge/review-2026-12-24-09-00-wrongname.md",
        git: gitStub(),
      });
      const lint01 = result.findings.filter((f) => f.rule === "REVIEW-LINT-01");
      expect(lint01.length).toBeGreaterThan(0);
      expect(result.verdict).toBe("fail");
    } finally {
      ws.cleanup();
    }
  });

  it("AC-2: a frontmatter violating the persisted contract fails REVIEW-LINT-02 with the gate's message text", async () => {
    const ws = makeWorkspace();
    try {
      // filesReviewed empty + missing verdict → persisted contract failures
      const doc = reportDocument()
        .replace("filesReviewed:\n- packages/forge/os/rfc/review-lint.ts", "filesReviewed: []")
        .replace("verdict: approved\n", "");
      ws.writeReport(doc);
      const result = await lintReviewReport({
        workspaceRoot: ws.root,
        file: "docs/reviews/code/packages-forge/review-2026-12-24-09-00-packages-forge.md",
        git: gitStub(),
      });
      const lint02 = result.findings.filter((f) => f.rule === "REVIEW-LINT-02");
      expect(lint02.length).toBeGreaterThan(0);
      expect(lint02.some((f) => f.message.includes("filesReviewed"))).toBe(true);
      expect(lint02.every((f) => f.gateRule === "FLOW-INT-21")).toBe(true);
      expect(result.verdict).toBe("fail");
    } finally {
      ws.cleanup();
    }
  });

  it("AC-3: a malformed findings entry fails REVIEW-LINT-03 naming the entry id", async () => {
    const ws = makeWorkspace();
    try {
      const doc = reportDocument().replace(
        "observations: []",
        [
          "observations:",
          "- id: OBS-1",
          "  findingId: finding-rfc-0092-01-bad",
          "  kind: finding",
          "  axis: X",
          "  severity: note",
          "  status: open",
          "  claim: malformed entry probe",
        ].join("\n"),
      );
      ws.writeReport(doc);
      const result = await lintReviewReport({
        workspaceRoot: ws.root,
        file: "docs/reviews/code/packages-forge/review-2026-12-24-09-00-packages-forge.md",
        git: gitStub(),
      });
      const lint03 = result.findings.filter((f) => f.rule === "REVIEW-LINT-03");
      expect(lint03.length).toBeGreaterThan(0);
      expect(lint03.some((f) => f.message.includes("OBS-1"))).toBe(true);
      expect(lint03.some((f) => f.message.includes("forge/review-findings@2"))).toBe(true);
      expect(result.verdict).toBe("fail");
    } finally {
      ws.cleanup();
    }
  });

  it("AC-3: a pass verdict carrying open findings fails REVIEW-LINT-03 on the verdict arithmetic", async () => {
    const ws = makeWorkspace();
    try {
      const doc = reportDocument().replace(
        "observations: []",
        [
          "observations:",
          "- id: OBS-1",
          "  findingId: finding-rfc-0092-02-open",
          "  kind: finding",
          "  axis: A",
          "  severity: warning",
          "  status: open",
          "  claim: an open warning finding",
          "  fix: fix it",
        ].join("\n"),
      );
      ws.writeReport(doc);
      const result = await lintReviewReport({
        workspaceRoot: ws.root,
        file: "docs/reviews/code/packages-forge/review-2026-12-24-09-00-packages-forge.md",
        git: gitStub(),
      });
      const lint03 = result.findings.filter((f) => f.rule === "REVIEW-LINT-03");
      expect(lint03.some((f) => f.message.includes("pass verdict carries open findings"))).toBe(true);
    } finally {
      ws.cleanup();
    }
  });
});
