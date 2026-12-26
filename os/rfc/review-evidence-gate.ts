/*
<MODULE_CONTRACT>
<purpose>RFC-0029/RFC-0031 integration-bound review evidence detection. Identifies
RFC implementation work in a branch delta, seals terminal RFC artifacts and
terminal reimplementation claims, and evaluates committed independent review
verdicts before flow.integrate may land the branch.</purpose>
<non-goals><item>No review authorship judgment beyond the committed frontmatter contract.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0099: branch-only (three-dot) path delta before the rebase; merge commits reported and never given revert advice</item>
  <item>RFC-0096: claimEvidence reads the range in one batched consult when framing validates, falling back scan-wide to the verbatim per-commit path</item>
  <item>RFC-0088 review r2 F-8/F-9: verified-revert net delta judged from the fork point; RFC document lookup shared (locateRfcDocument)</item>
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
import { verifierGit } from "../../src/utils/verifier-git.ts";
import {
  classifyRfcArtifactDelta,
  scanRfcArtifactDeltas,
  type RfcArtifactDeltaVerdict,
} from "./rfc-artifact-delta.ts";
import { readClaimRecords } from "./review-evidence-batched.ts";
import { analyzeReverts, forkPoint, locateRfcDocument, type RevertPair } from "./terminal-delta.ts";

/** Runtime artifact whose bytes identify the in-process review-evidence gate for RFC-0083 verdict reuse. */
export const REVIEW_EVIDENCE_GATE_SCRIPT_PATH = fileURLToPath(import.meta.url);

const IMPLEMENT_SUBJECT = /^(?:implement|feat)(?:\([^)]*\))?!?:/i;
const RFC_ID = /RFC-\d{4}/gi;
const RFC_PATH = /^docs\/rfcs\/(?:archive\/(?:implemented|rejected|superseded)\/)?rfc-(\d{4})-[^/]+\.md$/;
const ADR_ID = /ADR-\d{4}/gi;
const ADR_PATH = /^docs\/adrs\/adr-(\d{4})-[^/]+\.md$/;
const LIFECYCLE_CLASSES = new Set([
  "terminal-archive-relocation",
  "governance-backreference",
  "lifecycle-closure",
]);

export interface ReviewEvidenceFailure {
  rfcId: string | null;
  adrId?: string;
  message: string;
  fixHint?: string;
}

export interface IntegrationReviewEvidenceResult {
  /** RFC implementation signals requiring independent review. */
  required: string[];
  /** Implementation-bearing ADR signals requiring independent review. */
  requiredAdrs: string[];
  unverifiable: boolean;
  failures: ReviewEvidenceFailure[];
  terminalViolations: RfcArtifactDeltaVerdict[];
  /** RFC-0088: terminal violations cleared by a verified revert — non-blocking, always reported. */
  terminalReverted?: RfcArtifactDeltaVerdict[];
  /** RFC-0088: commits that claim to revert a violating commit but are not its exact inverse. */
  inexactReverts?: RevertPair[];
  /** RFC-0099: merge commits in the judged range (present when terminal candidates exist). */
  mergeCommits?: string[];
}

