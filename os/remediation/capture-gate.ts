/*
<MODULE_CONTRACT>
<purpose>RFC-0087 committed capture-completeness gate for final v2 review evidence.</purpose>
<non-goals><item>No workspace-local trust — callers pass committed git evidence.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial capture completeness gate.</item></CHANGE_SUMMARY>
*/

import { parse as parseYaml } from "yaml";

import type { OriginGit } from "../rfc/verification-origin.ts";
import type { CommittedReview } from "../rfc/handlers/implement-stamp-deviations.ts";
import { analyzeReviewFindingsV2, REVIEW_FINDINGS_V2_SCHEMA } from "../rfc/review-findings-schema.ts";
import { remediationEventSchema } from "./schemas.ts";

export async function missingDeferredCaptures(
  git: OriginGit,
  review: CommittedReview,
): Promise<{ missing: string[]; malformed: string[]; unverifiable: boolean }> {
  if (review.findingsSchema !== REVIEW_FINDINGS_V2_SCHEMA || typeof review.reportSha256 !== "string") {
    return { missing: [], malformed: [], unverifiable: false };
  }
  const analysis = analyzeReviewFindingsV2(review.observations);
  const deferred = analysis.deferredObservations;
  if (deferred.length === 0) return { missing: [], malformed: [], unverifiable: false };
  const listing = await git.run(["ls-tree", "-r", "--name-only", "HEAD", "docs/remediation/events"]);
  if (listing === null) return { missing: [], malformed: [], unverifiable: true };
  const paths = listing.split("\n").map((line) => line.trim()).filter((line) => line.endsWith(".yaml"));
  const matched = new Set<string>();
  const malformed: string[] = [];
  for (const path of paths) {
    const content = await git.run(["show", `HEAD:${path}`]);
    if (content === null) return { missing: [], malformed, unverifiable: true };
    try {
      const parsed = remediationEventSchema.safeParse(parseYaml(content));
      if (!parsed.success) {
        malformed.push(`${path}: schema-invalid remediation event`);
        continue;
      }
      if (!parsed.data.eventType.startsWith("finding-")) continue;
      const p = parsed.data.payload;
      if (p["reportPath"] === review.path &&
          p["reportSha256"] === review.reportSha256 &&
          typeof p["findingId"] === "string" &&
          (p["toStatus"] === "deferred" || p["status"] === "deferred")) {
        matched.add(p["findingId"] as string);
      }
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
