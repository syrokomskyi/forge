/*
<MODULE_CONTRACT>
<purpose>
RFC-1454: RFC-IMP-15 deviation gate — a review report's `amend` design
deviation must be recorded in the stamped RFC's `## Deviations` section.
Committed review reports (`<reviewsDir>/code/**` via `git ls-tree HEAD`)
are scanned for frontmatter `designDeviations[]`; a deviation applies to
the RFC when its `rfc` field matches, or when `rfc` is absent and the
report's `rfcId` matches. Malformed records (missing id/resolution,
unknown resolution) block — a corrupt record grants nothing. V-49
reuses the same committed-report index to resolve `(review <id>)`
provenance in `## Deviations` entries.
</purpose>
<non-goals>
  <item>Does not classify deviations — fo-review authors them; the gate enforces bookkeeping only.</item>
  <item>Does not read uncommitted reports — only files committed at HEAD count.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0089: evaluateIndependentReviewGate names the closing review on success</item>
<item>W01: admit schema-valid program-packet completion reports bound to the RFC under review and completion-only manifest state advances as process evidence on the implementation surface</item>
<item>RFC-0048: dispatch receipt truth for OpenCode and no-primitive fallback evidence</item>
<item>RFC-0046: forge/review-findings@1 — declared-schema object-entry validation and verdict consistency in persistedReviewContractFailures; count-based verdict rules superseded by status-aware rules for schema reports only, pre-contract reports unchanged</item>
<item>RFC-0029: bind review freshness to candidate state while exempting stamp certification metadata</item>
<item>RFC-1454: deviation gate — committed-review index, RFC-IMP-15, deviations-section parser for V-49.</item>
<item>RFC-1454: review deviations recorded in the RFC — IMP-15 gate, V-49 provenance, skill contract</item>
<item>RFC-1483: self-sufficient implement stamp — default repair pass, ordered remediation checklist, --no-repair</item>
<item>RFC-1513: steps 2-4 — batched committed-review reads + run-scoped index

OriginGit gains optional showMany backed by one git cat-file --batch
process (per-spec null on missing objects, wholesale null on spawn or
framing failure). collectCommittedReviews prefers it and keeps the
sequential show loop for stubs. rfc.validate memoizes the index once
per run and V-49 consumes it — identical diagnostics, one batched read.</item>
  <history> RFC-0029 </history>
  <item>RFC-0107: content-keyed freshness oracle branch — hash-carrying reports close by content, never topology; hash-diff divergent-path refusal; candidateSurfaceHash extraction; certificationProjection extraction import</item>
  <item>RFC-0108: binding-missing fixHints name rfc.review.lint --target as the pre-integration verification step</item>
</CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import { parse as yamlParse } from "yaml";
import type { OriginGit } from "../verification-origin.ts";
import { generatedEvidenceSurface, implementationSurface, reviewEvidenceRootValid, reviewEvidenceSurface, reviewDispatchReceiptSurface, validReviewDispatchReceipt, provenReviewDispatchReceiptBlob } from "../implementation-surface.ts";
import { certificationProjection } from "../certification-projection.ts";
import { implementationSurfaceHash, implementationSurfaceHashDiff } from "../implementation-surface-hash.ts";
import { parseRfcFile } from "../frontmatter-io.ts";
import { rfcIndexEntryFromFrontmatter } from "./index-graph.ts";
import { programManifestSchema, programPacketCompletionSchema } from "../../program/schemas.ts";
import { REVIEW_FINDINGS_V2_SCHEMA, analyzeReviewFindingsV2, reviewFindingsV2VerdictFailures } from "../review-findings-schema.ts";
import { missingDeferredCaptures } from "../../remediation/capture-gate.ts";

export interface ReviewDeviation {
  id?: string;
  rfc?: string;
  summary?: string;
  resolution?: string;
}

export interface CommittedReview {
  path: string;
  reviewId: string;
  /** True when the committed report cannot prove the required frontmatter contract. */
  malformed?: boolean;
  /** True when the evidence filename itself violates the canonical review report grammar. */
  noncanonical?: boolean;
  /** True for a valid-YAML pre-contract review artifact; it is historical non-closing evidence, not a modern malformed report. */
  legacy?: boolean;
  rfcId?: string;
  rfcIds?: string[];
  adrId?: string;
  adrIds?: string[];
  isolation?: string;
  isolationFallback?: string;
  blockLevel?: string;
  contractSemantics?: string;
  contractImpactSurfaces?: string[];
  candidateSha?: string;
  /** RFC-0107: the implementation-surface content hash of the reviewed tree —
   * when present, the content hash is the freshness oracle and candidateSha is
   * provenance only. */
  candidateSurfaceHash?: string;
  reviewerSkill?: string;
  reviewerModel?: string;
  reviewerBackend?: string;
  /** RFC-0081: reviewer.selection record — carries source: operator-override
   * when the operator explicitly directed the primitive for that review. */
  reviewerSelection?: Record<string, unknown>;
  dispatchReceipt?: string;
  dispatchReceiptSha256?: string;
  date?: string;
  observations?: unknown[];
  findingsSchema?: string;
  reportSha256?: string;
  verdict?: string;
  escalation?: string;
  diffRange?: string;
  filesReviewed?: string[];
  commitOrder?: number;
  deviations: ReviewDeviation[];
}

const DEVIATION_ENTRY_PATTERN = /^-\s+([A-Za-z0-9._-]+)\s+\(review\s+([A-Za-z0-9._-]+)\)\s*:/;
const DEVIATIONS_HEADING = /^## Deviations\s*$/m;
const RESOLUTIONS = new Set(["fix", "amend"]);

