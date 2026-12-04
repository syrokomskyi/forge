/*
<MODULE_CONTRACT>
<purpose>RFC-0029 integration-bound review evidence detection. Identifies RFC
implementation work in a branch delta and evaluates the committed independent
review verdict before flow.integrate may land it on develop.</purpose>
<non-goals><item>No review authorship judgment beyond the committed frontmatter contract.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0029: integration review evidence gate</item></CHANGE_SUMMARY>
*/

import { createOriginGit, type OriginGit } from "./verification-origin.ts";
import { evaluateIndependentReviewGate } from "./handlers/implement-stamp-deviations.ts";

const IMPLEMENT_SUBJECT = /^implement(?:\([^)]*\))?!?:/i;
const RFC_ID = /RFC-\d{4}/gi;
const RFC_PATH = /^docs\/rfcs\/(?:archive\/)?rfc-(\d{4})-[^/]+\.md$/;

export interface ReviewEvidenceFailure {
  rfcId: string | null;
  message: string;
  fixHint?: string;
}

export interface IntegrationReviewEvidenceResult {
  required: string[];
  unverifiable: boolean;
  failures: ReviewEvidenceFailure[];
}

function implementationSurface(path: string): boolean {
  // Governance evidence itself is not implementation. Behavioral docs,
  // instructions, skills, hooks, configuration, source, dependencies, and
  // consumer-specific layouts all count: false negatives are enforcement
  // bypasses, while a docs-heavy false positive only asks for review.
  if (/^docs\/(rfcs|reviews|sessions|metrics|audits)\//.test(path)) return false;
  if (/\.generated\.(yaml|yml|json|md)$/.test(path)) return false;
  return !/^(README|CHANGELOG|LICENSE|SECURITY|CONTRIBUTING)(\.[A-Za-z]+)?$/i.test(path);
}

/**
 * RFCs whose implementation the delta appears to carry. Positive signals:
 * explicit `implement: RFC-NNNN` subjects, or an RFC artifact plus a real
 * implementation-surface change in the same delta. Review/fix commits alone
 * do not invent a requirement, but they do not erase the initial signal either.
 */
export async function detectRfcImplementationIds(
  git: OriginGit,
  base: string,
  head: string,
): Promise<{ ids: string[]; unverifiable: boolean }> {
  const ids = new Set<string>();
  let unverifiable = false;
  const log = await git.run(["log", "--format=%B%x00", `${base}..${head}`]);
  if (log === null) unverifiable = true;
  for (const message of (log ?? "").split("\0")) {
    const subject = message.split("\n", 1)[0] ?? "";
    const implementationShaped = IMPLEMENT_SUBJECT.test(subject.trim()) || /^X-RFC:\s*RFC-\d{4}/im.test(message);
    if (!implementationShaped) continue;
    for (const match of message.matchAll(RFC_ID)) ids.add(match[0]!.toUpperCase());
  }

  const diff = await git.run(["diff", "--name-only", base, head]);
  if (diff === null) unverifiable = true;
  const paths = (diff ?? "").split("\n").map((p) => p.trim()).filter(Boolean);
  const rfcIds = new Set<string>();
  for (const path of paths) {
    const match = RFC_PATH.exec(path);
    if (match) rfcIds.add(`RFC-${match[1]}`);
  }
  if (rfcIds.size > 0 && paths.some(implementationSurface)) {
    for (const id of rfcIds) ids.add(id);
  }
  return { ids: [...ids].sort(), unverifiable };
}

/** Evaluate every RFC implementation signal against the newest committed review. */
export async function evaluateIntegrationReviewEvidence(input: {
  workspaceRoot: string;
  base: string;
  head: string;
  reviewsDir: string | null;
  git?: OriginGit;
}): Promise<IntegrationReviewEvidenceResult> {
  const git = input.git ?? createOriginGit(input.workspaceRoot);
  const detected = await detectRfcImplementationIds(git, input.base, input.head);
  const failures: ReviewEvidenceFailure[] = [];
  if (detected.unverifiable) {
    failures.push({
      rfcId: null,
      message: "the branch delta could not be read — independent-review requirements are unprovable",
      fixHint: "repair the git evidence surface and re-run flow.integrate",
    });
  }
  for (const rfcId of detected.ids) {
    const result = await evaluateIndependentReviewGate({ rfcId, git, reviewsDir: input.reviewsDir });
    for (const error of result.errors) {
      failures.push({ rfcId, message: error.message, fixHint: error.fixHint });
    }
  }
  return { required: detected.ids, unverifiable: detected.unverifiable, failures };
}
