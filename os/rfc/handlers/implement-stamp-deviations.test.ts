/*
<MODULE_CONTRACT>
<purpose>
RFC-1454: RFC-IMP-15 gate tests — a committed review report's amend
deviation blocks the stamp while absent from the RFC's `## Deviations`
section (AC-1); recorded deviations pass (AC-2); malformed entries block
(AC-3). Covers report-level and entry-level rfc binding, fix-only
reports, null reviewsDir, and fenced-example immunity.
</purpose>
<non-goals>
  <item>Do not exercise real git — OriginGit is stubbed with ls-tree/show responses.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0029: malformed typed review deviation regression test</item>
  <item>RFC-1454: RFC-IMP-15 deviation gate unit tests.</item>
  <item>RFC-1454: review deviations recorded in the RFC — IMP-15 gate, V-49 provenance, skill contract</item>
  <item>RFC-1513: batched committed-review reads evidence (AC-2, AC-3)</item>
</CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";
import { rfcCertificationMutationOnly, collectCommittedReviews, evaluateDeviationGate, parseDeviationsSection, persistedReviewContractFailures } from "./implement-stamp-deviations.ts";
import type { CommittedReview } from "./implement-stamp-deviations.ts";
import type { OriginGit } from "../verification-origin.ts";

const RFC_ID = "RFC-9001";
const REVIEWS_DIR = "docs/reviews";

const report = (fm: Record<string, unknown>): string => {
  const lines = Object.entries(fm).map(([k, v]) => `${k}: ${v}`);
  return `---\n${lines.join("\n")}\n---\n\n# review\n`;
};

/** Fake OriginGit — serves ls-tree for the reviews dir and show for each file. */
function fakeGit(files: Record<string, string>): OriginGit {
  return {
    run: async (args: string[]) => {
      if (args[0] === "ls-tree") return Object.keys(files).join("\n") + "\n";
      if (args[0] === "show") {
        const path = String(args[1] ?? "").replace(/^HEAD:/, "");
        return files[path] ?? null;
      }
      return null;
    },
  };
}

const DEVIATIONS_YAML = (entries: string) =>
  `designDeviations:\n${entries}`;

const gate = (files: Record<string, string>, body: string, reviewsDir: string | null = REVIEWS_DIR) =>
  evaluateDeviationGate({
    rfcId: RFC_ID,
    strippedRfcBody: body,
    git: fakeGit(files),
    reviewsDir,
  });

const amendReport = (id = "DEV-1") =>
  `---\nreviewId: REVIEW-1\nrfcId: ${RFC_ID}\n${DEVIATIONS_YAML(`  - id: ${id}\n    summary: x\n    resolution: amend\n`) }---\n\n# review\n`;

