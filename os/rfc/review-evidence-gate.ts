/*
<MODULE_CONTRACT>
<purpose>RFC-0029/RFC-0031 integration-bound review evidence detection. Identifies
RFC implementation work in a branch delta, seals terminal RFC artifacts and
terminal reimplementation claims, and evaluates committed independent review
verdicts before flow.integrate may land the branch.</purpose>
<non-goals><item>No review authorship judgment beyond the committed frontmatter contract.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
<item>RFC-0083: expose the review gate runtime artifact identity</item>
<item>RFC-0031: direct runtime classifier wiring</item>
<item>RFC-0031: preserve composite implementation evidence across later lifecycle bookkeeping</item>
<item>RFC-0031: bind terminal claim violations to their evidence commit</item>
<item>RFC-0031: remove the bulk-message compatibility seam from claim evidence</item>
<item>RFC-0029: integration review evidence gate</item>
  <history> RFC-0029, RFC-0031 </history>
</CHANGE_SUMMARY>
*/

import { fileURLToPath } from "node:url";

import { createOriginGit, type OriginGit } from "./verification-origin.ts";
import { evaluateIndependentReviewGate } from "./handlers/implement-stamp-deviations.ts";
import { implementationSignalSurface } from "./implementation-surface.ts";
import {
  classifyRfcArtifactDelta,
  scanRfcArtifactDeltas,
  type RfcArtifactDeltaVerdict,
} from "./rfc-artifact-delta.ts";

/** Runtime artifact whose bytes identify the in-process review-evidence gate for RFC-0083 verdict reuse. */
export const REVIEW_EVIDENCE_GATE_SCRIPT_PATH = fileURLToPath(import.meta.url);

const IMPLEMENT_SUBJECT = /^(?:implement|feat)(?:\([^)]*\))?!?:/i;
const RFC_ID = /RFC-\d{4}/gi;
const RFC_PATH = /^docs\/rfcs\/(?:archive\/(?:implemented|rejected|superseded)\/)?rfc-(\d{4})-[^/]+\.md$/;
const LIFECYCLE_CLASSES = new Set([
  "terminal-archive-relocation",
  "governance-backreference",
  "lifecycle-closure",
]);

export interface ReviewEvidenceFailure {
  rfcId: string | null;
  message: string;
  fixHint?: string;
}

export interface IntegrationReviewEvidenceResult {
  required: string[];
  unverifiable: boolean;
  failures: ReviewEvidenceFailure[];
  terminalViolations: RfcArtifactDeltaVerdict[];
}

function subjectClaimIds(subject: string): string[] {
  const match = /^(?:implement|feat)(?:\(([^)]*)\))?!?:\s*(.*)$/i.exec(subject.trim());
  if (match === null) return [];
  const ids = new Set<string>();
  const scope = match[1]?.trim() ?? "";
  const scoped = /^rfc-(\d{4})$/i.exec(scope);
  if (scoped) ids.add(`RFC-${scoped[1]}`);
  const rest = match[2] ?? "";
  const leading = /^((?:RFC-\d{4}(?:\s*,?\s+|$))+)/i.exec(rest);
  if (leading) for (const id of leading[1]!.matchAll(RFC_ID)) ids.add(id[0]!.toUpperCase());
  return [...ids].sort();
}

async function claimEvidence(git: OriginGit, base: string, head: string): Promise<{
  broadIds: string[];
  preciseIds: string[];
  preciseClaims: Array<{ rfcId: string; commit: string }>;
  unverifiable: boolean;
}> {
  const commitsRaw = await git.run(["rev-list", "--reverse", `${base}..${head}`]);
  if (commitsRaw !== null && commitsRaw.trim() !== "") {
    const broad = new Set<string>();
    const precise = new Set<string>();
    const preciseClaims = new Map<string, { rfcId: string; commit: string }>();
    let unverifiable = false;
    const addPrecise = (rfcId: string, commit: string): void => {
      precise.add(rfcId);
      preciseClaims.set(`${rfcId}\0${commit}`, { rfcId, commit });
    };
    for (const sha of commitsRaw.split("\n").map((line) => line.trim()).filter(Boolean)) {
      const record = await git.run(["log", "-1", "--format=%s%x1f%(trailers:key=X-RFC,valueonly,separator=%x00)%x1f%B", sha]);
      if (record === null) {
        unverifiable = true;
        continue;
      }
      const [subject = "", trailerValues = "", body = ""] = record.split("\x1f");
      const implementationShaped = IMPLEMENT_SUBJECT.test(subject.trim()) || trailerValues.length > 0 || /^X-RFC:\s*RFC-\d{4}/im.test(body);
      if (implementationShaped) for (const match of body.matchAll(RFC_ID)) broad.add(match[0]!.toUpperCase());
      for (const id of subjectClaimIds(subject)) addPrecise(id, sha);
      for (const value of trailerValues.split("\x00").filter(Boolean)) {
        for (const match of value.matchAll(RFC_ID)) addPrecise(match[0]!.toUpperCase(), sha);
      }
    }
    return { broadIds: [...broad].sort(), preciseIds: [...precise].sort(), preciseClaims: [...preciseClaims.values()], unverifiable };
  }

  if (commitsRaw === null) return { broadIds: [], preciseIds: [], preciseClaims: [], unverifiable: true };
  return { broadIds: [], preciseIds: [], preciseClaims: [], unverifiable: false };
}

