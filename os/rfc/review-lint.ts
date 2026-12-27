/*
<MODULE_CONTRACT>
<purpose>RFC-0092 pre-commit review-report lint — applies the review-evidence gate's own predicates to one uncommitted report file so contract errors surface while they are still cheap to fix.</purpose>
<non-goals>
  <item>No mutation — the lint never writes, moves, renames or commits anything.</item>
  <item>No judgement of review quality — only the mechanical contract rules the gate will apply.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0092: initial review lint module.</item>
  <item>RFC-0107: REVIEW-LINT-09 copy-staleness — recomputed candidate surface hash verified against the embedded value with the correct mechanical value in the fixHint</item>
  <item>RFC-0108: lintReviewBinding target mode — the gate evaluator replays against committed state at HEAD with honest integration-time notEvaluated annotation</item>
</CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";

import { loadForgeConfig } from "../../src/config/forge-config.ts";
import {
  canonicalReviewFilename,
  collectCommittedReviews,
  dispatchReceiptFailure,
  parseCommittedReview,
  persistedReviewContractFailures,
  rawImplementationUnchanged,
  reviewOrderKey,
} from "./handlers/implement-stamp-deviations.ts";
import type { CommittedReview } from "./handlers/implement-stamp-deviations.ts";
import { analyzeReviewFindingsV2, reviewFindingsV2VerdictFailures } from "./review-findings-schema.ts";
import {
  missingDeferredCapturesInEvents,
  type RemediationEventBytes,
} from "../remediation/capture-gate.ts";
import { createOriginGit, type OriginGit } from "./verification-origin.ts";
import { implementationSurfaceHash } from "./implementation-surface-hash.ts";
import { evaluateIndependentReviewGate } from "./handlers/implement-stamp-deviations.ts";

export type ReviewLintRule =
  | "REVIEW-LINT-01"
  | "REVIEW-LINT-02"
  | "REVIEW-LINT-03"
  | "REVIEW-LINT-04"
  | "REVIEW-LINT-05"
  | "REVIEW-LINT-06"
  | "REVIEW-LINT-07"
  | "REVIEW-LINT-08"
  | "REVIEW-LINT-09"
  | "REVIEW-LINT-10";

export interface ReviewLintFinding {
  rule: ReviewLintRule;
  severity: "error" | "warning";
  message: string;
  fixHint?: string;
  gateRule?: "FLOW-INT-21" | "RFC-IMP-17";
}

export interface ReviewLintResult {
  file: string;
  head: string;
  verdict: "pass" | "fail";
  findings: ReviewLintFinding[];
  notEvaluated: Array<{ rule: string; reason: string }>;
}

export interface ReviewLintInput {
  workspaceRoot: string;
  /** Repository-relative report path (absolute paths inside the workspace are rebased). */
  file: string;
  /** Revision the report must name as candidateSha; default HEAD. */
  expectCandidate?: string;
  git?: OriginGit;
}

const GATE = "FLOW-INT-21" as const;

const finding = (
  rule: ReviewLintRule,
  message: string,
  fixHint?: string,
  severity: "error" | "warning" = "error",
): ReviewLintFinding => ({ rule, severity, message, ...(fixHint !== undefined ? { fixHint } : {}), gateRule: GATE });

/** Classify a persisted-contract failure message into the findings rule (LINT-03) or the document contract (LINT-02). */
const isFindingsDerived = (message: string, verdictFailures: ReadonlySet<string>): boolean =>
  message.startsWith("forge/review-findings@") || verdictFailures.has(message);