describe("RFC-IMP-15 — amend deviations must land in ## Deviations", () => {
  it("AC-1: blocks when an amend deviation is absent from the RFC", async () => {
    const res = await gate(
      { "docs/reviews/code/packages-test/review-2026-12-04-12-00-packages-test.md": amendReport() },
      "# RFC-9001\n",
    );
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.rule).toBe("RFC-IMP-15");
    expect(res.errors[0]!.message).toContain("DEV-1");
    expect(res.errors[0]!.message).toContain("REVIEW-1");
  });

  it("AC-2: passes when the deviation is recorded in ## Deviations", async () => {
    const res = await gate(
      { "docs/reviews/code/packages-test/review-2026-12-04-12-00-packages-test.md": amendReport() },
      "# RFC-9001\n\n## Deviations\n\n- DEV-1 (review REVIEW-1): both layouts demote headings.\n",
    );
    expect(res.errors).toHaveLength(0);
  });

  it("AC-3: blocks on a malformed entry (missing resolution)", async () => {
    const malformed = `---\nreviewId: REVIEW-1\nrfcId: ${RFC_ID}\ndesignDeviations:\n  - id: DEV-1\n    summary: x\n---\n\n# review\n`;
    const res = await gate(
      { "docs/reviews/code/packages-test/review-2026-12-04-12-00-packages-test.md": malformed },
      "# RFC-9001\n\n## Deviations\n\n- DEV-1 (review REVIEW-1): recorded.\n",
    );
    expect(res.errors.some((e) => e.message.includes("malformed"))).toBe(true);
  });

  it("AC-3: blocks on an unknown resolution", async () => {
    const malformed = `---\nreviewId: REVIEW-1\nrfcId: ${RFC_ID}\ndesignDeviations:\n  - id: DEV-1\n    resolution: maybe\n---\n\n# review\n`;
    const res = await gate({ "docs/reviews/code/packages-test/review-2026-12-04-12-00-packages-test.md": malformed }, "# RFC-9001\n");
    expect(res.errors.some((e) => e.message.includes("malformed"))).toBe(true);
  });

  it("fix deviations do not block", async () => {
    const fix = `---\nreviewId: REVIEW-1\nrfcId: ${RFC_ID}\ndesignDeviations:\n  - id: DEV-1\n    resolution: fix\n---\n\n# review\n`;
    const res = await gate({ "docs/reviews/code/packages-test/review-2026-12-04-12-00-packages-test.md": fix }, "# RFC-9001\n");
    expect(res.errors).toHaveLength(0);
  });

  it("reports without designDeviations and a null reviewsDir pass", async () => {
    const res = await gate(
      { "docs/reviews/code/packages-test/review-2026-12-04-12-00-packages-test.md": report({ reviewId: "REVIEW-1", rfcId: RFC_ID }) },
      "# RFC-9001\n",
    );
    expect(res.errors).toHaveLength(0);
    const noDir = await gate({ "docs/reviews/code/packages-test/review-2026-12-04-12-00-packages-test.md": amendReport() }, "# RFC-9001\n", null);
    expect(noDir.errors).toHaveLength(0);
  });

  it("deviations bound to another RFC via entry.rfc do not apply", async () => {
    const other = `---\nreviewId: REVIEW-1\nrfcId: ${RFC_ID}\ndesignDeviations:\n  - id: DEV-1\n    rfc: RFC-9999\n    resolution: amend\n---\n\n# review\n`;
    const res = await gate({ "docs/reviews/code/packages-test/review-2026-12-04-12-00-packages-test.md": other }, "# RFC-9001\n");
    expect(res.errors).toHaveLength(0);
  });

  it("multi-RFC reports bind via entry.rfc when report rfcId differs", async () => {
    const multi = `---\nreviewId: REVIEW-1\nrfcId: RFC-0001\ndesignDeviations:\n  - id: DEV-1\n    rfc: ${RFC_ID}\n    resolution: amend\n---\n\n# review\n`;
    const res = await gate({ "docs/reviews/code/packages-test/review-2026-12-04-12-00-packages-test.md": multi }, "# RFC-9001\n");
    expect(res.errors).toHaveLength(1);
  });

  it("a scalar designDeviations container is malformed evidence", async () => {
    const malformedContainer = `---
reviewId: REVIEW-1
rfcId: ${RFC_ID}
designDeviations: not-an-array
---

# review
`;
    const res = await gate({ "docs/reviews/code/packages-test/review-2026-12-04-12-00-packages-test.md": malformedContainer }, `# RFC-9001\n`);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.message).toContain("malformed committed evidence");
  });

  it("a malformed typed review cannot grant amend-deviation closure", async () => {
    const malformedBinding = `---
reviewId: REVIEW-1
rfcIds: ${RFC_ID}
designDeviations:
  - id: DEV-1
    rfc: ${RFC_ID}
    resolution: amend
---

# review
`;
    const res = await gate(
      { "docs/reviews/code/packages-test/review-2026-12-04-12-00-packages-test.md": malformedBinding },
      `# RFC-9001

## Deviations

- DEV-1 (review REVIEW-1): recorded.
`,
    );
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.message).toContain("malformed committed evidence");
  });

});

