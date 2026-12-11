/*
<MODULE_CONTRACT>
<purpose>
T-0026 contract tests — the review/fix pair treats only evidence-backed
violations as findings. Covers the producer filter text, the consumer
no-demotion rule, four report shapes through the persisted review contract,
and the two negative controls that must keep refusing.
</purpose>
<non-goals>
  <item>Not a runtime review dispatcher — report assembly is exercised through persistedReviewContractFailures with committed-review fixtures.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>T-0026: actionable review findings — producer filter, consumer no-demotion, four scenarios, negative controls.</item>
</CHANGE_SUMMARY>
*/

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { persistedReviewContractFailures } from "../../os/rfc/handlers/implement-stamp-deviations.ts";
import type { CommittedReview } from "../../os/rfc/handlers/implement-stamp-deviations.ts";

const skillsRoot = new URL("../../skills/", import.meta.url);
const reviewSkill = readFileSync(new URL("fo/fo-review/SKILL.md", skillsRoot), "utf8");
const fixSkill = readFileSync(new URL("fo/fo-fix/SKILL.md", skillsRoot), "utf8");
const implementSkill = readFileSync(new URL("fo/fo-idea-implement/SKILL.md", skillsRoot), "utf8");
const sharedConventions = readFileSync(new URL("_shared/fo-pipeline-conventions.md", skillsRoot), "utf8");

const SHA = "a".repeat(40);

const report = (overrides: Partial<CommittedReview> = {}): CommittedReview => ({
  path: "docs/reviews/code/packages-test/review-2026-12-11-12-00-packages-test.md",
  reviewId: "REVIEW-CODE-2026-12-11-12",
  reviewerSkill: "fo-review",
  reviewerModel: "test-model",
  date: "2026-12-11",
  diffRange: "develop...HEAD",
  filesReviewed: ["packages/test/src/flags.ts"],
  candidateSha: SHA,
  contractSemantics: "none",
  findingsSchema: "forge/review-findings@1",
  blockLevel: "pass",
  verdict: "approved",
  observations: [],
  deviations: [],
  ...overrides,
});

const finding = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  kind: "finding",
  axis: "A",
  severity: "warning",
  status: "open",
  claim: "The command is invoked with an unsupported flag, so the documented invocation fails.",
  fix: "Use the documented flag and verify the command on the reviewed candidate.",
  ...overrides,
});

/** The consumer contract: only open `kind: finding` entries are work items. */
const fixWorklist = (review: CommittedReview): string[] =>
  (review.observations ?? [])
    .filter(
      (entry): entry is Record<string, unknown> =>
        entry !== null && typeof entry === "object" && !Array.isArray(entry),
    )
    .filter((entry) => entry["kind"] === "finding" && entry["status"] === "open")
    .map((entry) => String(entry["id"]));

describe("producer discipline — evidence before entries", () => {
  it("fo-review carries the two-question actionability filter and omits preferences", () => {
    expect(reviewSkill).toContain("### Actionability filter");
    expect(reviewSkill).toContain("Which requirement");
    expect(reviewSkill).toContain("What observable consequence");
    expect(reviewSkill).toContain("Omit the comment");
    expect(reviewSkill).toContain("never taste");
  });

  it("fo-review no longer admits a cosmetic finding", () => {
    expect(reviewSkill).not.toContain("A one-line cosmetic rename is enough");
    expect(reviewSkill).toContain("A preference between compliant choices is not a recorded finding");
    expect(reviewSkill).toContain("`observations: []`");
  });

  it("the installed shared blocking semantics carry the same boundary", () => {
    expect(sharedConventions).toContain("**Actionability.**");
    expect(sharedConventions).toContain("zero recorded findings");
    expect(sharedConventions).toContain("never weakens the rule that any open finding blocks a `pass`");
  });
});