function inertAdrProcessPath(path: string): boolean {
  if (/^docs\/.*\.md$/.test(path)) return true;
  if (/^docs\/(audits|plans|reviews|frictions|sessions|remediation)\//.test(path)) return true;
  if (path === "docs/rfcs/index.yaml") return true;
  if (/^docs\/rfcs\/verification\/rfc-\d{4}\.generated\.yaml$/.test(path)) return true;
  return false;
}

/** Shared fail-closed ADR implementation-bearing path classifier (RFC-0087). */
export function classifyAdrImplementationPaths(files: readonly string[]): boolean {
  return files.length === 0 || files.some((path) => !inertAdrProcessPath(path));
}

/** Classify one commit with the same rule used by ADR stamping and integration. */
export async function classifyAdrImplementationCommit(
  workspaceRoot: string,
  commitSha: string,
): Promise<{ implementationBearing: boolean; files: string[]; unverifiable: boolean }> {
  const r = await verifierGit(workspaceRoot, ["show", "-m", "--name-only", "--format=", commitSha]);
  if (r.exitCode !== 0) return { implementationBearing: true, files: [], unverifiable: true };
  const files = [...new Set(r.stdout.split("\n").map((line) => line.trim()).filter(Boolean))];
  return {
    implementationBearing: classifyAdrImplementationPaths(files),
    files,
    unverifiable: false,
  };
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
  broadAdrIds: string[];
  preciseIds: string[];
  preciseClaims: Array<{ rfcId: string; commit: string }>;
  unverifiable: boolean;
}> {
  const commitsRaw = await git.run(["rev-list", "--reverse", `${base}..${head}`]);
  if (commitsRaw !== null && commitsRaw.trim() !== "") {
    const broad = new Set<string>();
    const broadAdr = new Set<string>();
    const precise = new Set<string>();
    const preciseClaims = new Map<string, { rfcId: string; commit: string }>();
    let unverifiable = false;
    const addPrecise = (rfcId: string, commit: string): void => {
      precise.add(rfcId);
      preciseClaims.set(`${rfcId}\0${commit}`, { rfcId, commit });
    };
    const shas = commitsRaw.split("\n").map((line) => line.trim()).filter(Boolean);
    // RFC-0096: one batched consult for the whole range when framing validates;
    // any failure or mismatch falls back scan-wide to the exact per-commit path.
    const batched = await readClaimRecords(git, base, head, shas);
    const records: Array<{ sha: string; record: string | null }> = batched ?? [];
    if (batched === null) {
      // Scan-wide fallback: the exact pre-change per-commit sequential reads.
      for (const sha of shas) {
        records.push({
          sha,
          record: await git.run(["log", "-1", "--format=%s%x1f%(trailers:key=X-RFC,valueonly,separator=%x00)%x1f%(trailers:key=Implements,valueonly,separator=%x00)%x1f%(trailers:key=X-ADR,valueonly,separator=%x00)%x1f%B", sha]),
        });
      }
    }
    for (const { sha, record } of records) {
      if (record === null) {
        unverifiable = true;
        continue;
      }
      const [subject = "", trailerValues = "", implementsValues = "", adrTrailerValues = "", body = ""] = record.split("\x1f");
      const implementationShaped = IMPLEMENT_SUBJECT.test(subject.trim()) || trailerValues.length > 0 || implementsValues.length > 0 || adrTrailerValues.length > 0 || /^X-RFC:\s*RFC-\d{4}/im.test(body) || /^X-ADR:\s*ADR-\d{4}/im.test(body);
      if (implementationShaped) {
        for (const match of body.matchAll(RFC_ID)) broad.add(match[0]!.toUpperCase());
        for (const match of body.matchAll(ADR_ID)) broadAdr.add(match[0]!.toUpperCase());
      }
      for (const id of subjectClaimIds(subject)) addPrecise(id, sha);
      for (const value of trailerValues.split("\x00").filter(Boolean)) {
        for (const match of value.matchAll(RFC_ID)) addPrecise(match[0]!.toUpperCase(), sha);
      }
      for (const value of implementsValues.split("\x00").filter(Boolean)) {
        for (const match of value.matchAll(RFC_ID)) addPrecise(match[0]!.toUpperCase(), sha);
        for (const match of value.matchAll(ADR_ID)) broadAdr.add(match[0]!.toUpperCase());
      }
      for (const value of adrTrailerValues.split("\x00").filter(Boolean)) {
        for (const match of value.matchAll(ADR_ID)) broadAdr.add(match[0]!.toUpperCase());
      }
    }
    return { broadIds: [...broad].sort(), broadAdrIds: [...broadAdr].sort(), preciseIds: [...precise].sort(), preciseClaims: [...preciseClaims.values()], unverifiable };
  }

  if (commitsRaw === null) return { broadIds: [], broadAdrIds: [], preciseIds: [], preciseClaims: [], unverifiable: true };
  return { broadIds: [], broadAdrIds: [], preciseIds: [], preciseClaims: [], unverifiable: false };
}

export interface TerminalRfcDeltaResult {
  scan: Awaited<ReturnType<typeof scanRfcArtifactDeltas>>;
  /** Blocking terminal verdicts: semantic mutations, unprovable deltas and terminal claims. */
  blocking: RfcArtifactDeltaVerdict[];
  /** Verdicts cleared by a verified revert (class terminal-reverted). */
  reverted: RfcArtifactDeltaVerdict[];
  inexactReverts: RevertPair[];
  /** RFC-0099: merge commits of base..head (full shas) — the fixHint never advises reverting one. */
  mergeCommits: string[];
  unverifiable: boolean;
}

/** RFC-0099: merge commits of base..head, from the authoritative parent lists; null when unreadable. */
export async function rangeMergeCommits(git: OriginGit, base: string, head: string): Promise<string[] | null> {
  const raw = await git.run(["rev-list", "--parents", `${base}..${head}`]);
  if (raw === null) return null;
  return raw
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length > 2)
    .map((parts) => parts[0]!);
}