export function frontmatterOf(content: string): Record<string, unknown> | null {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;
  try {
    const parsed = yamlParse(match[1]!) as unknown;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function deviationList(fm: Record<string, unknown>): ReviewDeviation[] {
  const raw = fm["designDeviations"];
  return Array.isArray(raw) ? (raw as ReviewDeviation[]) : [];
}

/**
 * Committed review reports under `<reviewsDir>/code` at HEAD —
 * index-only (reviewId, rfcId, designDeviations) per report.
 */
export async function collectCommittedReviews(
  git: OriginGit,
  reviewsDir: string | null,
): Promise<CommittedReview[]> {
  if (!reviewsDir) return [];
  const normalizedReviewsDir = reviewsDir.replace(/\/+$/, "");
  const listed = await git.run(["ls-tree", "-r", "--name-only", "HEAD", "--", `${normalizedReviewsDir}/code`]);
  const paths = (listed ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((p) => p.startsWith(`${normalizedReviewsDir}/code/`));
  // RFC-1513: one batched `cat-file --batch` read when the port supports it —
  // a wholesale failure (or a stub without showMany) keeps the sequential
  // `git show` loop so the review list stays identical either way.
  const specs = paths.map((p) => `HEAD:${p}`);
  let contents: (string | null)[];
  const batched = git.showMany ? await git.showMany(specs) : null;
  if (batched) {
    contents = batched;
  } else {
    contents = [];
    for (const spec of specs) contents.push(await git.run(["show", spec]));
  }
  const reviews: CommittedReview[] = [];
  for (let i = 0; i < paths.length; i++) {
    reviews.push(parseCommittedReview(paths[i]!, contents[i] ?? null, normalizedReviewsDir));
  }
  return reviews;
}

// RFC-0092: extracted to module level so the review lint shares exactly one
// implementation with the gate (behavior-preserving move, no body edits).
const malformedTypedField = (fm: Record<string, unknown> | null): boolean => {
  if (fm === null) return false;
  const stringArrayFieldMalformed = (key: string, requireNonEmpty = false): boolean => {
    if (!(key in fm)) return false;
    const value = fm[key];
    return !Array.isArray(value) ||
      (requireNonEmpty && value.length === 0) ||
      value.some((entry) => typeof entry !== "string" || entry.trim() === "");
  };
  const reviewerRecord = fm["reviewer"] !== null && typeof fm["reviewer"] === "object" && !Array.isArray(fm["reviewer"])
    ? fm["reviewer"] as Record<string, unknown>
    : null;
  return (
    (reviewerRecord !== null && "backend" in reviewerRecord && typeof reviewerRecord["backend"] !== "string") ||
    ("rfcId" in fm && (typeof fm["rfcId"] !== "string" || !/^RFC-\d{4}$/.test(fm["rfcId"]))) ||
    ("rfcIds" in fm && (!Array.isArray(fm["rfcIds"]) || (fm["rfcIds"] as unknown[]).length === 0 || (fm["rfcIds"] as unknown[]).some((entry) => typeof entry !== "string" || !/^RFC-\d{4}$/.test(entry)))) ||
    ("adrId" in fm && (typeof fm["adrId"] !== "string" || !/^ADR-\d{4}$/.test(fm["adrId"]))) ||
    ("adrIds" in fm && (!Array.isArray(fm["adrIds"]) || (fm["adrIds"] as unknown[]).length === 0 || (fm["adrIds"] as unknown[]).some((entry) => typeof entry !== "string" || !/^ADR-\d{4}$/.test(entry)))) ||
    stringArrayFieldMalformed("filesReviewed") ||
    stringArrayFieldMalformed("contractImpactSurfaces") ||
    ("observations" in fm && !Array.isArray(fm["observations"])) ||
    ("candidateSha" in fm && typeof fm["candidateSha"] !== "string") ||
    ("findingsSchema" in fm && typeof fm["findingsSchema"] !== "string") ||
    ("verdict" in fm && typeof fm["verdict"] !== "string") ||
    ("blockLevel" in fm && typeof fm["blockLevel"] !== "string") ||
    ("contractSemantics" in fm && typeof fm["contractSemantics"] !== "string") ||
    ("reviewer" in fm && (typeof fm["reviewer"] !== "object" || fm["reviewer"] === null || Array.isArray(fm["reviewer"]))) ||
    ("designDeviations" in fm && (
      !Array.isArray(fm["designDeviations"]) ||
      (fm["designDeviations"] as unknown[]).some((entry) =>
        entry === null ||
        typeof entry !== "object" ||
        Array.isArray(entry) ||
        typeof (entry as Record<string, unknown>)["id"] !== "string" ||
        ((entry as Record<string, unknown>)["id"] as string).trim() === "" ||
        typeof (entry as Record<string, unknown>)["resolution"] !== "string" ||
        !RESOLUTIONS.has((entry as Record<string, unknown>)["resolution"] as string) ||
        ("rfc" in (entry as Record<string, unknown>) && typeof (entry as Record<string, unknown>)["rfc"] !== "string") ||
        ("summary" in (entry as Record<string, unknown>) && typeof (entry as Record<string, unknown>)["summary"] !== "string")
      )
    ))
  );
};

const legacyReviewArtifact = (fm: Record<string, unknown> | null, path: string): boolean => {
  if (fm === null || !path.endsWith(".md")) return false;
  const modernMarker = ["reviewId", "reviewer", "blockLevel", "contractSemantics", "filesReviewed", "observations", "escalation"]
    .some((key) => key in fm);
  if (modernMarker) return false;
  const oldReviewKeys = ["verdict", "diffRange", "candidateSha", "isolation", "reviewerModel"]
    .filter((key) => typeof fm[key] === "string" && (fm[key] as string).trim() !== "");
  return typeof fm["verdict"] === "string" && typeof fm["diffRange"] === "string" && oldReviewKeys.length >= 3;
};

export const canonicalReviewFilename = (path: string, normalizedReviewsDir: string): boolean => {
  const prefix = `${normalizedReviewsDir}/code/`;
  if (!path.startsWith(prefix)) return false;
  const parts = path.slice(prefix.length).split("/");
  if (parts.length !== 2) return false;
  const [moduleFolder, basename] = parts;
  const match = /^review-(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(.+)\.md$/.exec(basename ?? "");
  if (match === null || match[6] !== moduleFolder) return false;
  const [year, month, day, hour, minute] = match.slice(1, 6).map(Number);
  if (hour > 23 || minute > 59) return false;
  const instant = new Date(Date.UTC(year, month - 1, day));
  return instant.getUTCFullYear() === year && instant.getUTCMonth() === month - 1 && instant.getUTCDate() === day;
};


// RFC-0092: the per-report assembly extracted from collectCommittedReviews —
// takes bytes plus a path so uncommitted report files parse through exactly
// the same grammar the gate applies to committed evidence.
export function parseCommittedReview(
  path: string,
  content: string | null,
  normalizedReviewsDir: string,
): CommittedReview {
  const fm = content === null ? null : frontmatterOf(content);
  const reviewId =
    fm && typeof fm["reviewId"] === "string" && fm["reviewId"].trim() !== ""
      ? fm["reviewId"]
      : `malformed:${path.split("/").pop() ?? path}`;
  const reviewer = fm?.["reviewer"];
  return {
    path,
    reviewId,
    malformed: fm === null || malformedTypedField(fm) || (!canonicalReviewFilename(path, normalizedReviewsDir) && !legacyReviewArtifact(fm, path)),
    noncanonical: !canonicalReviewFilename(path, normalizedReviewsDir),
    legacy: legacyReviewArtifact(fm, path),
    rfcId: fm && typeof fm["rfcId"] === "string" ? fm["rfcId"] : undefined,
    rfcIds: fm && Array.isArray(fm["rfcIds"])
      ? (fm["rfcIds"] as unknown[]).filter((x): x is string => typeof x === "string")
      : undefined,
    adrId: fm && typeof fm["adrId"] === "string" ? fm["adrId"] : undefined,
    adrIds: fm && Array.isArray(fm["adrIds"])
      ? (fm["adrIds"] as unknown[]).filter((x): x is string => typeof x === "string")
      : undefined,
    isolation:
      reviewer !== null && typeof reviewer === "object" && typeof (reviewer as Record<string, unknown>)["isolation"] === "string"
        ? ((reviewer as Record<string, unknown>)["isolation"] as string)
        : undefined,
    isolationFallback:
      reviewer !== null && typeof reviewer === "object" && typeof (reviewer as Record<string, unknown>)["isolationFallback"] === "string"
        ? ((reviewer as Record<string, unknown>)["isolationFallback"] as string)
        : undefined,
    blockLevel: fm && typeof fm["blockLevel"] === "string" ? fm["blockLevel"] : undefined,
    contractSemantics: fm && typeof fm["contractSemantics"] === "string" ? fm["contractSemantics"] : undefined,
    contractImpactSurfaces: fm && Array.isArray(fm["contractImpactSurfaces"])
      ? (fm["contractImpactSurfaces"] as unknown[]).filter((x): x is string => typeof x === "string")
      : undefined,
    candidateSha: fm && typeof fm["candidateSha"] === "string" ? fm["candidateSha"] : undefined,
    candidateSurfaceHash: fm && typeof fm["candidateSurfaceHash"] === "string" ? fm["candidateSurfaceHash"] : undefined,
    reviewerSkill:
      reviewer !== null && typeof reviewer === "object" && typeof (reviewer as Record<string, unknown>)["skill"] === "string"
        ? ((reviewer as Record<string, unknown>)["skill"] as string)
        : undefined,
    reviewerModel:
      reviewer !== null && typeof reviewer === "object" && typeof (reviewer as Record<string, unknown>)["model"] === "string"
        ? ((reviewer as Record<string, unknown>)["model"] as string)
        : undefined,
    reviewerBackend:
      reviewer !== null && typeof reviewer === "object" && typeof (reviewer as Record<string, unknown>)["backend"] === "string"
        ? ((reviewer as Record<string, unknown>)["backend"] as string)
        : undefined,
    reviewerSelection:
      reviewer !== null && typeof reviewer === "object" &&
      (reviewer as Record<string, unknown>)["selection"] !== null &&
      typeof (reviewer as Record<string, unknown>)["selection"] === "object" &&
      !Array.isArray((reviewer as Record<string, unknown>)["selection"])
        ? ((reviewer as Record<string, unknown>)["selection"] as Record<string, unknown>)
        : undefined,
    dispatchReceipt:
      reviewer !== null && typeof reviewer === "object" && typeof (reviewer as Record<string, unknown>)["dispatchReceipt"] === "string"
        ? ((reviewer as Record<string, unknown>)["dispatchReceipt"] as string)
        : undefined,
    dispatchReceiptSha256:
      reviewer !== null && typeof reviewer === "object" && typeof (reviewer as Record<string, unknown>)["dispatchReceiptSha256"] === "string"
        ? ((reviewer as Record<string, unknown>)["dispatchReceiptSha256"] as string)
        : undefined,
    date: fm && typeof fm["date"] === "string" ? fm["date"] : undefined,
    observations: fm && Array.isArray(fm["observations"]) ? (fm["observations"] as unknown[]) : undefined,
    reportSha256: content === null ? undefined : createHash("sha256").update(content).digest("hex"),
    findingsSchema: fm && typeof fm["findingsSchema"] === "string" ? fm["findingsSchema"] : undefined,
    verdict: fm && typeof fm["verdict"] === "string" ? fm["verdict"] : undefined,
    escalation: fm && typeof fm["escalation"] === "string" ? fm["escalation"] : undefined,
    diffRange: fm && typeof fm["diffRange"] === "string" ? fm["diffRange"] : undefined,
    filesReviewed: fm && Array.isArray(fm["filesReviewed"])
      ? (fm["filesReviewed"] as unknown[]).filter((x): x is string => typeof x === "string")
      : undefined,
    deviations: fm ? deviationList(fm) : [],
  };
}

export const reviewOrderKey = (path: string): string => {
  const name = path.split("/").pop() ?? path;
  const match = /^review-(\d{4}-\d{2}-\d{2})-(\d{2})-(\d{2})-.+\.md$/.exec(name);
  return match ? `${match[1]}T${match[2]}:${match[3] ?? "00"}` : "0000";
};

/**
 * `(id, reviewId)` pairs from the RFC's `## Deviations` section.
 * `strippedBody` must already be fence-stripped (the fenced grammar
 * example is documentation, not an entry). List lines in the section
 * that do not match the entry grammar surface via `malformed`.
 */
export function parseDeviationsSection(strippedBody: string): {
  entries: Array<{ id: string; reviewId: string }>;
  malformed: string[];
} {
  const match = strippedBody.match(DEVIATIONS_HEADING);
  if (!match || match.index === undefined) return { entries: [], malformed: [] };
  const rest = strippedBody.slice(match.index + match[0].length);
  const next = rest.search(/^## /m);
  const section = next === -1 ? rest : rest.slice(0, next);

  const entries: Array<{ id: string; reviewId: string }> = [];
  const malformed: string[] = [];
  for (const line of section.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("- ")) continue;
    const m = trimmed.match(DEVIATION_ENTRY_PATTERN);
    if (m) entries.push({ id: m[1]!, reviewId: m[2]! });
    else malformed.push(trimmed);
  }
  return { entries, malformed };
}

export interface DeviationGateInput {
  rfcId: string;
  /** RFC body with fenced code blocks already stripped by the caller. */
  strippedRfcBody: string;
  git: OriginGit;
  /** `bindings.paths.reviewsDir` — null means no committed reports can exist. */
  reviewsDir: string | null;
}

export interface DeviationGateResult {
  errors: Array<{ rule: "RFC-IMP-15"; message: string; fixHint?: string }>;
}

export async function evaluateDeviationGate(
  input: DeviationGateInput,
): Promise<DeviationGateResult> {
  const errors: DeviationGateResult["errors"] = [];
  if (!input.reviewsDir) return { errors };

  const reviews = await collectCommittedReviews(input.git, input.reviewsDir);
  const bound = reviews.filter(
    (r) =>
      r.rfcId === input.rfcId ||
      r.rfcIds?.includes(input.rfcId) ||
      r.deviations.some((d) => d.rfc === input.rfcId),
  );
  if (bound.length === 0) return { errors };

  const { entries } = parseDeviationsSection(input.strippedRfcBody);
  const recorded = new Set(entries.map((e) => `${e.id}::${e.reviewId}`));

  for (const review of bound) {
    if (review.malformed === true) {
      errors.push({
        rule: "RFC-IMP-15",
        message: `${input.rfcId}: review ${review.reviewId} (${review.path}) is malformed committed evidence — it cannot grant design-deviation closure`,
        fixHint: `repair the malformed frontmatter in ${review.path}; corrupt evidence grants nothing`,
      });
      continue;
    }
    for (const dev of review.deviations) {
      const applies =
        dev.rfc === input.rfcId ||
        (dev.rfc === undefined &&
          (review.rfcId === input.rfcId || review.rfcIds?.includes(input.rfcId) === true));
      if (!applies) continue;
      if (
        typeof dev.id !== "string" ||
        dev.id.trim() === "" ||
        typeof dev.resolution !== "string" ||
        !RESOLUTIONS.has(dev.resolution)
      ) {
        errors.push({
          rule: "RFC-IMP-15",
          message:
            `${input.rfcId}: review ${review.reviewId} (${review.path}) carries a malformed designDeviations ` +
            `entry (id + resolution ∈ {fix, amend} required) — a corrupt record grants nothing (RFC-1454).`,
          fixHint: `fix the designDeviations entry in ${review.path} — every entry needs id + resolution ∈ {fix, amend}`,
        });
        continue;
      }
      if (dev.resolution !== "amend") continue;
      if (!recorded.has(`${dev.id}::${review.reviewId}`)) {
        errors.push({
          rule: "RFC-IMP-15",
          message:
            `${input.rfcId}: review ${review.reviewId} (${review.path}) records amend deviation ${dev.id} ` +
            `absent from "## Deviations" — add "- ${dev.id} (review ${review.reviewId}): <what changed>" ` +
            `and edit the affected criterion/probe in the same change (RFC-1454).`,
          fixHint: `add "- ${dev.id} (review ${review.reviewId}): <what changed>" to the RFC's "## Deviations" section and edit the affected criterion/probe in the same change`,
        });
      }
    }
  }
  return { errors };
}



function acceptanceCheckboxStates(text: string): string[] {
  const states: string[] = [];
  let inAcceptance = false;
  let inFence = false;
  for (const line of text.split("\n")) {
    if (/^##\s+/.test(line) && !/^## Acceptance criteria\s*$/.test(line)) inAcceptance = false;
    if (/^## Acceptance criteria\s*$/.test(line)) inAcceptance = true;
    if (inAcceptance && /^```/.test(line)) inFence = !inFence;
    if (!inAcceptance || inFence) continue;
    const checkbox = /^\s*- \[([ xX])\]\s+/.exec(line);
    if (checkbox) states.push(checkbox[1]!);
  }
  return states;
}

function frontmatterScalar(text: string, key: string): string | null {
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;
  const line = match[1]!.split("\n").find((l) => l.startsWith(`${key}:`));
  return line === undefined ? null : line.slice(key.length + 1).trim().replace(/^"|"$/g, "");
}

/**
 * The stamp ceremony itself mutates the RFC file after the reviewed candidate:
 * it flips evidenced checkboxes and writes status/implementedAt/updatedAt.
 * Those are certification metadata, not semantic contract edits. The check is
 * structural: metadata keys count only inside frontmatter, checkbox state is
 * ignored only inside the Acceptance criteria section and outside fenced
 * examples, and checkbox movement is directional (unchecked -> checked only).
 */
export function rfcCertificationMutationOnly(before: string, after: string): boolean {
  if (certificationProjection(before) !== certificationProjection(after)) return false;
  if (frontmatterScalar(before, "status") !== "accepted") return false;
  if (frontmatterScalar(after, "status") !== "implemented") return false;
  const beforeMetadata = frontmatterOf(before);
  const afterMetadata = frontmatterOf(after);
  if (!beforeMetadata || !afterMetadata) return false;
  const beforeImplementedAt = beforeMetadata["implementedAt"];
  if (beforeImplementedAt != null && beforeImplementedAt !== "") return false;
  if (typeof afterMetadata["implementedAt"] !== "string" || !afterMetadata["implementedAt"]) return false;
  if (typeof afterMetadata["updatedAt"] !== "string" || !afterMetadata["updatedAt"]) return false;
  const beforeStates = acceptanceCheckboxStates(before);
  const afterStates = acceptanceCheckboxStates(after);
  if (beforeStates.length !== afterStates.length) return false;
  for (let i = 0; i < beforeStates.length; i++) {
    if (beforeStates[i] === afterStates[i]) continue;
    if (beforeStates[i] !== " " || afterStates[i]!.toLowerCase() !== "x") return false;
  }
  return before !== after;
}

async function certificationOnlyMutation(
  git: OriginGit,
  beforeSpec: string,
  afterSpec: string,
): Promise<boolean> {
  const before = await git.run(["show", beforeSpec]);
  const after = await git.run(["show", afterSpec]);
  return before !== null && after !== null && rfcCertificationMutationOnly(before, after);
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Recompute the RFC index from the post-candidate git tree and compare the
 * semantic entries exactly. generatedAt is volatile metadata; every other
 * top-level key and every entry must match the owner command's projection.
 */
async function certificationRfcIndexCurrent(
  git: OriginGit,
  afterSpec: string,
  path: string,
  indexContent: string,
): Promise<boolean> {
  if (path !== "docs/rfcs/index.yaml") return false;
  let actual: Record<string, unknown>;
  try {
    const parsed: unknown = yamlParse(indexContent);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    actual = parsed as Record<string, unknown>;
  } catch {
    return false;
  }
  const allowedKeys = new Set(["command", "generatedAt", "count", "entries"]);
  if (Object.keys(actual).some((key) => !allowedKeys.has(key))) return false;
  if (actual.command !== "rfc.index.generate" || !Array.isArray(actual.entries)) return false;
  const listing = await git.run(["ls-tree", "-r", "--name-only", afterSpec, "--", "docs/rfcs"]);
  if (listing === null) return false;
  const fileNames = listing
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^docs\/rfcs\/.+\.md$/.test(line))
    .map((line) => line.slice("docs/rfcs/".length))
    .filter((fileName) => {
      const base = fileName.split("/").pop() ?? fileName;
      return !base.startsWith("rfc-0000") && !base.endsWith(".generated.md") && base !== "README.md";
    })
    .sort();
  const expectedEntries = [];
  for (const fileName of fileNames) {
    const markdown = await git.run(["show", `${afterSpec}:docs/rfcs/${fileName}`]);
    if (markdown === null) return false;
    expectedEntries.push(rfcIndexEntryFromFrontmatter(parseRfcFile(markdown).frontmatter, fileName));
  }
  expectedEntries.sort((a, b) => a.id.localeCompare(b.id));
  return actual.count === expectedEntries.length &&
    actual.entries.length === expectedEntries.length &&
    canonicalJson(actual.entries) === canonicalJson(expectedEntries);
}

// RFC-0045 phase 2: certification documents are governance-shaped files in
// docs/rfcs — declared business schemas share the <prefix>-<digits>-slug.md
// convention, so recognition generalizes over the prefix rather than binding
// the product RFC doctrine. The id reconstruction preserves the file's own
// upper-case prefix, matching what schema-aware validation and stamping key on.
const RFC_CERTIFICATION_PATH = /^docs\/rfcs\/(?:archive\/(?:implemented|rejected|superseded)\/)?([a-z]+)-(\d+)-[^/]+\.md$/;

function certificationRfcId(path: string): string | null {
  const match = RFC_CERTIFICATION_PATH.exec(path);
  return match === null ? null : `${match[1]!.toUpperCase()}-${match[2]}`;
}

function certificationPathAllowed(path: string, allowedRfcIds: ReadonlySet<string>): boolean {
  const rfcId = certificationRfcId(path);
  return (
    rfcId !== null &&
    allowedRfcIds.has(rfcId) &&
    /^docs\/rfcs\/(?:archive\/implemented\/)?[a-z]+-\d+-[^/]+\.md$/.test(path)
  );
}

function implementedArchivePath(path: string): boolean {
  // Declared business schemas share the governance relocation convention with
  // their own prefix and width — recognition generalizes over both rather than
  // binding the product rfc-NNNN doctrine.
  return /^docs\/rfcs\/archive\/implemented\/[a-z]+-\d+-[^/]+\.md$/.test(path);
}

interface NameStatusEntry {
  status: string;
  path: string;
}

function parseNameStatus(raw: string): NameStatusEntry[] {
  if (raw.includes("\0")) {
    const parts = raw.split("\0").filter((part) => part !== "");
    const entries: NameStatusEntry[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) entries.push({ status: parts[i]!, path: parts[i + 1]! });
    return entries;
  }
  return raw.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
    const tab = line.indexOf("\t");
    return tab === -1
      ? { status: "M", path: line }
      : { status: line.slice(0, tab), path: line.slice(tab + 1) };
  });
}


function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((entry) => stableJson(entry)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function programCompletionReportPath(path: string): boolean {
  return /^docs\/plans\/[^/]+\/completions\/[^/]+\.json$/.test(path);
}

function programManifestPath(path: string): boolean {
  return /^docs\/plans\/[^/]+\/program\.yaml$/.test(path);
}

function provenProgramCompletionBlob(path: string, content: string, allowedRfcIds: ReadonlySet<string>): boolean {
  if (!programCompletionReportPath(path)) return false;
  try {
    const parsed = programPacketCompletionSchema.parse(JSON.parse(content));
    return allowedRfcIds.has(parsed.program) && /^[0-9a-f]{40}$/.test(parsed.implementationHead);
  } catch {
    return false;
  }
}

function programCompletionOnlyManifestMutation(before: string, after: string): boolean {
  try {
    const a = programManifestSchema.parse(yamlParse(before));
    const b = programManifestSchema.parse(yamlParse(after));
    const strip = (manifest: typeof a): unknown => ({
      ...manifest,
      state: undefined,
      currentPacket: undefined,
      packets: manifest.packets.map((packet) => ({ ...packet, state: undefined, completion: undefined })),
    });
    return stableJson(strip(a)) === stableJson(strip(b));
  } catch {
    return false;
  }
}

export async function blockingImplementationEntries(
  git: OriginGit,
  beforeSpec: string,
  afterSpec: string,
  rawNameStatus: string,
  allowedRfcIds: ReadonlySet<string>,
  reviewsDir?: string,
  provenGeneratedPaths?: ReadonlySet<string>,
): Promise<NameStatusEntry[]> {
  const entries = parseNameStatus(rawNameStatus).filter((entry) =>
    implementationSurface(entry.path, reviewsDir) ||
    generatedEvidenceSurface(entry.path) ||
    (reviewEvidenceSurface(entry.path, reviewsDir) && entry.status !== "A")
  );
  const consumed = new Set<number>();
  for (const [index, entry] of entries.entries()) {
    if (entry.status !== "A" || !reviewDispatchReceiptSurface(entry.path, reviewsDir)) continue;
    const after = await git.run(["show", `${afterSpec}:${entry.path}`]);
    if (after !== null && provenReviewDispatchReceiptBlob(entry.path, after, reviewsDir)) consumed.add(index);
  }
  // Program-packet completion bookkeeping is process evidence only in its
  // narrow native shape: an added schema-valid completion report bound to the
  // RFC under review, plus manifest fields that advance packet/program state
  // without rewriting packet ordering, ownership, dependencies, or scope.
  for (const [index, entry] of entries.entries()) {
    if (consumed.has(index)) continue;
    if (entry.status === "A" && programCompletionReportPath(entry.path)) {
      const after = await git.run(["show", `${afterSpec}:${entry.path}`]);
      if (after !== null && provenProgramCompletionBlob(entry.path, after, allowedRfcIds)) consumed.add(index);
    } else if (entry.status === "M" && programManifestPath(entry.path)) {
      const before = await git.run(["show", `${beforeSpec}:${entry.path}`]);
      const after = await git.run(["show", `${afterSpec}:${entry.path}`]);
      if (before !== null && after !== null && programCompletionOnlyManifestMutation(before, after)) consumed.add(index);
    }
  }
  for (const [index, entry] of entries.entries()) {
    if (consumed.has(index) || !generatedEvidenceSurface(entry.path)) continue;
    if (provenGeneratedPaths?.has(entry.path)) {
      consumed.add(index);
      continue;
    }
    const before = entry.status === "A" ? null : await git.run(["show", `${beforeSpec}:${entry.path}`]);
    const after = entry.status === "D" ? null : await git.run(["show", `${afterSpec}:${entry.path}`]);
    // A bit-for-bit no-op is freshness-neutral. The RFC index is neutral
    // only when its semantic entries recompute exactly from the post-stamp
    // tree. Verification envelopes require owner-command provenance supplied
    // by the caller (provenGeneratedPaths): matching hashes are evidence
    // claims, not proof that any acceptance probe ran.
    if (before !== null && after !== null && before === after) {
      consumed.add(index);
    } else if (
      after !== null &&
      await certificationRfcIndexCurrent(git, afterSpec, entry.path, after).catch(() => false)
    ) {
      consumed.add(index);
    }
  }
  for (const [index, entry] of entries.entries()) {
    if (consumed.has(index) || entry.status !== "M" || !certificationPathAllowed(entry.path, allowedRfcIds)) continue;
    if (await certificationOnlyMutation(git, `${beforeSpec}:${entry.path}`, `${afterSpec}:${entry.path}`)) consumed.add(index);
  }
  const byRfc = new Map<string, { add?: number; delete?: number; count: number }>();
  for (const [index, entry] of entries.entries()) {
    if (consumed.has(index) || (entry.status !== "A" && entry.status !== "D")) continue;
    const rfcId = certificationRfcId(entry.path);
    if (rfcId === null || !allowedRfcIds.has(rfcId)) continue;
    const group = byRfc.get(rfcId) ?? { count: 0 };
    group.count += 1;
    if (entry.status === "A") group.add = index;
    else group.delete = index;
    byRfc.set(rfcId, group);
  }
  for (const group of byRfc.values()) {
    if (group.count !== 2 || group.add === undefined || group.delete === undefined) continue;
    const deleted = entries[group.delete]!;
    const added = entries[group.add]!;
    const before = await git.run(["show", `${beforeSpec}:${deleted.path}`]);
    const after = await git.run(["show", `${afterSpec}:${added.path}`]);
    const exactRelocation = implementedArchivePath(added.path) && before !== null && before === after;
    const stampedArchiveMove =
      implementedArchivePath(added.path) &&
      before !== null &&
      after !== null &&
      rfcCertificationMutationOnly(before, after);
    if (exactRelocation || stampedArchiveMove) {
      consumed.add(group.delete);
      consumed.add(group.add);
    }
  }
  return entries.filter((_, index) => !consumed.has(index));
}


async function commitBlockingImplementationEntries(
  git: OriginGit,
  sha: string,
  allowedRfcIds: ReadonlySet<string>,
  reviewsDir?: string,
  provenGeneratedPaths?: ReadonlySet<string>,
): Promise<NameStatusEntry[] | null> {
  const files = await git.run(["diff", "--name-status", "--no-renames", "-z", `${sha}^`, sha]);
  if (files === null) return null;
  return blockingImplementationEntries(git, `${sha}^`, sha, files, allowedRfcIds, reviewsDir, provenGeneratedPaths);
}

async function commitIsProcessOnly(git: OriginGit, sha: string, allowedRfcIds: ReadonlySet<string>, reviewsDir?: string, provenGeneratedPaths?: ReadonlySet<string>): Promise<boolean> {
  const blocking = await commitBlockingImplementationEntries(git, sha, allowedRfcIds, reviewsDir, provenGeneratedPaths);
  return blocking !== null && blocking.length === 0;
}

/**
 * Freshness after the normal flow rebase: compare the reviewed commit range
 * with the rebased range using git range-diff. Upstream develop changes are
 * outside both ranges and therefore do not falsify the review. Additional
 * commits on the rebased side are allowed only when they touch no
 * implementation surface (review evidence, generated indexes) or are the
 * narrowly defined RFC certification mutation.
 */
async function rebasedImplementationUnchanged(
  git: OriginGit,
  candidateSha: string,
  integrationBase: string,
  allowedRfcIds: ReadonlySet<string>,
  reviewsDir?: string,
  provenGeneratedPaths?: ReadonlySet<string>,
): Promise<boolean | null> {
  const oldBase = await git.run(["merge-base", candidateSha, integrationBase]);
  if (oldBase === null || oldBase.trim() === "") return null;
  const oldRange = `${oldBase.trim()}..${candidateSha}`;
  const newRange = `${integrationBase}..HEAD`;
  const oldMerges = await git.run(["rev-list", "--merges", "--count", oldRange]);
  const newMerges = await git.run(["rev-list", "--merges", "--count", newRange]);
  if (oldMerges === null || newMerges === null) return null;
  if (oldMerges.trim() !== "0" || newMerges.trim() !== "0") return false;
  const range = await git.run([
    "range-diff",
    "--no-color",
    "--no-patch",
    oldRange,
    newRange,
  ]);
  if (range === null) return null;
  for (const line of range.split("\n")) {
    if (line.trim() === "") continue;
    if (/^\s*\d+:\s*[0-9a-f]{7,40}\s+=\s+\d+:\s*[0-9a-f]{7,40}\s/.test(line)) continue;
    const extra = /^\s*-:\s+-+\s+>\s+\d+:\s*([0-9a-f]{7,40})\s/.exec(line);
    if (extra && (await commitIsProcessOnly(git, extra[1]!, allowedRfcIds, reviewsDir, provenGeneratedPaths))) continue;
    return false;
  }
  return true;
}

export async function rawImplementationUnchanged(
  git: OriginGit,
  candidateSha: string,
  allowedRfcIds: ReadonlySet<string>,
  reviewsDir?: string,
  provenGeneratedPaths?: ReadonlySet<string>,
): Promise<{ unchanged: boolean; stalePaths: string[]; unverifiable: boolean }> {
  const range = `${candidateSha}..HEAD`;
  const merges = await git.run(["rev-list", "--merges", "--count", range]);
  if (merges === null) return { unchanged: false, stalePaths: [], unverifiable: true };
  if (merges.trim() !== "0") return { unchanged: false, stalePaths: [], unverifiable: false };
  const commits = await git.run(["rev-list", "--reverse", range]);
  if (commits === null) return { unchanged: false, stalePaths: [], unverifiable: true };
  const stalePaths = new Set<string>();
  for (const sha of commits.split("\n").map((line) => line.trim()).filter(Boolean)) {
    const blocking = await commitBlockingImplementationEntries(git, sha, allowedRfcIds, reviewsDir, provenGeneratedPaths);
    if (blocking === null) return { unchanged: false, stalePaths: [], unverifiable: true };
    for (const entry of blocking) stalePaths.add(entry.path);
  }
  return { unchanged: stalePaths.size === 0, stalePaths: [...stalePaths], unverifiable: false };
}

/**
 * Schema-level persisted fo-review contract check consumed by RFC-IMP-17.
 * It does not judge whether the verdict is closable; it proves that the
 * machine-readable attestation is complete and internally consistent.
 */
export function persistedReviewContractFailures(review: CommittedReview): string[] {
  const failures: string[] = [];
  if (review.reviewId.startsWith("malformed:")) failures.push("reviewId missing or malformed");
  if (review.reviewerSkill !== "fo-review") failures.push("reviewer.skill must be fo-review");
  if (typeof review.reviewerModel !== "string" || review.reviewerModel.trim() === "") failures.push("reviewer.model missing");
  if (typeof review.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(review.date)) failures.push("date missing or not YYYY-MM-DD");
  const fileDate = /^review-(\d{4}-\d{2}-\d{2})-\d{2}-\d{2}-.+\.md$/.exec(review.path.split("/").pop() ?? "")?.[1];
  if (fileDate !== undefined && review.date !== undefined && fileDate !== review.date) failures.push("date inconsistent with review filename");
  if (typeof review.diffRange !== "string" || !/^\S+\.\.\.HEAD$/.test(review.diffRange)) failures.push("diffRange missing or not <fixed-point>...HEAD");
  if (!Array.isArray(review.filesReviewed) || review.filesReviewed.length === 0 || review.filesReviewed.some((f) => typeof f !== "string" || f.trim() === "")) failures.push("filesReviewed missing, empty, or blank");
  if (!Array.isArray(review.observations)) failures.push("observations missing");
  else if (review.observations.some((observation) => observation === null || (typeof observation === "string" && observation.trim() === "") || (typeof observation !== "string" && typeof observation !== "object"))) failures.push("observations contains malformed entries");
  if (review.findingsSchema !== undefined && review.findingsSchema !== "forge/review-findings@1" && review.findingsSchema !== REVIEW_FINDINGS_V2_SCHEMA) {
    failures.push(`unknown findingsSchema ${review.findingsSchema} — this runtime cannot validate it`);
  }
  const schemaV2Declared = review.findingsSchema === REVIEW_FINDINGS_V2_SCHEMA;
  if (schemaV2Declared) {
    const analysis = analyzeReviewFindingsV2(review.observations);
    failures.push(...analysis.errors);
    failures.push(...reviewFindingsV2VerdictFailures(analysis, review.blockLevel));
  }
  const schemaDeclared = review.findingsSchema === "forge/review-findings@1";
  if (schemaDeclared && Array.isArray(review.observations)) {
    const AXES = new Set(["A", "B", "C", "D", "E", "F", "G", "H"]);
    const KINDS = new Set(["finding", "note"]);
    const SEVERITIES = new Set(["critical", "warning", "observation"]);
    const STATUSES = new Set(["open", "resolved", "disputed", "waived"]);
    const seenIds = new Set<string>();
    for (const entry of review.observations) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        failures.push("forge/review-findings@1 observations must all be object entries — mixed string/object arrays are malformed");
        break;
      }
      const record = entry as Record<string, unknown>;
      const id = typeof record["id"] === "string" ? record["id"].trim() : "";
      if (id === "") failures.push("forge/review-findings@1 entry missing id");
      else if (seenIds.has(id)) failures.push(`forge/review-findings@1 duplicate finding id ${id}`);
      else seenIds.add(id);
      if (typeof record["kind"] !== "string" || !KINDS.has(record["kind"])) failures.push(`forge/review-findings@1 entry ${id || "?"} kind outside closed vocabulary`);
      if (typeof record["axis"] !== "string" || !AXES.has(record["axis"])) failures.push(`forge/review-findings@1 entry ${id || "?"} axis outside closed vocabulary`);
      if (typeof record["severity"] !== "string" || !SEVERITIES.has(record["severity"])) failures.push(`forge/review-findings@1 entry ${id || "?"} severity outside closed vocabulary`);
      if (typeof record["status"] !== "string" || !STATUSES.has(record["status"])) failures.push(`forge/review-findings@1 entry ${id || "?"} status outside closed vocabulary`);
      if (typeof record["claim"] !== "string" || record["claim"].trim() === "") failures.push(`forge/review-findings@1 entry ${id || "?"} claim missing`);
      if (record["kind"] === "finding" && (typeof record["fix"] !== "string" || (record["fix"] as string).trim() === "")) failures.push(`forge/review-findings@1 finding ${id || "?"} missing fix`);
      if (record["kind"] === "note" && "fix" in record) failures.push(`forge/review-findings@1 note ${id || "?"} must not carry fix`);
      if ("location" in record) {
        const loc = record["location"];
        if (loc === null || typeof loc !== "object" || Array.isArray(loc) ||
            typeof (loc as Record<string, unknown>)["path"] !== "string" || ((loc as Record<string, unknown>)["path"] as string).trim() === "" ||
            ("line" in (loc as Record<string, unknown>) && typeof (loc as Record<string, unknown>)["line"] !== "number")) {
          failures.push(`forge/review-findings@1 entry ${id || "?"} location malformed`);
        }
      }
      if ("resolution" in record && typeof record["resolution"] !== "string") failures.push(`forge/review-findings@1 entry ${id || "?"} resolution must be a string`);
    }
    // RFC-0046 complete verdict truth table (uniform across kinds — severity and status
    // drive verdict arithmetic; kind governs only the fix-field rule):
    //   hard-block  requires >=1 open critical entry; open critical requires hard|soft.
    //   soft-block  requires escalation: operator (pre-existing enforced rule); open entries may accompany it.
    //   warning     requires >=1 open entry.
    //   pass        requires zero open entries (an empty array is consistent only with pass).
    const objectEntries = review.observations.filter(
      (entry): entry is Record<string, unknown> => entry !== null && typeof entry === "object" && !Array.isArray(entry),
    );
    const openEntries = objectEntries.filter((entry) => entry["status"] === "open");
    const openCriticalCount = openEntries.filter((entry) => entry["severity"] === "critical").length;
    if (openCriticalCount > 0 && review.blockLevel !== "hard-block" && review.blockLevel !== "soft-block") {
      failures.push("open critical findings require hard-block or soft-block");
    }
    if (review.blockLevel === "hard-block" && openCriticalCount === 0) {
      failures.push("hard-block verdict carries no open critical findings");
    }
    if (review.blockLevel === "warning" && openEntries.length === 0) {
      failures.push("warning verdict carries no open findings");
    }
    if (review.blockLevel === "pass" && openEntries.length > 0) {
      failures.push("pass verdict carries open findings");
    }
  }
  if (review.isolation !== undefined && !["subagent", "isolated-inline", "inline"].includes(review.isolation)) failures.push("isolation outside closed vocabulary");
  if (review.isolationFallback !== undefined && !["no-subagent-primitive", "policy-forbids-dispatch"].includes(review.isolationFallback)) failures.push("isolationFallback outside closed vocabulary");
  if (review.escalation !== undefined && review.escalation !== "none" && review.escalation !== "operator") failures.push("escalation outside closed vocabulary");
  if (
    review.verdict !== "approved" &&
    review.verdict !== "needs-revision" &&
    review.verdict !== "rejected"
  ) failures.push("verdict outside closed vocabulary");
  const consistent =
    (review.blockLevel === "pass" && review.verdict === "approved") ||
    ((review.blockLevel === "warning" || review.blockLevel === "soft-block") && review.verdict === "needs-revision") ||
    (review.blockLevel === "hard-block" && review.verdict === "rejected");
  if (!consistent) failures.push("verdict inconsistent with blockLevel");
  if (!schemaDeclared && !schemaV2Declared && (review.blockLevel === "warning" || review.blockLevel === "soft-block") && (review.observations === undefined || review.observations.length === 0)) {
    failures.push(`${review.blockLevel} verdict carries no tracked observations`);
  }
  if (!schemaDeclared && !schemaV2Declared && review.blockLevel === "pass" && Array.isArray(review.observations) && review.observations.length > 0) {
    failures.push("pass verdict carries observations");
  }
  if (review.blockLevel === "soft-block" && review.escalation !== "operator") failures.push("soft-block requires escalation: operator");
  if (review.blockLevel !== "soft-block" && review.escalation === "operator") failures.push("operator escalation without soft-block");
  if (review.contractSemantics !== "none" && review.contractSemantics !== "reviewed") {
    failures.push("contractSemantics outside closed vocabulary");
  }
  if (
    review.contractSemantics === "reviewed" &&
    (!Array.isArray(review.contractImpactSurfaces) || review.contractImpactSurfaces.length === 0 || review.contractImpactSurfaces.some((f) => typeof f !== "string" || f.trim() === ""))
  ) failures.push("contractImpactSurfaces missing for reviewed semantics");
  if (review.reviewerBackend !== undefined && review.reviewerBackend !== "opencode" && review.reviewerBackend !== "platform-native") failures.push("reviewer.backend outside closed vocabulary");
  if (review.isolation !== "subagent" && (review.reviewerBackend !== undefined || (typeof review.reviewerModel === "string" && review.reviewerModel.startsWith("opencode-go/")))) failures.push("external dispatch backend/model is inconsistent with non-subagent isolation");
  if (review.reviewerBackend === "platform-native" && typeof review.reviewerModel === "string" && review.reviewerModel.startsWith("opencode-go/")) failures.push("platform-native backend contradicts OpenCode model");
  if (typeof review.candidateSha !== "string" || !/^[0-9a-f]{40}$/.test(review.candidateSha)) {
    failures.push("candidateSha missing or not a full commit id");
  }
  return failures;
}

export async function dispatchReceiptFailure(git: OriginGit, review: CommittedReview, reviewsDir?: string): Promise<string | null> {
  const needsSuccess = review.isolation === "subagent" && (review.reviewerBackend === "opencode" || (typeof review.reviewerModel === "string" && review.reviewerModel.startsWith("opencode-go/")));
  const needsMissing = review.isolation === "isolated-inline" && review.isolationFallback === "no-subagent-primitive";
  if (!needsSuccess && !needsMissing) return null;
  const rel = review.dispatchReceipt;
  const expectedHash = review.dispatchReceiptSha256;
  if (!rel || !expectedHash || !/^[0-9a-f]{64}$/.test(expectedHash)) {
    return needsSuccess ? "OpenCode subagent review lacks a bound dispatch receipt" : "no-subagent-primitive fallback lacks a bound dispatch receipt";
  }
  if (rel.startsWith("/") || rel.includes("..")) return "dispatchReceipt must be a workspace-relative non-escaping path";
  if (!reviewDispatchReceiptSurface(rel, reviewsDir)) return "dispatchReceipt must be a canonical review dispatch receipt beneath the configured reviewsDir";
  const content = await git.run(["show", `HEAD:${rel}`]);
  if (content === null) return `dispatch receipt ${rel} is not committed`;
  if (createHash("sha256").update(content).digest("hex") !== expectedHash) return `dispatch receipt ${rel} hash does not match dispatchReceiptSha256`;
  let parsed: unknown;
  try { parsed = yamlParse(content); } catch { return `dispatch receipt ${rel} is invalid YAML`; }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return `dispatch receipt ${rel} is not a mapping`;
  const receipt = parsed as Record<string, unknown>;
  if (!validReviewDispatchReceipt(receipt)) return `dispatch receipt ${rel} is not a schema-valid forge/review-dispatch@1 OpenCode receipt`;
  if (receipt["model"] !== review.reviewerModel && needsSuccess) return `dispatch receipt ${rel} model does not match reviewer.model`;
  const outcome = receipt["outcome"];
  if (needsSuccess && outcome !== "success") return `OpenCode subagent review receipt outcome is ${String(outcome)}, not success`;
  if (needsMissing && outcome !== "binary-missing") return `no-subagent-primitive fallback receipt outcome is ${String(outcome)}, not binary-missing`;
  return null;
}

/**
 * RFC-0029 / RFC-IMP-17 — implementation stamping may not rely on narrative
 * review claims. The newest committed code review bound to the RFC must be an
 * independent final pass verdict; absent, inline, malformed, warning, soft-block,
 * or hard-block latest reports refuse the stamp. RFC-0087 makes warning non-final.
 */
export async function evaluateIndependentReviewGate(input: {
  rfcId?: string;
  adrId?: string;
  git: OriginGit;
  reviewsDir: string | null;
  /** Develop tip used by flow.integrate after rebase; omitted for stamp-time raw freshness. */
  integrationBase?: string;
  /** Generated artifact paths re-rendered by the current integration owner run. */
  provenGeneratedPaths?: ReadonlySet<string>;
}): Promise<{ errors: Array<{ rule: "RFC-IMP-17"; message: string; fixHint?: string }>; review?: string }> {
  const targetId = input.adrId ?? input.rfcId;
  if (targetId === undefined) throw new Error("evaluateIndependentReviewGate requires rfcId or adrId");
  const targetIsAdr = input.adrId !== undefined;
  if (!input.reviewsDir) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: no reviewsDir binding — independent review evidence cannot be resolved`, fixHint: "bind paths.reviewsDir and commit the fo-review report" }] };
  }
  if (!reviewEvidenceRootValid(input.reviewsDir)) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: reviewsDir ${input.reviewsDir} overlaps implementation trees — review evidence cannot be distinguished from reviewed source`, fixHint: "move paths.reviewsDir to a documentation-only root such as docs/reviews and commit a fresh independent review" }] };
  }
  const reviews = await collectCommittedReviews(input.git, input.reviewsDir);
  const unparseable = reviews.filter((r) => r.malformed === true || (r.noncanonical === true && r.legacy !== true));
  if (unparseable.length > 0) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: committed review evidence contains unparseable or malformed report(s): ${unparseable.map((r) => r.path).join(", ")}`, fixHint: "repair or remove the malformed committed review report(s); corrupt or wrongly shaped evidence cannot grant a closable verdict" }] };
  }
  const boundUnordered = reviews.filter(
    (r) => targetIsAdr
      ? r.adrId === targetId || r.adrIds?.includes(targetId) === true
      : r.rfcId === targetId || r.rfcIds?.includes(targetId) === true,
  );
  const modernBound = boundUnordered.filter((r) => r.legacy !== true);
  if (modernBound.length === 0) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: no committed independent fo-review report binds this target (pre-contract legacy artifacts do not count)`, fixHint: `run fo-review in independent mode and commit the persisted modern report, then prove the binding before integrating with forge rfc.review.lint --target ${input.rfcId}` }] };
  }
  if (modernBound.some((r) => reviewOrderKey(r.path) === "0000")) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: committed review evidence has a nonconforming filename and cannot be ordered`, fixHint: "persist reviews as review-<YYYY-MM-DD>-<HH-mm>-<module>.md or remove/repair nonconforming evidence" }] };
  }
  const revList = await input.git.run(["rev-list", "--topo-order", "HEAD"]);
  const commitOrder = new Map(
    (revList ?? "").split("\n").map((sha, index) => [sha.trim(), index] as const),
  );
  for (const review of boundUnordered) {
    const commit = await input.git.run(["log", "-1", "--format=%H", "HEAD", "--", review.path]);
    review.commitOrder = commit === null ? undefined : commitOrder.get(commit.trim());
  }
  let orderingUnverifiable = false;
  for (let i = 0; i < modernBound.length; i++) {
    for (let j = i + 1; j < modernBound.length; j++) {
      const a = modernBound[i]!;
      const b = modernBound[j]!;
      if (reviewOrderKey(a.path) !== reviewOrderKey(b.path)) continue;
      if (
        a.commitOrder === undefined ||
        b.commitOrder === undefined ||
        a.commitOrder === b.commitOrder
      ) orderingUnverifiable = true;
    }
  }
  const bound = modernBound.sort((a, b) => {
    const byName = reviewOrderKey(b.path).localeCompare(reviewOrderKey(a.path));
    if (byName !== 0) return byName;
    if (a.commitOrder !== undefined && b.commitOrder !== undefined && a.commitOrder !== b.commitOrder) {
      return a.commitOrder - b.commitOrder;
    }
    return b.path.localeCompare(a.path);
  });
  if (bound.length === 0) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: no committed independent fo-review report carries target id: ${targetId}`, fixHint: `run fo-review in independent mode and commit the persisted report, then prove the binding before integrating with forge rfc.review.lint --target ${input.rfcId}` }] };
  }
  if (orderingUnverifiable) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: same-minute committed reviews cannot be ordered by commit evidence`, fixHint: "commit the deciding independent review in a later commit or use distinct minute-precision review filenames; ambiguous newest evidence cannot close the gate" }] };
  }
  const newerLegacy = boundUnordered.find((review) =>
    review.legacy === true &&
    review.commitOrder !== undefined &&
    bound[0]!.commitOrder !== undefined &&
    review.commitOrder < bound[0]!.commitOrder
  );
  if (newerLegacy !== undefined || boundUnordered.some((review) => review.legacy === true && review.commitOrder === undefined)) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: newest committed review evidence is a pre-contract legacy artifact or cannot be ordered against it; legacy evidence is non-closing`, fixHint: "commit a fresh modern independent fo-review report newer than the legacy artifact" }] };
  }
  const latest = bound[0]!;
  const independent = latest.isolation === "subagent" || latest.isolation === "isolated-inline";
  const fallbackHonest =
    latest.isolation !== "isolated-inline" ||
    latest.isolationFallback === "no-subagent-primitive" ||
    latest.isolationFallback === "policy-forbids-dispatch";
  const closable = latest.blockLevel === "pass";
  if (!independent || !fallbackHonest || !closable) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: newest review ${latest.reviewId} is not a final independent verdict (isolation=${latest.isolation ?? "missing"}, isolationFallback=${latest.isolationFallback ?? "missing"}, blockLevel=${latest.blockLevel ?? "missing"})`, fixHint: "run a full independent re-review and continue only when its committed latest verdict is pass; warning verdicts are non-final evidence under RFC-0087" }] };
  }
  if (latest.findingsSchema !== REVIEW_FINDINGS_V2_SCHEMA) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: newest review ${latest.reviewId} is not forge/review-findings@2 operational evidence`, fixHint: "commit a fresh independent v2 review; pre-v2 reports remain immutable historical evidence but cannot close implementation" }] };
  }
  const receiptFailure = await dispatchReceiptFailure(input.git, latest, input.reviewsDir);
  if (receiptFailure !== null) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: newest review ${latest.reviewId} does not satisfy dispatch evidence truth: ${receiptFailure}`, fixHint: "dispatch OpenCode through rfc.review.dispatch and bind the committed receipt, or retry/park instead of claiming fallback" }] };
  }
  const semanticsDeclared = latest.contractSemantics === "none" || latest.contractSemantics === "reviewed";
  const surfacesComplete =
    latest.contractSemantics !== "reviewed" ||
    (Array.isArray(latest.contractImpactSurfaces) && latest.contractImpactSurfaces.length > 0);
  if (!semanticsDeclared || !surfacesComplete) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: newest review ${latest.reviewId} does not declare contract-semantics impact truthfully (contractSemantics=${latest.contractSemantics ?? "missing"})`, fixHint: "record contractSemantics: none, or contractSemantics: reviewed with contractImpactSurfaces listing the semantic cone inspected" }] };
  }
  const contractFailures = persistedReviewContractFailures(latest);
  if (contractFailures.length > 0) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: newest review ${latest.reviewId} does not satisfy the persisted fo-review report contract (${contractFailures.slice(0, 3).join("; ")})`, fixHint: "persist the complete fo-review frontmatter exactly as the review contract requires, including verdict consistency and non-empty filesReviewed" }] };
  }
  const captureFailures: string[] = [];
  for (const review of bound) {
    if (review.findingsSchema !== REVIEW_FINDINGS_V2_SCHEMA) continue;
    const analysis = analyzeReviewFindingsV2(review.observations);
    if (analysis.errors.length > 0) {
      captureFailures.push(`${review.reviewId}: malformed forge/review-findings@2 entries (${analysis.errors[0]})`);
      continue;
    }
    const capture = await missingDeferredCaptures(input.git, review);
    if (capture.unverifiable || capture.malformed.length > 0 || capture.missing.length > 0) {
      const detail = capture.unverifiable ? "remediation capture evidence is unverifiable" :
        capture.malformed.length > 0 ? `malformed remediation event evidence: ${capture.malformed.slice(0, 2).join("; ")}` :
        `deferred finding(s) lack exact capture events: ${capture.missing.join(", ")}`;
      captureFailures.push(`${review.reviewId}: ${detail}`);
    }
  }
  if (captureFailures.length > 0) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: persisted v2 review evidence is not capture-complete — ${captureFailures.slice(0, 3).join("; ")}`, fixHint: "run remediation.capture --review <report> for every persisted v2 report and commit the report plus capture event artifacts in the same evidence commit" }] };
  }
  // RFC-0081: reviewer cost is a mechanical order, not executor habit. A
  // platform-native report closes a gate only when it answers a mechanical
  // dispatch failure (a bound receipt whose outcome is binary-missing,
  // spawn-failed, execution-failed, or timeout) or carries an explicit
  // operator-override selection. Anything else is analysis, never closing
  // evidence. Historical reports are not reinterpreted — only fresh
  // conforming evidence closes a gate.
  if (latest.reviewerBackend === "platform-native") {
    const operatorOverride = latest.reviewerSelection?.["source"] === "operator-override";
    let answersDispatchFailure = false;
    if (!operatorOverride && latest.dispatchReceipt !== undefined && typeof latest.dispatchReceiptSha256 === "string") {
      const content = await input.git.run(["show", `HEAD:${latest.dispatchReceipt}`]);
      if (content !== null && createHash("sha256").update(content).digest("hex") === latest.dispatchReceiptSha256) {
        try {
          const receipt = yamlParse(content) as unknown;
          if (receipt !== null && typeof receipt === "object" && !Array.isArray(receipt)) {
            const outcome = (receipt as Record<string, unknown>)["outcome"];
            answersDispatchFailure = outcome === "binary-missing" || outcome === "spawn-failed" ||
              outcome === "execution-failed" || outcome === "timeout";
          }
        } catch { /* unparseable receipts answer nothing */ }
      }
    }
    if (!operatorOverride && !answersDispatchFailure) {
      return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: newest review ${latest.reviewId} is platform-native without a fallback-answering dispatch receipt or an operator-override selection — reviewer cost is mechanically ordered, so this report is non-closing evidence`, fixHint: "dispatch the review through rfc.review.dispatch with the configured default model, or record reviewer.selection.source: operator-override when the operator explicitly directs the primitive" }] };
    }
  }
  if (!latest.candidateSha || !/^[0-9a-f]{40}$/i.test(latest.candidateSha)) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: newest review ${latest.reviewId} lacks a full reviewed candidateSha`, fixHint: "re-run fo-review against the final implementation HEAD and record candidateSha as that exact 40-character commit" }] };
  }
  // RFC-0107: a hash-carrying report is evaluated by content, never topology.
  // Equality closes freshness outright — ancestry, rebase shape and the
  // commit-sequence exemption lattice are not content questions. Inequality
  // refuses with the divergent paths computed by direct hash-diff, which
  // evaluates across rebases where range scans cannot run.
  if (typeof latest.candidateSurfaceHash === "string" && /^[0-9a-f]{64}$/i.test(latest.candidateSurfaceHash)) {
    const headHash = await implementationSurfaceHash(input.git, "HEAD", input.reviewsDir ?? undefined);
    if (headHash === null) {
      return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: content-hash oracle cannot read the HEAD tree — freshness is unverifiable`, fixHint: "repair the git evidence surface; an unreadable tree never closes freshness" }] };
    }
    if (headHash === latest.candidateSurfaceHash) {
      return { errors: [], review: latest.path };
    }
    const diff = await implementationSurfaceHashDiff(input.git, latest.candidateSha, "HEAD", input.reviewsDir ?? undefined);
    const paths = diff?.divergentPaths ?? [];
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: implementation surface content hash changed after reviewed candidate ${latest.candidateSha}${paths.length > 0 ? `: ${paths.slice(0, 5).join(", ")}` : " (path detail unverifiable — the reviewed tree is unreadable)"}`, fixHint: "run a full independent re-review of the current implementation HEAD and commit its verdict" }] };
  }
  if (input.integrationBase && input.git.runExit) {
    const landedInBase = await input.git.runExit(["merge-base", "--is-ancestor", latest.candidateSha, input.integrationBase]);
    if (landedInBase !== null && landedInBase.code === 0) {
      return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: reviewed candidate ${latest.candidateSha} is already contained in the integration base — landed history is outside freshness evaluation`, fixHint: "treat terminal lifecycle bookkeeping as non-implementation evidence, or commit a fresh independent review for genuinely new implementation work" }] };
    }
  }
  const ancestry = input.git.runExit
    ? await input.git.runExit(["merge-base", "--is-ancestor", latest.candidateSha, "HEAD"])
    : null;
  let unchanged = false;
  let stalePaths: string[] = [];
  let unverifiable = false;
  const allowedRfcIds = new Set(targetIsAdr ? [] : [targetId, ...(latest.rfcIds ?? [])]);
  if (input.git.runExit === undefined) {
    unverifiable = true;
  } else if (ancestry === null) {
    unverifiable = true;
  } else if (ancestry.code === 0) {
    const raw = await rawImplementationUnchanged(input.git, latest.candidateSha, allowedRfcIds, input.reviewsDir, input.provenGeneratedPaths);
    unchanged = raw.unchanged;
    stalePaths = raw.stalePaths;
    unverifiable = raw.unverifiable;
  } else if (input.integrationBase) {
    const rebased = await rebasedImplementationUnchanged(input.git, latest.candidateSha, input.integrationBase, allowedRfcIds, input.reviewsDir, input.provenGeneratedPaths);
    if (rebased === null) unverifiable = true;
    else unchanged = rebased;
  } else {
    unverifiable = true;
  }
  if (unverifiable) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: cannot verify whether implementation changed after reviewed candidate ${latest.candidateSha}`, fixHint: "repair the git evidence surface or re-run fo-review against current HEAD" }] };
  }
  if (!unchanged) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${targetId}: implementation surface changed after reviewed candidate ${latest.candidateSha}${stalePaths.length > 0 ? `: ${stalePaths.slice(0, 5).join(", ")}` : ""}`, fixHint: "run a full independent re-review of the current implementation HEAD and commit its verdict" }] };
  }
  return { errors: [], review: latest.path };
}