describe("RFC-1513 — batched committed-review reads (AC-2/AC-3)", () => {
  const FILES: Record<string, string> = {
    "docs/reviews/code/packages-test/review-2026-12-04-12-00-packages-test.md": amendReport(),
    "docs/reviews/code/packages-test/review-2026-12-04-12-01-packages-test.md": report({ reviewId: "REVIEW-2", rfcId: RFC_ID }),
    "docs/reviews/code/packages-test/review-2026-12-04-12-02-packages-test.md": report({ reviewId: "REVIEW-3", rfcId: "RFC-0001" }),
  };

  /** OriginGit stub — mode picks showMany absent, answering specs, or failing wholesale. */
  function batchedGit(
    files: Record<string, string>,
    mode: "absent" | "specs" | "null",
  ): { git: OriginGit; counters: { showManyCalls: number; showCalls: number } } {
    const counters = { showManyCalls: 0, showCalls: 0 };
    return {
      counters,
      git: {
        run: async (args: string[]) => {
          if (args[0] === "ls-tree") return Object.keys(files).join("\n") + "\n";
          if (args[0] === "show") {
            counters.showCalls++;
            return files[String(args[1] ?? "").replace(/^HEAD:/, "")] ?? null;
          }
          return null;
        },
        ...(mode === "absent"
          ? {}
          : {
              showMany: async (specs: string[]) => {
                counters.showManyCalls++;
                if (mode === "null") return null;
                return specs.map((s) => files[s.replace(/^HEAD:/, "")] ?? null);
              },
            }),
      },
    };
  }

  it("AC-2: one batched showMany call and zero per-file show calls when supported", async () => {
    const { git, counters } = batchedGit(FILES, "specs");
    const res = await evaluateDeviationGate({
      rfcId: RFC_ID,
      strippedRfcBody: "# RFC-9001\n",
      git,
      reviewsDir: REVIEWS_DIR,
    });
    expect(counters.showManyCalls, "exactly one batched read per collection").toBe(1);
    expect(counters.showCalls, "no per-file git show once showMany answers").toBe(0);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.message).toContain("DEV-1");
  });

  it("AC-3: batched and sequential paths produce the identical violation set", async () => {
    const body = "# RFC-9001\n\n## Deviations\n\n- DEV-9 (review REVIEW-9): unrelated.\n";
    const seq = await evaluateDeviationGate({
      rfcId: RFC_ID,
      strippedRfcBody: body,
      git: fakeGit(FILES),
      reviewsDir: REVIEWS_DIR,
    });
    const { git } = batchedGit(FILES, "specs");
    const batched = await evaluateDeviationGate({
      rfcId: RFC_ID,
      strippedRfcBody: body,
      git,
      reviewsDir: REVIEWS_DIR,
    });
    expect(batched.errors).toEqual(seq.errors);
  });

  it("falls back to sequential show calls when showMany resolves null wholesale", async () => {
    const { git, counters } = batchedGit(FILES, "null");
    const res = await evaluateDeviationGate({
      rfcId: RFC_ID,
      strippedRfcBody: "# RFC-9001\n",
      git,
      reviewsDir: REVIEWS_DIR,
    });
    expect(counters.showCalls).toBe(Object.keys(FILES).length);
    expect(res.errors).toHaveLength(1);
  });
});

describe("parseDeviationsSection", () => {
  it("ignores the grammar example inside a fenced block (caller strips)", () => {
    // The caller passes a fence-stripped body; fenced example content never arrives.
    const { entries, malformed } = parseDeviationsSection(
      "## Deviations\n\n- DEV-1 (review REVIEW-1): recorded.\n\nsome prose\n",
    );
    expect(entries).toEqual([{ id: "DEV-1", reviewId: "REVIEW-1" }]);
    expect(malformed).toHaveLength(0);
  });

  it("flags list lines that do not match the entry grammar", () => {
    const { malformed } = parseDeviationsSection(
      "## Deviations\n\n- just a note without provenance\n",
    );
    expect(malformed).toHaveLength(1);
  });
});