/**
 * RFC-0088: the terminal-RFC verdict of base..head — the RFC-0031 per-commit
 * artifact scan plus terminal implementation claims, with violations cleared
 * only by a verified exact-inverse revert whose touched terminal RFCs net to
 * lifecycle bookkeeping. Shared by FLOW-INT-22, the dry-run and rfc.validate
 * V-60, so the three surfaces cannot diverge.
 */
export async function evaluateTerminalRfcDelta(
  git: OriginGit,
  base: string,
  head: string,
  precomputedClaims?: { preciseClaims: Array<{ rfcId: string; commit: string }>; unverifiable: boolean },
): Promise<TerminalRfcDeltaResult> {
  const claims = precomputedClaims ?? (await claimEvidence(git, base, head));
  let unverifiable = claims.unverifiable;
  const scan = await scanRfcArtifactDeltas(git, base, head, classifyRfcArtifactDelta);
  unverifiable ||= scan.unverifiable;
  const terminalIds = new Set(scan.terminalIds);
  const candidates: RfcArtifactDeltaVerdict[] = scan.verdicts.filter((verdict) => verdict.blocking);
  for (const claim of claims.preciseClaims) {
    if (!terminalIds.has(claim.rfcId)) continue;
    candidates.push({
      rfcId: claim.rfcId,
      commit: claim.commit,
      paths: [],
      class: "terminal-semantic",
      terminalInBase: true,
      blocking: true,
      reason: "terminal-reimplementation-claim",
    });
  }
  if (candidates.length === 0) {
    return { scan, blocking: [], reverted: [], inexactReverts: [], mergeCommits: [], unverifiable };
  }
  // RFC-0099: an unreadable parent list names no merge — the RFC-0088 hint
  // stands; the verdict itself never depends on this read.
  const mergeCommits = (await rangeMergeCommits(git, base, head)) ?? [];
  // An unreadable revert surface clears nothing (fail closed) — it does not
  // make the whole delta unverifiable.
  const reverts = await analyzeReverts((args) => git.run(args), `${base}..${head}`);
  const pairOf = new Map<string, RevertPair>();
  for (const pair of reverts.pairs) {
    pairOf.set(pair.reverted, pair);
    pairOf.set(pair.revert, pair);
  }
  // Net-delta condition: every terminal RFC a cleared commit touched must net
  // to lifecycle bookkeeping (or byte identity) across base..head.
  const netCleanCache = new Map<string, boolean>();
  const netClean = async (rfcId: string): Promise<boolean> => {
    const cached = netCleanCache.get(rfcId);
    if (cached !== undefined) return cached;
    const locate = async (ref: string): Promise<string | null> => {
      const listing = await git.run(["ls-tree", "-r", "--name-only", ref, "--", "docs/rfcs"]);
      if (listing === null) return null;
      return locateRfcDocument(listing.split("\n").map((l) => l.trim()), rfcId);
    };
    // The net delta is the branch's own: judged from the fork point, so a
    // develop-side edit of the terminal RFC after the fork does not keep a
    // verified revert blocking on an un-rebased branch (review r2 F-8).
    // An unresolvable fork point clears nothing (fail closed).
    const fork = await forkPoint((args) => git.run(args), base, head);
    if (fork === null) {
      netCleanCache.set(rfcId, false);
      return false;
    }
    const beforePath = await locate(fork);
    const afterPath = await locate(head);
    const beforeContent = beforePath === null ? null : await git.run(["show", `${fork}:${beforePath}`]);
    const afterContent = afterPath === null ? null : await git.run(["show", `${head}:${afterPath}`]);
    const verdict = classifyRfcArtifactDelta({
      rfcId,
      commit: "net",
      terminalInBase: true,
      beforePath,
      afterPath,
      beforeContent,
      afterContent,
      paths: [beforePath, afterPath].filter((p): p is string => p !== null),
    });
    const clean = beforeContent !== null && afterContent !== null && !verdict.blocking;
    netCleanCache.set(rfcId, clean);
    return clean;
  };
  const touchedByCommit = new Map<string, Set<string>>();
  for (const verdict of scan.verdicts) {
    if (!verdict.terminalInBase) continue;
    const set = touchedByCommit.get(verdict.commit) ?? new Set<string>();
    set.add(verdict.rfcId);
    touchedByCommit.set(verdict.commit, set);
  }
  const blocking: RfcArtifactDeltaVerdict[] = [];
  const reverted: RfcArtifactDeltaVerdict[] = [];
  for (const verdict of candidates) {
    const pair = pairOf.get(verdict.commit);
    let cleared = false;
    if (pair !== undefined) {
      cleared = true;
      for (const commit of [pair.reverted, pair.revert]) {
        for (const rfcId of touchedByCommit.get(commit) ?? []) {
          if (!(await netClean(rfcId))) cleared = false;
        }
      }
    }
    if (cleared) {
      reverted.push({
        ...verdict,
        class: "terminal-reverted",
        blocking: false,
        reason: `${verdict.reason ?? verdict.class} — cleared: ${pair!.revert.slice(0, 12)} is a verified revert of ${pair!.reverted.slice(0, 12)}`,
        revertPair: pair!,
      });
    } else {
      const inexact = reverts.inexact.find((entry) => entry.reverted === verdict.commit);
      blocking.push(inexact === undefined
        ? verdict
        : { ...verdict, reason: `${verdict.reason ?? verdict.class}; revert ${inexact.revert.slice(0, 12)} is not the exact inverse of ${inexact.reverted.slice(0, 12)}` });
    }
  }
  return { scan, blocking, reverted, inexactReverts: reverts.inexact, mergeCommits, unverifiable };
}

