/*
<MODULE_CONTRACT>
<purpose>RFC-0087 committed capture-completeness gate for final v2 review evidence.</purpose>
<non-goals><item>No workspace-local trust — callers pass committed git evidence.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial capture completeness gate.</item></CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";

import { parse as parseYaml } from "yaml";

import type { OriginGit } from "../rfc/verification-origin.ts";
import type { CommittedReview } from "../rfc/handlers/implement-stamp-deviations.ts";
import { analyzeReviewFindingsV2, REVIEW_FINDINGS_V2_SCHEMA } from "../rfc/review-findings-schema.ts";
import { remediationEventSchema } from "./schemas.ts";
import { remediationEventIntegrityProblem } from "./event-integrity.ts";

export interface RemediationEventBytes {
  path: string;
  content: string;
}

/**
 * RFC-0092: the capture-matching core over an explicit event substrate — the
 * committed-store gate and the pre-commit lint feed different byte sources
 * (git objects vs worktree files) through exactly one matching implementation.
 */
export function missingDeferredCapturesInEvents(
  review: CommittedReview,
  events: RemediationEventBytes[],
): { missing: string[]; malformed: string[]; unverifiable: boolean } {
  if (review.findingsSchema !== REVIEW_FINDINGS_V2_SCHEMA || typeof review.reportSha256 !== "string") {
    return { missing: [], malformed: [], unverifiable: false };
  }
  const analysis = analyzeReviewFindingsV2(review.observations);
  const deferred = analysis.deferredObservations;
  if (deferred.length === 0) return { missing: [], malformed: [], unverifiable: false };
  const matched = new Set<string>();
  const malformed: string[] = [];
  const wanted = new Map(deferred.map((entry) => [entry.findingId, entry] as const));
  const seenIds = new Set<string>();
  for (const { path, content } of events) {
    try {
      const parsed = remediationEventSchema.safeParse(parseYaml(content));
      if (!parsed.success) {
        malformed.push(`${path}: schema-invalid remediation event`);
        continue;
      }
      const integrity = remediationEventIntegrityProblem(path, parsed.data, seenIds);
      if (integrity !== null) {
        malformed.push(integrity);
        continue;
      }
      if (!parsed.data.eventType.startsWith("finding-")) continue;
      const p = parsed.data.payload;
      const findingId = typeof p["findingId"] === "string" ? p["findingId"] : undefined;
      const entry = findingId === undefined ? undefined : wanted.get(findingId);
      if (entry === undefined || review.candidateSha === undefined) continue;
      const exact =
        p["reportPath"] === review.path &&
        p["reportSha256"] === review.reportSha256 &&
        p["reviewId"] === review.reviewId &&
        p["candidateSha"] === review.candidateSha &&
        p["reportLocalId"] === entry.id &&
        p["status"] === entry.status &&
        p["severity"] === entry.severity &&
        p["claimSha256"] === createHash("sha256").update(entry.claim).digest("hex") &&
        p["toStatus"] === "deferred" && p["status"] === "deferred";
      if (exact) matched.add(entry.findingId);
    } catch {
      malformed.push(`${path}: invalid YAML`);
    }
  }
  return {
    missing: deferred.map((entry) => entry.findingId).filter((findingId) => !matched.has(findingId)),
    malformed,
    unverifiable: false,
  };
}

export async function missingDeferredCaptures(
  git: OriginGit,
  review: CommittedReview,
): Promise<{ missing: string[]; malformed: string[]; unverifiable: boolean }> {
  if (review.findingsSchema !== REVIEW_FINDINGS_V2_SCHEMA || typeof review.reportSha256 !== "string") {
    return { missing: [], malformed: [], unverifiable: false };
  }
  const analysis = analyzeReviewFindingsV2(review.observations);
  if (analysis.deferredObservations.length === 0) return { missing: [], malformed: [], unverifiable: false };
  const listing = await git.run(["ls-tree", "-r", "--name-only", "HEAD", "docs/remediation/events"]);
  if (listing === null) return { missing: [], malformed: [], unverifiable: true };
  const paths = listing.split("\n").map((line) => line.trim()).filter((line) => line.endsWith(".yaml"));
  const events: RemediationEventBytes[] = [];
  for (const path of paths) {
    const content = await git.run(["show", `HEAD:${path}`]);
    if (content === null) return { missing: [], malformed: [], unverifiable: true };
    events.push({ path, content });
  }
  return missingDeferredCapturesInEvents(review, events);
}
