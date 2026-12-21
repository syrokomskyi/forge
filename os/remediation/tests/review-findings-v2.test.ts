/*
<MODULE_CONTRACT>
<purpose>RFC-0087 AC-2/AC-3: forge/review-findings@2 validation and pass arithmetic.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial v2 findings tests.</item></CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";

import { analyzeReviewFindingsV2, reviewFindingsV2VerdictFailures } from "../../rfc/review-findings-schema.ts";
import { persistedReviewContractFailures, type CommittedReview } from "../../rfc/handlers/implement-stamp-deviations.ts";
import { missingDeferredCaptures } from "../capture-gate.ts";
import type { OriginGit } from "../../rfc/verification-origin.ts";
import { createHash } from "node:crypto";

const sha = "a".repeat(40);
const entry = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "OBS-1",
  findingId: "finding-obs-1",
  kind: "finding",
  axis: "A",
  severity: "observation",
  status: "deferred",
  claim: "minor cleanup remains",
  fix: "clean it up",
  ...overrides,
});

const review = (observations: unknown[]): CommittedReview => ({
  path: "docs/reviews/code/packages-test/review-2026-12-21-12-00-packages-test.md",
  reviewId: "REVIEW-V2",
  reviewerSkill: "fo-review",
  reviewerModel: "test-model",
  date: "2026-12-21",
  diffRange: "base...HEAD",
  filesReviewed: ["packages/forge/os/rfc/review-findings-schema.ts"],
  observations,
  findingsSchema: "forge/review-findings@2",
  verdict: "approved",
  blockLevel: "pass",
  candidateSha: sha,
  contractSemantics: "none",
  deviations: [],
});

describe("forge/review-findings@2", () => {
  it("requires a durable findingId", () => {
    const broken = entry();
    delete broken["findingId"];
    const analysis = analyzeReviewFindingsV2([broken]);
    expect(analysis.errors.join("\n")).toContain("findingId");
  });

  it("rejects deferred outside observation severity", () => {
    const analysis = analyzeReviewFindingsV2([entry({ severity: "warning" })]);
    expect(analysis.errors).toContain("forge/review-findings@2 entry OBS-1 uses deferred outside observation findings");
  });

  it("rejects duplicate durable findingId values", () => {
    const analysis = analyzeReviewFindingsV2([entry(), entry({ id: "OBS-2" })]);
    expect(analysis.errors).toContain("forge/review-findings@2 duplicate durable findingId finding-obs-1");
  });

  it("admits pass when the only observations are deferred", () => {
    const analysis = analyzeReviewFindingsV2([entry()]);
    expect(analysis.errors).toEqual([]);
    expect(reviewFindingsV2VerdictFailures(analysis, "pass")).toEqual([]);
    expect(persistedReviewContractFailures(review([entry()]))).toEqual([]);
  });

  it("refuses pass when any observation remains open", () => {
    const analysis = analyzeReviewFindingsV2([entry({ status: "open" })]);
    expect(reviewFindingsV2VerdictFailures(analysis, "pass")).toContain("pass verdict carries open findings");
  });

  it("requires operator-attributed resolution for disputed or waived entries", () => {
    for (const status of ["disputed", "waived"]) {
      const analysis = analyzeReviewFindingsV2([entry({ severity: "warning", status })]);
      expect(analysis.errors.join("\n")).toContain("requires operator-attributed resolution");
    }
    const attributed = analyzeReviewFindingsV2([entry({ severity: "warning", status: "waived", resolution: "operator:human/tester approved disposition:waived at 2026-12-21T00:00:00.000Z: accepted the residual risk after independent review" })]);
    expect(attributed.errors).toEqual([]);
  });
});


describe("RFC-0087 AC-6 capture completeness gate", () => {
  const content = `${"report content"}`;
  const reportSha256 = createHash("sha256").update(content).digest("hex");
  const baseReview = review([entry()]);
  const captureReview: CommittedReview = { ...baseReview, reportSha256 };
  const event = [
    "schema: forge/remediation-event@1",
    "eventId: rme-123e4567-e89b-42d3-a456-426614174000",
    "eventType: finding-captured",
    "occurredAt: 2026-12-21T00:00:00.000Z",
    "actor: command:remediation.capture",
    "payload:",
    `  reportPath: ${baseReview.path}`,
    `  reportSha256: ${reportSha256}`,
    "  reviewId: REVIEW-V2",
    `  candidateSha: ${"a".repeat(40)}`,
    "  findingId: finding-obs-1",
    "  reportLocalId: OBS-1",
    "  status: deferred",
    "  severity: observation",
    `  claimSha256: c4bb0a1de60c04cb81a8a78e20d8d982993ce9d6d35e41e7db7064d326daf566`,
    "  toStatus: deferred",
    "",
  ].join("\n");
  const git = (files: Record<string, string>): OriginGit => ({
    run: async (args: string[]) => {
      if (args[0] === "ls-tree") return `${Object.keys(files).join("\n")}\n`;
      if (args[0] === "show") return files[String(args[1]).replace(/^HEAD:/, "")] ?? null;
      return null;
    },
  });

  it("refuses a deferred finding without exact evidence-bound capture", async () => {
    const result = await missingDeferredCaptures(git({}), captureReview);
    expect(result.missing).toEqual(["finding-obs-1"]);
  });

  it("accepts exact report path plus sha256 capture evidence", async () => {
    const result = await missingDeferredCaptures(git({ "docs/remediation/events/2026/12/finding-captured-rme-123e4567-e89b-42d3-a456-426614174000.yaml": event }), captureReview);
    expect(result.missing).toEqual([]);
    expect(result.malformed).toEqual([]);
  });
});