describe("consumer discipline — recorded findings stay actionable", () => {
  it("fo-fix cannot remove, demote, or waive a recorded finding as cosmetic", () => {
    expect(fixSkill).toContain("cannot remove, demote, or waive it");
    expect(fixSkill).toContain("even when the patch is one character");
    expect(fixSkill).toContain("Reclassifying a recorded finding as cosmetic is not a disposition");
    expect(fixSkill).not.toContain("including cosmetic ones");
  });

  it("fo-fix derives the worklist from the same predicate the scenarios model", () => {
    expect(fixSkill).toContain("`kind: finding` with `status: open`");
    expect(fixSkill).toContain("entries with `kind: note` carry no fix obligation");
    expect(fixSkill).toContain("axis-section prose is non-operative elaboration");
  });

  it("the implementation pipeline routes on open findings, not cosmetic observations", () => {
    expect(implementSkill).toContain("any open finding");
    expect(implementSkill).not.toContain("cosmetic observation");
  });
});

describe("scenario 1 — a cosmetic-only diff ends at review", () => {
  it("assembles as pass with an empty observations array and produces zero work items", () => {
    const review = report({ blockLevel: "pass", verdict: "approved", observations: [] });
    expect(persistedReviewContractFailures(review)).toEqual([]);
    expect(fixWorklist(review)).toEqual([]);
  });
});

describe("scenario 2 — a wrong CLI flag alone is a finding", () => {
  it("assembles as warning with one open finding and one work item", () => {
    const review = report({
      blockLevel: "warning",
      verdict: "needs-revision",
      observations: [finding("OBS-FLAG")],
    });
    expect(persistedReviewContractFailures(review)).toEqual([]);
    expect(fixWorklist(review)).toEqual(["OBS-FLAG"]);
  });
});

describe("scenario 3 — a mixed diff fixes only the broken behaviour", () => {
  it("keeps the flag finding and leaves the omitted rename out of every entry", () => {
    const review = report({
      blockLevel: "warning",
      verdict: "needs-revision",
      observations: [finding("OBS-FLAG")],
    });
    expect(persistedReviewContractFailures(review)).toEqual([]);
    expect(review.observations).toHaveLength(1);
    expect(fixWorklist(review)).toEqual(["OBS-FLAG"]);
    const serialized = JSON.stringify(review.observations).toLowerCase();
    expect(serialized).not.toContain("rename");
    expect(serialized).not.toContain("preference");
  });

  it("an open note still counts as open for verdict arithmetic but is not a work item", () => {
    const review = report({
      blockLevel: "warning",
      verdict: "needs-revision",
      observations: [
        {
          id: "OBS-OPEN-NOTE",
          kind: "note",
          axis: "F",
          severity: "observation",
          status: "open",
          claim: "An accepted residual remains tracked until the next round.",
        },
      ],
    });
    expect(persistedReviewContractFailures(review)).toEqual([]);
    expect(fixWorklist(review)).toEqual([]);
  });
});

describe("scenario 4 — a previously recorded open finding survives a cosmetic prefer", () => {
  it("keeps the finding id and work item, and a pass verdict cannot close it", () => {
    const review = report({
      blockLevel: "warning",
      verdict: "needs-revision",
      observations: [
        finding("OBS-FLAG", {
          claim: "Round 1 finding: the documented invocation uses an unsupported flag.",
          location: { path: "packages/test/src/flags.ts", line: 12 },
        }),
      ],
    });
    expect(persistedReviewContractFailures(review)).toEqual([]);
    expect(fixWorklist(review)).toEqual(["OBS-FLAG"]);

    const reclassified = report({
      blockLevel: "pass",
      verdict: "approved",
      observations: review.observations,
    });
    expect(
      persistedReviewContractFailures(reclassified).some((failure) =>
        failure.includes("pass verdict carries open findings"),
      ),
    ).toBe(true);
  });
});

describe("negative controls", () => {
  it("a malformed structured entry still fails assembly", () => {
    const review = report({
      blockLevel: "warning",
      verdict: "needs-revision",
      observations: ["legacy string", finding("OBS-FLAG")],
    });
    expect(
      persistedReviewContractFailures(review).some((failure) =>
        failure.includes("mixed string/object"),
      ),
    ).toBe(true);
  });

  it("an open critical entry under a warning verdict still fails", () => {
    const review = report({
      blockLevel: "warning",
      verdict: "needs-revision",
      observations: [finding("OBS-CRITICAL", { severity: "critical" })],
    });
    expect(
      persistedReviewContractFailures(review).some((failure) =>
        failure.includes("open critical findings require hard-block or soft-block"),
      ),
    ).toBe(true);
  });
});
