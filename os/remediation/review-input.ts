/*
<MODULE_CONTRACT>
<purpose>RFC-0087 schema-valid v2 review report ingestion for remediation capture.</purpose>
<non-goals><item>No support for pre-v2/prose findings.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial v2 review input parser.</item></CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import { parse as parseYaml } from "yaml";

import { analyzeReviewFindingsV2, REVIEW_FINDINGS_V2_SCHEMA, type ReviewFindingV2 } from "../rfc/review-findings-schema.ts";

export interface CaptureReviewInput {
  reportPath: string;
  reportSha256: string;
  reviewId: string;
  candidateSha: string;
  entries: ReviewFindingV2[];
}

export function parseCaptureReviewInput(reportPath: string, content: string): { input?: CaptureReviewInput; errors: string[] } {
  const errors: string[] = [];
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return { errors: ["review report lacks YAML frontmatter"] };
  let fm: Record<string, unknown>;
  try {
    const parsed: unknown = parseYaml(match[1]!);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("frontmatter is not a mapping");
    fm = parsed as Record<string, unknown>;
  } catch (error) {
    return { errors: [`review report frontmatter is invalid YAML: ${(error as Error).message}`] };
  }
  if (fm["findingsSchema"] !== REVIEW_FINDINGS_V2_SCHEMA) {
    return { errors: [`review report findingsSchema must be ${REVIEW_FINDINGS_V2_SCHEMA}; pre-v2/prose findings are not operational remediation input`] };
  }
  const analysis = analyzeReviewFindingsV2(fm["observations"]);
  errors.push(...analysis.errors);
  const reviewId = typeof fm["reviewId"] === "string" ? fm["reviewId"].trim() : "";
  if (reviewId === "") errors.push("review report lacks reviewId");
  const candidateSha = typeof fm["candidateSha"] === "string" && /^[0-9a-f]{40}$/.test(fm["candidateSha"]) ? fm["candidateSha"] : undefined;
  if (candidateSha === undefined) errors.push("review report lacks a lowercase full candidateSha");
  if (errors.length > 0) return { errors };
  return {
    input: {
      reportPath,
      reportSha256: createHash("sha256").update(content).digest("hex"),
      reviewId,
      candidateSha: candidateSha!,
      entries: analysis.entries,
    },
    errors: [],
  };
}