export async function lintReviewReport(input: ReviewLintInput): Promise<ReviewLintResult> {
  const git = input.git ?? createOriginGit(input.workspaceRoot);
  const findings: ReviewLintFinding[] = [];
  const notEvaluated: Array<{ rule: string; reason: string }> = [];

  const absolute = path.isAbsolute(input.file) ? input.file : path.join(input.workspaceRoot, input.file);
  const rel = path.relative(input.workspaceRoot, absolute).split(path.sep).join("/");
  const content = readFileSync(absolute, "utf8");

  const reviewsDir =
    loadForgeConfig(input.workspaceRoot).bindings?.paths?.reviewsDir ?? "docs/reviews";
  const normalizedReviewsDir = reviewsDir.replace(/\/+$/, "");

  const head = (await git.run(["rev-parse", "HEAD"]))?.trim() ?? "";
  const review: CommittedReview = parseCommittedReview(rel, content, normalizedReviewsDir);

  // REVIEW-LINT-01 — canonical filename grammar.
  if (!canonicalReviewFilename(rel, normalizedReviewsDir)) {
    findings.push(finding(
      "REVIEW-LINT-01",
      `${rel}: not a canonical review path — expected <reviewsDir>/code/<moduleFolder>/review-YYYY-MM-DD-HH-MM-<moduleFolder>.md with the folder name repeated in the basename and a real calendar date`,
      "place the report at its canonical path before committing; non-canonical files in the reviews tree are parsed as findings reports and fail the gate",
    ));
  }

  // REVIEW-LINT-02 / REVIEW-LINT-03 — the persisted contract, split by message origin.
  const analysis = analyzeReviewFindingsV2(review.observations);
  const verdictFailures = new Set(reviewFindingsV2VerdictFailures(analysis, review.blockLevel));
  for (const message of persistedReviewContractFailures(review)) {
    if (isFindingsDerived(message, verdictFailures)) {
      findings.push(finding(
        "REVIEW-LINT-03",
        message,
        "repair the forge/review-findings@2 entries in the draft — severity/kind/status shape and the verdict arithmetic must agree before the report is committed",
      ));
    } else {
      findings.push(finding(
        "REVIEW-LINT-02",
        message,
        "repair the frontmatter in the draft — once committed, canonical evidence is immutable and a malformed report costs a full re-review round",
      ));
    }
  }

  // REVIEW-LINT-04 — capture completeness against the post-joint-commit substrate:
  // committed events plus uncommitted worktree event files (worktree bytes win on
  // a path collision — they are what the joint commit will carry).
  {
    const analysisV2 = analyzeReviewFindingsV2(review.observations);
    if (analysisV2.deferredObservations.length > 0 && review.reportSha256 !== undefined) {
      const events = new Map<string, string>();
      const listing = await git.run(["ls-tree", "-r", "--name-only", "HEAD", "docs/remediation/events"]);
      if (listing !== null) {
        for (const p of listing.split("\n").map((l) => l.trim()).filter((l) => l.endsWith(".yaml"))) {
          const committed = await git.run(["show", `HEAD:${p}`]);
          if (committed !== null) events.set(p, committed);
        }
      }
      const eventsRoot = path.join(input.workspaceRoot, "docs/remediation/events");
      if (existsSync(eventsRoot)) {
        const walk = (dir: string): void => {
          for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith(".yaml")) {
              const relEvent = path.relative(input.workspaceRoot, full).split(path.sep).join("/");
              try {
                events.set(relEvent, readFileSync(full, "utf8"));
              } catch { /* unreadable worktree events are simply absent */ }
            }
          }
        };
        walk(eventsRoot);
      }
      const substrate: RemediationEventBytes[] = [...events.entries()].map(([p, c]) => ({ path: p, content: c }));
      const capture = missingDeferredCapturesInEvents(review, substrate);
      for (const findingId of capture.missing) {
        findings.push(finding(
          "REVIEW-LINT-04",
          `${review.reviewId}: deferred finding ${findingId} lacks an exact capture event in the remediation store (committed plus worktree)`,
          "run remediation.capture --review <report> after the draft is final and commit the report plus capture events jointly",
        ));
      }
      for (const malformed of capture.malformed.slice(0, 3)) {
        findings.push(finding("REVIEW-LINT-04", `${review.reviewId}: malformed remediation event evidence: ${malformed}`, undefined, "error"));
      }
    }
  }

  // REVIEW-LINT-05 — candidateSha shape, resolution, expectation.
  const expectRev = input.expectCandidate ?? "HEAD";
  const expectResolved = (await git.run(["rev-parse", "--verify", "-q", `${expectRev}^{commit}`]))?.trim() ?? null;
  const candidate = review.candidateSha;
  if (candidate === undefined || !/^[0-9a-f]{40}$/i.test(candidate)) {
    findings.push(finding(
      "REVIEW-LINT-05",
      "candidateSha missing or not the full 40-character sha",
      "record candidateSha as the exact 40-character commit the review judged",
    ));
  } else {
    const resolved = await git.run(["rev-parse", "--verify", "-q", `${candidate}^{commit}`]);
    if (resolved === null || resolved.trim() === "") {
      findings.push(finding(
        "REVIEW-LINT-05",
        `candidateSha ${candidate} does not resolve to a commit in this repository`,
        "the candidate must be a commit of this repository — an unresolvable candidate is unjudgeable evidence",
      ));
    } else if (expectResolved !== null && candidate.toLowerCase() !== expectResolved.toLowerCase()) {
      findings.push(finding(
        "REVIEW-LINT-05",
        `candidateSha ${candidate} differs from the expected candidate ${expectResolved} (${expectRev})`,
        "re-run the review against the final candidate or pass --expect-candidate naming the reviewed revision",
      ));
    }
  }

  // REVIEW-LINT-09 — RFC-0107 candidateSurfaceHash copy-staleness. A pasted or
  // stale hash is a guaranteed gate loop: the oracle compares it against the
  // HEAD hash and the mismatch reads as post-review mutation. Verified here,
  // while fixing is a paste away.
  const embeddedHash = review.candidateSurfaceHash;
  if (typeof embeddedHash === "string" && embeddedHash.trim() !== "") {
    if (!/^[0-9a-f]{64}$/i.test(embeddedHash)) {
      findings.push(finding(
        "REVIEW-LINT-09",
        "candidateSurfaceHash is present but not a 64-character hex digest — the field is inert and the report evaluates by the legacy oracle",
        "record the exact output of forge rfc.review.surface-hash --tree <candidateSha>",
        "warning",
      ));
    } else if (candidate !== undefined && /^[0-9a-f]{40}$/i.test(candidate)) {
      const recomputed = await implementationSurfaceHash(git, candidate, normalizedReviewsDir);
      if (recomputed === null) {
        notEvaluated.push({ rule: "REVIEW-LINT-09", reason: `the candidate tree ${candidate} is unreadable — hash comparison unverifiable` });
      } else if (recomputed.toLowerCase() !== embeddedHash.toLowerCase()) {
        findings.push(finding(
          "REVIEW-LINT-09",
          `candidateSurfaceHash does not match the candidate tree's implementation-surface hash — pasted or stale value`,
          `the mechanically computed value is ${recomputed} (forge rfc.review.surface-hash --tree ${candidate}) — embed exactly this, or the gate refuses the report as post-review mutation`,
          "warning",
        ));
      }
    }
  }

  // REVIEW-LINT-06 — post-candidate freshness: no blocking mutation in candidateSha..HEAD.
  if (candidate !== undefined && /^[0-9a-f]{40}$/i.test(candidate)) {
    if (git.runExit === undefined) {
      notEvaluated.push({ rule: "REVIEW-LINT-06", reason: "ancestry could not be probed (runExit unavailable on this git port)" });
    } else {
    const ancestry = await git.runExit(["merge-base", "--is-ancestor", candidate, "HEAD"]);
    if (ancestry !== null && ancestry.code !== 0) {
      findings.push(finding(
        "REVIEW-LINT-06",
        `candidateSha ${candidate} is not an ancestor of HEAD — the post-candidate freshness range cannot be evaluated`,
        "the reviewed candidate must lie on the history being integrated",
      ));
    } else if (ancestry !== null && ancestry.code === 0) {
      const allowedRfcIds = new Set([...(review.rfcIds ?? []), ...(review.rfcId !== undefined ? [review.rfcId] : [])]);
      const fresh = await rawImplementationUnchanged(git, candidate, allowedRfcIds, normalizedReviewsDir);
      if (fresh.unverifiable) {
        notEvaluated.push({ rule: "REVIEW-LINT-06", reason: "the candidateSha..HEAD range could not be read" });
      } else if (!fresh.unchanged) {
        const detail = fresh.stalePaths.length > 0 ? ` — blocking path(s): ${fresh.stalePaths.slice(0, 3).join(", ")}` : "";
        findings.push(finding(
          "REVIEW-LINT-06",
          `commit(s) in ${candidate.slice(0, 12)}..HEAD mutate implementation surface or committed canonical review evidence${detail}`,
          "name the post-bookkeeping HEAD as candidateSha and re-review, or confine intervening commits to evidence additions",
        ));
      } else if (candidate === head) {
        notEvaluated.push({
          rule: "REVIEW-LINT-06",
          reason: "candidateSha equals HEAD — the candidateSha..HEAD range is empty and the freshness rule passes vacuously; nothing post-candidate is being proven",
        });
      }
    } else {
      notEvaluated.push({ rule: "REVIEW-LINT-06", reason: "the ancestry probe itself failed — freshness is unproven rather than passed" });
    }
    }
  }

  // REVIEW-LINT-07 — newest-review ordering prediction.
  {
    const committed = await collectCommittedReviews(git, normalizedReviewsDir);
    const ids = new Set([...(review.rfcIds ?? []), ...(review.rfcId !== undefined ? [review.rfcId] : [])]);
    if (ids.size > 0) {
      const overlapping = committed.filter((other) => {
        if (other.path === rel) return false;
        const otherIds = new Set([...(other.rfcIds ?? []), ...(other.rfcId !== undefined ? [other.rfcId] : [])]);
        return [...ids].some((id) => otherIds.has(id));
      });
      const ownKey = reviewOrderKey(rel);
      for (const other of overlapping) {
        const otherKey = reviewOrderKey(other.path);
        if (otherKey >= ownKey && otherKey !== "0000") {
          findings.push(finding(
            "REVIEW-LINT-07",
            `${rel}: filename minute is not later than committed review ${other.path} for the same target id(s) — the committed evidence would outrank or tie this report`,
            "use the next unused minute in the review filename; same-minute ties are ordered by commit evidence the lint cannot predict",
          ));
          break;
        }
      }
    }
    notEvaluated.push({
      rule: "REVIEW-LINT-07",
      reason: "same-minute commit-order tie-breaks and parallel drafts on other machines are commit-topology facts the gate owns — a lint pass is an ordering prediction, not proof",
    });
  }

  // REVIEW-LINT-08 — dispatch receipt binding for fallback/subagent reviews.
  {
    const receiptFailure = await dispatchReceiptFailure(git, review, normalizedReviewsDir);
    if (receiptFailure !== null) {
      findings.push(finding(
        "REVIEW-LINT-08",
        receiptFailure,
        "dispatch through rfc.review.dispatch and bind the committed receipt with its exact sha256, or correct the isolation claim",
      ));
    }
  }

  return {
    file: rel,
    head,
    verdict: findings.some((f) => f.severity === "error") ? "fail" : "pass",
    findings,
    notEvaluated,
  };
}