describe("RFC-0046 — forge/review-findings@1 schema validation", () => {
  const sha = "a".repeat(40);
  const base = (overrides: Partial<CommittedReview>): CommittedReview => ({
    path: "docs/reviews/code/packages-test/review-2026-12-10-12-00-packages-test.md",
    reviewId: "REVIEW-X",
    reviewerSkill: "fo-review",
    reviewerModel: "test-model",
    date: "2026-12-10",
    diffRange: "abc...HEAD",
    filesReviewed: ["a.ts"],
    observations: [],
    verdict: "approved",
    blockLevel: "pass",
    candidateSha: sha,
    contractSemantics: "none",
    deviations: [],
    ...overrides,
  });
  const entry = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: "OBS-1",
    kind: "finding",
    axis: "A",
    severity: "warning",
    status: "resolved",
    claim: "something is wrong",
    fix: "do the fix",
    ...overrides,
  });

  it("valid declared-schema report with all-resolved entries and pass verdict passes", () => {
    const review = base({ findingsSchema: "forge/review-findings@1", observations: [entry()] });
    expect(persistedReviewContractFailures(review)).toHaveLength(0);
  });

  it("valid open warning entry with warning verdict passes", () => {
    const review = base({
      findingsSchema: "forge/review-findings@1",
      observations: [entry({ status: "open" })],
      blockLevel: "warning",
      verdict: "needs-revision",
    });
    expect(persistedReviewContractFailures(review)).toHaveLength(0);
  });

  it("mixed string/object array refuses", () => {
    const review = base({ findingsSchema: "forge/review-findings@1", observations: ["legacy string", entry()] });
    expect(persistedReviewContractFailures(review).some((f) => f.includes("mixed string/object"))).toBe(true);
  });

  it("out-of-enum severity refuses", () => {
    const review = base({ findingsSchema: "forge/review-findings@1", observations: [entry({ severity: "major" })] });
    expect(persistedReviewContractFailures(review).some((f) => f.includes("severity outside closed vocabulary"))).toBe(true);
  });

  it("duplicate id refuses", () => {
    const review = base({ findingsSchema: "forge/review-findings@1", observations: [entry(), entry()] });
    expect(persistedReviewContractFailures(review).some((f) => f.includes("duplicate finding id OBS-1"))).toBe(true);
  });

  it("note carrying fix refuses", () => {
    const note = { ...entry({ kind: "note" }) };
    const review = base({ findingsSchema: "forge/review-findings@1", observations: [note] });
    expect(persistedReviewContractFailures(review).some((f) => f.includes("must not carry fix"))).toBe(true);
  });

  it("finding missing fix refuses", () => {
    const broken = entry();
    delete broken["fix"];
    const review = base({ findingsSchema: "forge/review-findings@1", observations: [broken] });
    expect(persistedReviewContractFailures(review).some((f) => f.includes("missing fix"))).toBe(true);
  });

  it("open critical with warning verdict refuses", () => {
    const review = base({
      findingsSchema: "forge/review-findings@1",
      observations: [entry({ status: "open", severity: "critical" })],
      blockLevel: "warning",
      verdict: "needs-revision",
    });
    expect(persistedReviewContractFailures(review).some((f) => f.includes("open critical findings require hard-block or soft-block"))).toBe(true);
  });

  it("open finding with pass verdict refuses", () => {
    const review = base({
      findingsSchema: "forge/review-findings@1",
      observations: [entry({ status: "open" })],
    });
    expect(persistedReviewContractFailures(review).some((f) => f.includes("pass"))).toBe(true);
  });

  it("pre-contract regression: pass with string observations still fails the count rule", () => {
    const review = base({ observations: ["some legacy observation"] });
    expect(persistedReviewContractFailures(review).some((f) => f.includes("pass verdict carries observations"))).toBe(true);
  });

  it("unknown schema id refuses", () => {
    const review = base({ findingsSchema: "forge/review-findings@3", observations: [] });
    expect(persistedReviewContractFailures(review).some((f) => f.includes("unknown findingsSchema"))).toBe(true);
  });

  it("malformed location refuses", () => {
    const review = base({ findingsSchema: "forge/review-findings@1", observations: [entry({ location: { path: "" } })] });
    expect(persistedReviewContractFailures(review).some((f) => f.includes("location malformed"))).toBe(true);
  });

  it("valid location passes", () => {
    const review = base({ findingsSchema: "forge/review-findings@1", observations: [entry({ location: { path: "a.ts", line: 3 } })] });
    expect(persistedReviewContractFailures(review)).toHaveLength(0);
  });

  it("axis H is valid", () => {
    const review = base({ findingsSchema: "forge/review-findings@1", observations: [entry({ axis: "H" })] });
    expect(persistedReviewContractFailures(review)).toHaveLength(0);
  });

  it("warning verdict with empty observations in a schema report refuses", () => {
    const review = base({ findingsSchema: "forge/review-findings@1", observations: [], blockLevel: "warning", verdict: "needs-revision" });
    expect(persistedReviewContractFailures(review).some((f) => f.includes("no open findings"))).toBe(true);
  });

  it("hard-block with no open critical refuses", () => {
    const review = base({ findingsSchema: "forge/review-findings@1", observations: [entry()], blockLevel: "hard-block", verdict: "rejected" });
    expect(persistedReviewContractFailures(review).some((f) => f.includes("no open critical"))).toBe(true);
  });

  it("hard-block with an open critical passes", () => {
    const review = base({ findingsSchema: "forge/review-findings@1", observations: [entry({ status: "open", severity: "critical" })], blockLevel: "hard-block", verdict: "rejected" });
    expect(persistedReviewContractFailures(review)).toHaveLength(0);
  });

  it("soft-block with operator escalation and no open entries passes (escalation-justified)", () => {
    const review = base({ findingsSchema: "forge/review-findings@1", observations: [entry()], blockLevel: "soft-block", verdict: "needs-revision", escalation: "operator" });
    expect(persistedReviewContractFailures(review)).toHaveLength(0);
  });

  it("empty observations with warning verdict refuses; with pass passes", () => {
    const warn = base({ findingsSchema: "forge/review-findings@1", observations: [], blockLevel: "warning", verdict: "needs-revision" });
    expect(persistedReviewContractFailures(warn).some((f) => f.includes("no open findings"))).toBe(true);
    const passR = base({ findingsSchema: "forge/review-findings@1", observations: [] });
    expect(persistedReviewContractFailures(passR)).toHaveLength(0);
  });

  it("pre-contract regression: warning with empty observations still fails the count rule", () => {
    const review = base({ observations: [], blockLevel: "warning", verdict: "needs-revision" });
    expect(persistedReviewContractFailures(review).some((f) => f.includes("warning verdict carries no tracked observations"))).toBe(true);
  });
});