/** RFCs whose implementation the delta appears to carry. */
export async function detectRfcImplementationIds(
  git: OriginGit,
  base: string,
  head: string,
): Promise<{ ids: string[]; unverifiable: boolean }> {
  const result = await analyzeRfcImplementationDelta(git, base, head);
  return { ids: result.required, unverifiable: result.unverifiable };
}

async function analyzeRfcImplementationDelta(
  git: OriginGit,
  base: string,
  head: string,
): Promise<IntegrationReviewEvidenceResult & { artifactImplementationIds: string[] }> {
  let unverifiable = false;
  const claims = await claimEvidence(git, base, head);
  unverifiable ||= claims.unverifiable;
  const scan = await scanRfcArtifactDeltas(git, base, head, classifyRfcArtifactDelta);
  unverifiable ||= scan.unverifiable;
  const terminalIds = new Set(scan.terminalIds);

  const terminalViolations: RfcArtifactDeltaVerdict[] = scan.verdicts.filter((verdict) => verdict.blocking);
  for (const claim of claims.preciseClaims) {
    if (!terminalIds.has(claim.rfcId)) continue;
    terminalViolations.push({
      rfcId: claim.rfcId,
      commit: claim.commit,
      paths: [],
      class: "terminal-semantic",
      terminalInBase: true,
      blocking: true,
      reason: "terminal-reimplementation-claim",
    });
  }

  const diff = await git.run(["diff", "--name-only", base, head]);
  if (diff === null) unverifiable = true;
  const paths = (diff ?? "").split("\n").map((p) => p.trim()).filter(Boolean);
  const scannedArtifactIds = new Set(scan.verdicts.map((verdict) => verdict.rfcId));
  const artifactIds = new Set<string>();
  for (const path of paths) {
    const match = RFC_PATH.exec(path);
    if (match && !scannedArtifactIds.has(`RFC-${match[1]}`)) artifactIds.add(`RFC-${match[1]}`);
  }
  for (const verdict of scan.verdicts) {
    if (!LIFECYCLE_CLASSES.has(verdict.class)) artifactIds.add(verdict.rfcId);
  }

  const ids = new Set<string>();
  for (const id of claims.broadIds) if (!terminalIds.has(id)) ids.add(id);
  for (const id of claims.preciseIds) if (!terminalIds.has(id)) ids.add(id);
  if (artifactIds.size > 0 && paths.some(implementationSignalSurface)) {
    for (const id of artifactIds) if (!terminalIds.has(id)) ids.add(id);
  }

  const failures: ReviewEvidenceFailure[] = [];
  if (unverifiable) {
    failures.push({
      rfcId: null,
      message: "the branch delta could not be read — independent-review requirements are unprovable",
      fixHint: "repair the git evidence surface and re-run flow.integrate",
    });
  }
  return {
    required: [...ids].sort(),
    unverifiable,
    failures,
    terminalViolations,
    artifactImplementationIds: [...artifactIds].sort(),
  };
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
  const analyzed = await analyzeRfcImplementationDelta(git, input.base, input.head);
  const failures = [...analyzed.failures];
  for (const rfcId of analyzed.required) {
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
  return {
    required: analyzed.required,
    unverifiable: analyzed.unverifiable,
    failures,
    terminalViolations: analyzed.terminalViolations,
  };
}