/** Content-derived report hash helper exported for probes and the handler's usage diagnostics. */
export const reportSha256Of = (content: string): string =>
  createHash("sha256").update(content).digest("hex");

export interface ReviewBindingLintInput {
  workspaceRoot: string;
  /** The RFC/ADR id whose committed binding is evaluated. */
  target: string;
  git?: OriginGit;
}

export interface ReviewBindingLintResult {
  target: string;
  verdict: "pass" | "fail";
  findings: ReviewLintFinding[];
  notEvaluated: Array<{ rule: string; reason: string }>;
  /** The closing review path the gate named on success. */
  closingReview?: string;
}

/**
 * RFC-0108 target mode: replay the gate's own binding evaluation against the
 * committed state at HEAD. The evaluator is called, never reimplemented —
 * integrationBase is omitted (the stamp-time variant), so ancestry against
 * the integration base and the rebased freshness variant are honestly
 * annotated as integration-time questions rather than copied locally.
 * RFC-0107 dividend: for hash-carrying reports the content comparison at
 * HEAD is already a local question and the evaluator answers it fully.
 */
export async function lintReviewBinding(input: ReviewBindingLintInput): Promise<ReviewBindingLintResult> {
  const git = input.git ?? createOriginGit(input.workspaceRoot);
  const reviewsDir =
    loadForgeConfig(input.workspaceRoot).bindings?.paths?.reviewsDir ?? "docs/reviews";
  const normalizedReviewsDir = reviewsDir.replace(/\/+$/, "");

  const result = await evaluateIndependentReviewGate({
    rfcId: input.target,
    git,
    reviewsDir: normalizedReviewsDir,
  });
  const findings: ReviewLintFinding[] = result.errors.map((error) => ({
    rule: "REVIEW-LINT-10" as const,
    severity: "error" as const,
    message: error.message,
    ...(error.fixHint !== undefined ? { fixHint: error.fixHint } : {}),
    gateRule: "RFC-IMP-17" as const,
  }));
  return {
    target: input.target,
    verdict: findings.length === 0 ? "pass" : "fail",
    findings,
    notEvaluated: [{
      rule: "REVIEW-LINT-10",
      reason: "integration-base ancestry and the rebased freshness variant are integration-time inputs — the integration consult evaluates them against the real base; the binding chain, evidence integrity and (for hash-carrying reports) content freshness are fully evaluated here",
    }],
    ...(result.review !== undefined ? { closingReview: result.review } : {}),
  };
}
