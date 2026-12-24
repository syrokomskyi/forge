/*
<MODULE_CONTRACT>
<purpose>RFC-0092 probes: capture-completeness rule REVIEW-LINT-04 (AC-4).</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0092: capture probes.</item></CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { lintReviewReport } from "../review-lint.ts";
import { gitStub, makeWorkspace, reportDocument, HEAD_SHA } from "./review-lint-fixture.ts";

const DEFERRED_CLAIM = "a deferred observation probe claim";

function deferredReport(): string {
  return reportDocument().replace(
    "observations: []",
    [
      "observations:",
      "- id: OBS-N-1",
      "  findingId: note-rfc-0092-01-deferred-probe",
      "  kind: finding",
      "  axis: B",
      "  severity: observation",
      "  status: deferred",
      `  claim: ${DEFERRED_CLAIM}`,
      "  fix: the fix text",
    ].join("\n"),
  );
}

function captureEvent(reportPath: string, reportSha: string, claimSha: string, overrides: Record<string, string> = {}): string {
  const lines = [
    "schema: forge/remediation-event@1",
    "eventId: rme-11111111-2222-4333-8444-555555555555",
    "eventType: finding-captured",
    "occurredAt: 2026-12-24T09:00:00.000Z",
    "actor: command:remediation.capture",
    "payload:",
    `  reportPath: ${overrides.reportPath ?? reportPath}`,
    `  reportSha256: ${overrides.reportSha256 ?? reportSha}`,
    "  reviewId: REVIEW-CODE-2026-12-24-RFC-0092-R1",
    "  findingId: note-rfc-0092-01-deferred-probe",
    "  reportLocalId: OBS-N-1",
    "  status: deferred",
    "  toStatus: deferred",
    "  severity: observation",
    `  claimSha256: ${overrides.claimSha256 ?? claimSha}`,
    "  axis: B",
    `  claim: ${DEFERRED_CLAIM}`,
    "  fix: the fix text",
    `  candidateSha: ${overrides.candidateSha ?? HEAD_SHA}`,
    "",
  ];
  return lines.join("\n");
}

describe("rfc.review.lint capture completeness (RFC-0092)", () => {
  it("AC-4: a deferred finding without any capture event fails REVIEW-LINT-04 naming the finding id", async () => {
    const ws = makeWorkspace();
    try {
      ws.writeReport(deferredReport());
      const result = await lintReviewReport({
        workspaceRoot: ws.root,
        file: "docs/reviews/code/packages-forge/review-2026-12-24-09-00-packages-forge.md",
        git: gitStub(),
      });
      const lint04 = result.findings.filter((f) => f.rule === "REVIEW-LINT-04" && f.severity === "error");
      expect(lint04.length).toBe(1);
      expect(lint04[0]!.message).toContain("note-rfc-0092-01-deferred-probe");
      expect(result.verdict).toBe("fail");
    } finally {
      ws.cleanup();
    }
  });

  it("AC-4: an exact uncommitted worktree capture event satisfies REVIEW-LINT-04 (joint-commit substrate)", async () => {
    const ws = makeWorkspace();
    try {
      const report = deferredReport();
      ws.writeReport(report);
      const relPath = "docs/reviews/code/packages-forge/review-2026-12-24-09-00-packages-forge.md";
      const reportSha = createHash("sha256").update(report).digest("hex");
      const claimSha = createHash("sha256").update(DEFERRED_CLAIM).digest("hex");
      ws.writeWorktreeEvent("finding-captured-rme-11111111-2222-4333-8444-555555555555.yaml", captureEvent(relPath, reportSha, claimSha));
      const result = await lintReviewReport({
        workspaceRoot: ws.root,
        file: relPath,
        git: gitStub(),
      });
      const lint04errors = result.findings.filter((f) => f.rule === "REVIEW-LINT-04" && f.severity === "error");
      expect(lint04errors).toEqual([]);
    } finally {
      ws.cleanup();
    }
  });

  it("AC-4: a capture event with a mismatched claimSha256 does not satisfy REVIEW-LINT-04", async () => {
    const ws = makeWorkspace();
    try {
      const report = deferredReport();
      ws.writeReport(report);
      const relPath = "docs/reviews/code/packages-forge/review-2026-12-24-09-00-packages-forge.md";
      const reportSha = createHash("sha256").update(report).digest("hex");
      ws.writeWorktreeEvent(
        "finding-captured-rme-11111111-2222-4333-8444-555555555555.yaml",
        captureEvent(relPath, reportSha, "0".repeat(64)),
      );
      const result = await lintReviewReport({
        workspaceRoot: ws.root,
        file: relPath,
        git: gitStub(),
      });
      const lint04 = result.findings.filter((f) => f.rule === "REVIEW-LINT-04" && f.severity === "error");
      // gate parity: the finding stays missing AND the internally inconsistent event is malformed
      // evidence — the gate refuses on both counts, so the lint must error on both too
      expect(lint04.some((f) => f.message.includes("lacks an exact capture event"))).toBe(true);
      expect(lint04.some((f) => f.message.includes("malformed remediation event evidence"))).toBe(true);
    } finally {
      ws.cleanup();
    }
  });
});