describe("RFC-0046 — YAML frontmatter to gate path coverage", () => {
  const sha = "b".repeat(40);
  const yamlReport = (observations: string, extra = "") =>
    `---\nreviewId: REVIEW-CODE-2026-12-10-09\nrfcId: RFC-9002\ndate: 2026-12-10\nreviewer:\n  skill: fo-review\n  isolation: subagent\n  model: test-model\nblockLevel: pass\nverdict: approved\ncontractSemantics: none\nescalation: none\ncandidateSha: ${sha}\ndiffRange: abc...HEAD\nfilesReviewed:\n  - a.ts\nfindingsSchema: forge/review-findings@1\n${extra}observations:\n${observations}---\n\n# review\n`;

  it("valid YAML object entries survive extraction and pass the gate", async () => {
    const obs = "  - id: OBS-A-1\n    kind: finding\n    axis: A\n    severity: warning\n    status: resolved\n    claim: x\n    fix: y\n";
    const git = {
      run: async (args: string[]) => {
        if (args[0] === "ls-tree") return "docs/reviews/code/packages-test/review-2026-12-10-12-00-packages-test.md\n";
        if (args[0] === "show") return yamlReport(obs);
        return null;
      },
    } as unknown as OriginGit;
    const reviews = await collectCommittedReviews(git, "docs/reviews");
    expect(reviews).toHaveLength(1);
    expect(reviews[0]!.findingsSchema).toBe("forge/review-findings@1");
    expect(reviews[0]!.malformed).toBe(false);
    expect(persistedReviewContractFailures(reviews[0]!)).toHaveLength(0);
  });

  it("non-string findingsSchema marks the report malformed at extraction", async () => {
    const obs = "  - id: OBS-A-1\n    kind: finding\n    axis: A\n    severity: warning\n    status: resolved\n    claim: x\n    fix: y\n";
    const git = {
      run: async (args: string[]) => {
        if (args[0] === "ls-tree") return "docs/reviews/code/packages-test/review-2026-12-10-12-00-packages-test.md\n";
        if (args[0] === "show") return yamlReport(obs, "findingsSchema: 42\n");
        return null;
      },
    } as unknown as OriginGit;
    const reviews = await collectCommittedReviews(git, "docs/reviews");
    expect(reviews[0]!.malformed).toBe(true);
  });

  it("out-of-enum YAML severity is caught through the extraction path", async () => {
    const obs = "  - id: OBS-A-1\n    kind: finding\n    axis: A\n    severity: major\n    status: open\n    claim: x\n    fix: y\n";
    const git = {
      run: async (args: string[]) => {
        if (args[0] === "ls-tree") return "docs/reviews/code/packages-test/review-2026-12-10-12-00-packages-test.md\n";
        if (args[0] === "show") return yamlReport(obs);
        return null;
      },
    } as unknown as OriginGit;
    const reviews = await collectCommittedReviews(git, "docs/reviews");
    const failures = persistedReviewContractFailures(reviews[0]!);
    expect(failures.some((f) => f.includes("severity outside closed vocabulary"))).toBe(true);
  });
});


