/*
<MODULE_CONTRACT>
<purpose>RFC-0092 probes: candidate and freshness rules REVIEW-LINT-05/06 (AC-5).</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0092: candidate probes.</item></CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";

import { lintReviewReport } from "../review-lint.ts";
import { gitStub, makeWorkspace, reportDocument, HEAD_SHA, CANDIDATE_SHA } from "./review-lint-fixture.ts";

const REL = "docs/reviews/code/packages-forge/review-2026-12-24-09-00-packages-forge.md";

describe("rfc.review.lint candidate freshness (RFC-0092)", () => {
  it("AC-5: a short candidateSha fails REVIEW-LINT-05", async () => {
    const ws = makeWorkspace();
    try {
      ws.writeReport(reportDocument({ candidateSha: "abc123" }));
      const result = await lintReviewReport({ workspaceRoot: ws.root, file: REL, git: gitStub() });
      expect(result.findings.some((f) => f.rule === "REVIEW-LINT-05" && f.message.includes("40-character"))).toBe(true);
      expect(result.verdict).toBe("fail");
    } finally {
      ws.cleanup();
    }
  });

  it("AC-5: an unresolvable candidateSha fails REVIEW-LINT-05", async () => {
    const ws = makeWorkspace();
    try {
      ws.writeReport(reportDocument({ candidateSha: "c".repeat(40) }));
      // default stub resolves only HEAD_SHA and CANDIDATE_SHA — c…c is unknown
      const result = await lintReviewReport({ workspaceRoot: ws.root, file: REL, git: gitStub() });
      expect(result.findings.some((f) => f.rule === "REVIEW-LINT-05" && f.message.includes("does not resolve"))).toBe(true);
    } finally {
      ws.cleanup();
    }
  });

  it("AC-5: a candidate differing from --expect-candidate fails REVIEW-LINT-05", async () => {
    const ws = makeWorkspace();
    try {
      ws.writeReport(reportDocument({ candidateSha: CANDIDATE_SHA }));
      const result = await lintReviewReport({ workspaceRoot: ws.root, file: REL, git: gitStub() });
      expect(
        result.findings.some((f) => f.rule === "REVIEW-LINT-05" && f.message.includes("differs from the expected candidate")),
      ).toBe(true);
    } finally {
      ws.cleanup();
    }
  });

  it("AC-5: a blocking implementation mutation in candidate..HEAD fails REVIEW-LINT-06 naming the path", async () => {
    const ws = makeWorkspace();
    try {
      ws.writeReport(reportDocument({ candidateSha: CANDIDATE_SHA }));
      const blockingSha = "d".repeat(40);
      const git = gitStub({
        responses: {
          // candidate is behind HEAD by one commit that mutates implementation surface
          [`rev-list --reverse ${CANDIDATE_SHA}..HEAD`]: `${blockingSha}\n`,
          [`diff --name-status --no-renames -z ${blockingSha}^ ${blockingSha}`]: "M\0packages/forge/os/rfc/review-lint.ts\0",
        },
      });
      const result = await lintReviewReport({
        workspaceRoot: ws.root,
        file: REL,
        git,
        expectCandidate: CANDIDATE_SHA,
      });
      const lint06 = result.findings.filter((f) => f.rule === "REVIEW-LINT-06" && f.severity === "error");
      expect(lint06.length).toBe(1);
      expect(lint06[0]!.message).toContain("packages/forge/os/rfc/review-lint.ts");
    } finally {
      ws.cleanup();
    }
  });

  it("AC-5 positive control: an empty candidate..HEAD range passes freshness", async () => {
    const ws = makeWorkspace();
    try {
      // baseline report names HEAD — vacuous range, no findings expected on 05/06
      ws.writeReport(reportDocument());
      const result = await lintReviewReport({ workspaceRoot: ws.root, file: REL, git: gitStub() });
      expect(result.findings.filter((f) => f.rule === "REVIEW-LINT-05" || f.rule === "REVIEW-LINT-06")).toEqual([]);
    } finally {
      ws.cleanup();
    }
  });
});