/** RFC-0099: the escape for a merge in a session branch — shared by FLOW-INT-21 merge topology and FLOW-INT-22. */
export function dropMergeFixHint(merges: readonly string[]): string {
  const named = merges.map((sha) => sha.slice(0, 12));
  const which = named.length === 0 ? "the merge commit(s)" : named.length === 1 ? `merge ${named[0]}` : `merges ${named.join(", ")}`;
  const first = named[0] ?? "<merge>";
  return `drop ${which}: rebuild the branch from the commit before it (\`${first}^1\`) and re-apply only the branch's own later commits — a branch reset that needs operator approval. Do not revert the merge and do not merge develop again: flow.integrate rebases the branch onto develop by itself`;
}

/**
 * RFC-0088: the FLOW-INT-22 / V-60 remedy, chosen by the violation shape and
 * naming the offending commit(s).
 */
export function terminalViolationFixHint(
  violations: readonly RfcArtifactDeltaVerdict[],
  inexactReverts: readonly RevertPair[] = [],
  mergeCommits: readonly string[] = [],
): string {
  // RFC-0099: a merge commit's first-parent diff carries develop's own
  // changes — reverting it would undo them on the next rebase. Never advise it.
  const merges = new Set(mergeCommits);
  const mergeViolations = [...new Set(violations.filter((v) => merges.has(v.commit)).map((v) => v.commit))];
  if (mergeViolations.length > 0) {
    const ids = [...new Set(violations.filter((v) => merges.has(v.commit)).map((v) => v.rfcId))].join(", ");
    return `${mergeViolations.map((sha) => sha.slice(0, 12)).join(", ")} ${mergeViolations.length === 1 ? "is a merge commit" : "are merge commits"} whose first-parent diff carries the merged-in changes to ${ids} (develop's own, when develop was merged), not a branch-authored mutation; ${dropMergeFixHint(mergeViolations)}`;
  }
  const commits = [...new Set(violations.map((v) => v.commit.slice(0, 12)))];
  const inexact = inexactReverts.filter((entry) => violations.some((v) => v.commit === entry.reverted));
  if (inexact.length > 0) {
    const first = inexact[0]!;
    return `the revert of ${first.reverted.slice(0, 12)} at ${first.revert.slice(0, 12)} is not the exact inverse of ${first.reverted.slice(0, 12)}; revert ${first.reverted.slice(0, 12)} with \`git revert\` and nothing else`;
  }
  const ids = [...new Set(violations.map((v) => v.rfcId))].join(", ");
  return `\`git revert ${commits.join(" ")}\` on the session branch clears the ${ids} violation once the net delta of each terminal RFC is lifecycle bookkeeping only; record the decision in an amending RFC (use \`replaces:\` to retire an old criterion) and name only the new RFC id in implementation claims`;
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
  const terminal = await evaluateTerminalRfcDelta(git, base, head, claims);
  const scan = terminal.scan;
  unverifiable ||= terminal.unverifiable;
  const terminalIds = new Set(scan.terminalIds);
  const terminalViolations = terminal.blocking;

  // RFC-0099: branch-only delta — merge-base(base, head)..head. Before the
  // rebase a two-dot diff counts every file develop changed since the fork as
  // branch-touched (F-0166); after it the merge-base is the base, so the
  // post-rebase verdict is unchanged.
  const diff = await git.run(["diff", "--name-only", `${base}...${head}`]);
  if (diff === null) unverifiable = true;
  const paths = (diff ?? "").split("\n").map((p) => p.trim()).filter(Boolean);
  const scannedArtifactIds = new Set(scan.verdicts.map((verdict) => verdict.rfcId));
  const artifactIds = new Set<string>();
  const adrArtifactIds = new Set<string>();
  for (const path of paths) {
    const match = RFC_PATH.exec(path);
    if (match && !scannedArtifactIds.has(`RFC-${match[1]}`)) artifactIds.add(`RFC-${match[1]}`);
    const adrMatch = ADR_PATH.exec(path);
    if (adrMatch) adrArtifactIds.add(`ADR-${adrMatch[1]}`);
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
  const adrImplementationBearing = classifyAdrImplementationPaths(paths);
  const adrIds = new Set<string>();
  if (adrImplementationBearing) {
    for (const id of claims.broadAdrIds) adrIds.add(id);
    for (const id of adrArtifactIds) adrIds.add(id);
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
    requiredAdrs: [...adrIds].sort(),
    unverifiable,
    failures,
    terminalViolations,
    terminalReverted: terminal.reverted,
    inexactReverts: terminal.inexactReverts,
    mergeCommits: terminal.mergeCommits,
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
  for (const adrId of analyzed.requiredAdrs) {
    const result = await evaluateIndependentReviewGate({
      adrId,
      git,
      reviewsDir: input.reviewsDir,
      integrationBase: input.base,
      ...(input.provenGeneratedPaths !== undefined ? { provenGeneratedPaths: input.provenGeneratedPaths } : {}),
    });
    for (const error of result.errors) {
      failures.push({ rfcId: null, adrId, message: error.message, fixHint: error.fixHint });
    }
  }
  return {
    required: analyzed.required,
    requiredAdrs: analyzed.requiredAdrs,
    unverifiable: analyzed.unverifiable,
    failures,
    terminalViolations: analyzed.terminalViolations,
    ...(analyzed.terminalReverted !== undefined && analyzed.terminalReverted.length > 0 ? { terminalReverted: analyzed.terminalReverted } : {}),
    ...(analyzed.inexactReverts !== undefined && analyzed.inexactReverts.length > 0 ? { inexactReverts: analyzed.inexactReverts } : {}),
    ...(analyzed.mergeCommits !== undefined && analyzed.mergeCommits.length > 0 ? { mergeCommits: analyzed.mergeCommits } : {}),
  };
}
