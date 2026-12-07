/*
<MODULE_CONTRACT>
<purpose>RFC-0029/RFC-0031 integration-bound review evidence detection. Identifies
RFC implementation work in a branch delta, seals terminal RFC artifacts and
terminal reimplementation claims, and evaluates committed independent review
verdicts before flow.integrate may land the branch.</purpose>
<non-goals><item>No review authorship judgment beyond the committed frontmatter contract.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0031: terminal lifecycle classification, precise governance claims, and FLOW-INT-22 evidence</item>
  <item>RFC-0031: direct runtime classifier wiring</item>
  <item>RFC-0029: integration review evidence gate</item>
  <history>RFC-0029</history>
</CHANGE_SUMMARY>
*/

import { createOriginGit, type OriginGit } from "./verification-origin.ts";
import { evaluateIndependentReviewGate } from "./handlers/implement-stamp-deviations.ts";
import { implementationSignalSurface } from "./implementation-surface.ts";
import {
  classifyRfcArtifactDelta,
  scanRfcArtifactDeltas,
  type RfcArtifactDeltaVerdict,
} from "./rfc-artifact-delta.ts";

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

function uniqueIds(values: Iterable<string>): string[] {
  return [...new Set([...values].map((id) => id.toUpperCase()))].sort();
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

function trailingTrailerValues(message: string, key: string): string[] {
  const lines = message.replace(/\r\n/g, "\n").split("\n");
  let start = lines.length;
  while (start > 0 && lines[start - 1]!.trim() === "") start--;
  const end = start;
  while (start > 0 && /^[A-Za-z0-9-]+:\s*.*$/.test(lines[start - 1]!)) start--;
  if (start === end) return [];
  return lines.slice(start, end)
    .filter((line) => line.toLowerCase().startsWith(`${key.toLowerCase()}:`))
    .map((line) => line.slice(line.indexOf(":") + 1).trim());
}

function parseFallbackMessage(rawMessage: string): { broadIds: string[]; preciseIds: string[] } {
  const message = rawMessage.replace(/^\n+/, "");
  const subject = message.split("\n", 1)[0] ?? "";
  const shaped = IMPLEMENT_SUBJECT.test(subject.trim()) || trailingTrailerValues(message, "X-RFC").length > 0 || /^X-RFC:\s*RFC-\d{4}/im.test(message);
  const broadIds = new Set<string>();
  if (shaped) for (const match of message.matchAll(RFC_ID)) broadIds.add(match[0]!.toUpperCase());
  const preciseIds = new Set(subjectClaimIds(subject));
  for (const value of trailingTrailerValues(message, "X-RFC")) {
    for (const match of value.matchAll(RFC_ID)) preciseIds.add(match[0]!.toUpperCase());
  }
  return { broadIds: [...broadIds].sort(), preciseIds: [...preciseIds].sort() };
}

async function claimEvidence(git: OriginGit, base: string, head: string): Promise<{ broadIds: string[]; preciseIds: string[]; unverifiable: boolean }> {
  const commitsRaw = await git.run(["rev-list", "--reverse", `${base}..${head}`]);
  if (commitsRaw !== null && commitsRaw.trim() !== "") {
    const broad = new Set<string>();
    const precise = new Set<string>();
    let unverifiable = false;
    for (const sha of commitsRaw.split("\n").map((line) => line.trim()).filter(Boolean)) {
      const record = await git.run(["log", "-1", "--format=%s%x1f%(trailers:key=X-RFC,valueonly,separator=%x00)%x1f%B", sha]);
      if (record === null) {
        unverifiable = true;
        continue;
      }
      const [subject = "", trailerValues = "", body = ""] = record.split("\x1f");
      const implementationShaped = IMPLEMENT_SUBJECT.test(subject.trim()) || trailerValues.length > 0 || /^X-RFC:\s*RFC-\d{4}/im.test(body);
      if (implementationShaped) for (const match of body.matchAll(RFC_ID)) broad.add(match[0]!.toUpperCase());
      for (const id of subjectClaimIds(subject)) precise.add(id);
      for (const value of trailerValues.split("\x00").filter(Boolean)) {
        for (const match of value.matchAll(RFC_ID)) precise.add(match[0]!.toUpperCase());
      }
    }
    return { broadIds: [...broad].sort(), preciseIds: [...precise].sort(), unverifiable };
  }

  // Reduced fake-git harnesses predate per-commit log support. Preserve the
  // old bulk-message seam for unit tests while production uses git's trailer parser above.
  const log = await git.run(["log", "--format=%B%x1e", `${base}..${head}`]);
  if (log === null) return { broadIds: [], preciseIds: [], unverifiable: true };
  const broad = new Set<string>();
  const precise = new Set<string>();
  for (const raw of log.split("\x1e")) {
    const parsed = parseFallbackMessage(raw);
    for (const id of parsed.broadIds) broad.add(id);
    for (const id of parsed.preciseIds) precise.add(id);
  }
  return { broadIds: [...broad].sort(), preciseIds: [...precise].sort(), unverifiable: false };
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
  for (const id of claims.preciseIds) {
    if (!terminalIds.has(id)) continue;
    terminalViolations.push({
      rfcId: id,
      commit: "claim",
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
  const artifactIds = new Set<string>();
  for (const path of paths) {
    const match = RFC_PATH.exec(path);
    if (match) artifactIds.add(`RFC-${match[1]}`);
  }
  for (const verdict of scan.verdicts) {
    if (!LIFECYCLE_CLASSES.has(verdict.class)) artifactIds.add(verdict.rfcId);
    else artifactIds.delete(verdict.rfcId);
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
