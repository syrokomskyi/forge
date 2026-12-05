/*
<MODULE_CONTRACT>
<purpose>RFC-0029 integration-bound review evidence detection. Identifies RFC
implementation work in a branch delta and evaluates the committed independent
review verdict before flow.integrate may land it on develop.</purpose>
<non-goals><item>No review authorship judgment beyond the committed frontmatter contract.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0029: witnessed generated-manifest freshness provenance</item>
  <item>RFC-0029: detect implemented-archive RFC artifacts</item>
  <item>RFC-0029: integration review evidence gate</item>
  <item>RFC-0029: detect feat-shaped implementation commits</item>
</CHANGE_SUMMARY>
*/

import { createOriginGit, type OriginGit } from "./verification-origin.ts";
import { evaluateIndependentReviewGate } from "./handlers/implement-stamp-deviations.ts";
import { implementationSignalSurface } from "./implementation-surface.ts";

const IMPLEMENT_SUBJECT = /^(?:implement|feat)(?:\([^)]*\))?!?:/i;
const RFC_ID = /RFC-\d{4}/gi;
const RFC_PATH = /^docs\/rfcs\/(?:archive\/(?:implemented|rejected|superseded)\/)?rfc-(\d{4})-[^/]+\.md$/;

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
  const log = await git.run(["log", "--format=%B%x1e", `${base}..${head}`]);
  if (log === null) unverifiable = true;
  for (const rawMessage of (log ?? "").split("\x1e")) {
    const message = rawMessage.replace(/^\n+/, "");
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
  if (rfcIds.size > 0 && paths.some(implementationSignalSurface)) {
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
  /** Generated artifact paths re-rendered by this integration's owner commands. */
  provenGeneratedPaths?: ReadonlySet<string>;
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
    const result = await evaluateIndependentReviewGate({
      rfcId,
      git,
      reviewsDir: input.reviewsDir,
      integrationBase: input.base,
      ...(input.provenGeneratedPaths !== undefined ? { provenGeneratedPaths: input.provenGeneratedPaths } : {}),
    });
    for (const error of result.errors) {
      failures.push({ rfcId, message: error.message, fixHint: error.fixHint });
    }
  }
  return { required: detected.ids, unverifiable: detected.unverifiable, failures };
}