describe("certification metadata", () => {
  const before = `---\nstatus: accepted\nupdatedAt: 2026-01-01\n---\n\n## Acceptance criteria\n\n- [ ] AC-1: works\n`;
  const after = before.replace("status: accepted", "status: implemented\nimplementedAt: 2026-01-02").replace("updatedAt: 2026-01-01", "updatedAt: 2026-01-02").replace("[ ]", "[x]");
  it("accepts absent, empty and YAML null previous stamps while rejecting strings and semantic edits", () => {
    for (const value of ["", "implementedAt: \n", "implementedAt: null\n", "implementedAt: ~\n"]) {
      expect(rfcCertificationMutationOnly(before.replace("updatedAt:", `${value}updatedAt:`), after)).toBe(true);
    }
    for (const value of ['"null"', "2026-01-01"]) {
      expect(rfcCertificationMutationOnly(before.replace("updatedAt:", `implementedAt: ${value}\nupdatedAt:`), after)).toBe(false);
    }
    expect(rfcCertificationMutationOnly(before, after.replace("works", "changed"))).toBe(false);
    expect(rfcCertificationMutationOnly(before.replace("[ ]", "[x]"), after.replace("[x]", "[ ]"))).toBe(false);
    expect(rfcCertificationMutationOnly(before, after.replace("implementedAt: 2026-01-02", "implementedAt: null"))).toBe(false);
  });
});
