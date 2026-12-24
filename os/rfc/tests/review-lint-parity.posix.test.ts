/*
<MODULE_CONTRACT>
<purpose>RFC-0092 parity probe (AC-6): lint verdicts over real fixture repositories
equal the persisted-report adjudication the integrate gate itself applies.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0092: parity probe.</item></CHANGE_SUMMARY>
*/

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createOriginGit } from "../verification-origin.ts";
import { lintReviewReport } from "../review-lint.ts";
import { parseCommittedReview, persistedReviewContractFailures, rawImplementationUnchanged } from "../handlers/implement-stamp-deviations.ts";
import { missingDeferredCaptures } from "../../remediation/capture-gate.ts";
import { commit, makeRepo, writeFiles } from "./terminal-fixtures.ts";
import { reportDocument, HEAD_SHA } from "./review-lint-fixture.ts";

const FORGE_YAML = [
  "schema: forge/config@1",
  "project:",
  "  name: fixture",
  "paths: {}",
  "bindings:",
  "  schema: forge/bindings@1",
  "  commands: {}",
  "  paths:",
  "    reviewsDir: docs/reviews",
  "",
].join("\n");

function seededRepo(): { root: string; cleanup: () => void } {
  const repo = makeRepo({
    "forge.yaml": FORGE_YAML,
    "docs/remediation/events/.gitkeep": "",
  });
  return { root: repo.repo, cleanup: repo.cleanup };
}

const REL = "docs/reviews/code/packages-forge/review-2026-12-24-09-00-packages-forge.md";

describe("rfc.review.lint parity with the gate (RFC-0092)", () => {
  it("AC-6: a committed well-formed report yields no REVIEW-LINT-01..06 findings — matching the gate's own predicates", async () => {
    const { root, cleanup } = seededRepo();
    try {
      const report = reportDocument({ candidateSha: commit(root, "base", { "base.txt": "x" }) });
      writeFiles(root, { [REL]: report });
      const head = createOriginGit(root);
      const result = await lintReviewReport({ workspaceRoot: root, file: REL, git: head });
      const core = result.findings.filter((f) =>
        ["REVIEW-LINT-01", "REVIEW-LINT-02", "REVIEW-LINT-03", "REVIEW-LINT-04", "REVIEW-LINT-05", "REVIEW-LINT-06"].includes(f.rule),
      );
      // gate-side independent adjudication over the same file
      const committedReview = await parseCommittedReview(REL, readFileSync(join(root, REL), "utf8"), "docs/reviews");
      expect(persistedReviewContractFailures(committedReview)).toEqual([]);
      expect(core).toEqual([]);
      // F-1 control: the same report committed at HEAD must not outrank itself under REVIEW-LINT-07
      commit(root, "review evidence", { [REL]: report });
      const committedResult = await lintReviewReport({ workspaceRoot: root, file: REL, git: head });
      expect(committedResult.findings.filter((f) => f.rule === "REVIEW-LINT-07" && f.severity === "error")).toEqual([]);
    } finally {
      cleanup();
    }
  });

  it("AC-6: a persisted-contract violation produces the same failure text as the gate's predicate", async () => {
    const { root, cleanup } = seededRepo();
    try {
      const bad = reportDocument({ candidateSha: commit(root, "base", { "base.txt": "x" }) })
        .replace("filesReviewed:\n- packages/forge/os/rfc/review-lint.ts", "filesReviewed: []");
      commit(root, "review evidence", { [REL]: bad });
      const git = createOriginGit(root);
      const result = await lintReviewReport({ workspaceRoot: root, file: REL, git });
      const lint02 = result.findings.filter((f) => f.rule === "REVIEW-LINT-02");
      expect(lint02.length).toBeGreaterThan(0);
      // the gate's own predicate names the identical failure
      const committedBad = await parseCommittedReview(REL, readFileSync(join(root, REL), "utf8"), "docs/reviews");
      const gateFailures = persistedReviewContractFailures(committedBad);
      for (const failure of gateFailures) {
        expect(lint02.some((f) => f.message.includes(failure))).toBe(true);
      }
    } finally {
      cleanup();
    }
  });

  it("AC-6: the lint's freshness verdict equals rawImplementationUnchanged over the same candidate", async () => {
    const { root, cleanup } = seededRepo();
    try {
      const candidate = commit(root, "base", { "base.txt": "x" });
      const report = reportDocument({ candidateSha: candidate });
      commit(root, "review evidence", { [REL]: report });
      // blocking implementation mutation after the candidate
      commit(root, "implementation mutation", { "packages/forge/os/rfc/review-lint.ts": "export const x = 1;\n" });
      const git = createOriginGit(root);
      const result = await lintReviewReport({ workspaceRoot: root, file: REL, git });
      const lint06 = result.findings.filter((f) => f.rule === "REVIEW-LINT-06" && f.severity === "error");
      // independent adjudication
      const raw = await rawImplementationUnchanged(git, candidate, new Set(["RFC-0092"]), "docs/reviews");
      expect(raw.unchanged).toBe(false);
      expect(lint06.length).toBe(1);
      expect(lint06[0]!.message).toContain("packages/forge/os/rfc/review-lint.ts");
    } finally {
      cleanup();
    }
  });

  it("AC-6: committed capture events adjudicated through the gate's own parser satisfy the lint identically", async () => {
    const { root, cleanup } = seededRepo();
    try {
      const candidate = commit(root, "base", { "base.txt": "x" });
      const report = reportDocument({ candidateSha: candidate });
      commit(root, "review evidence", { [REL]: report });
      const git = createOriginGit(root);
      const committed = await parseCommittedReview(REL, readFileSync(join(root, REL), "utf8"), "docs/reviews");
      const missing = await missingDeferredCaptures(git, committed);
      const result = await lintReviewReport({ workspaceRoot: root, file: REL, git });
      // both adjudications agree: a report with no deferred findings misses nothing
      expect(missing.missing).toEqual([]);
      expect(result.findings.filter((f) => f.rule === "REVIEW-LINT-04" && f.severity === "error")).toEqual([]);
    } finally {
      cleanup();
    }
  });
});
