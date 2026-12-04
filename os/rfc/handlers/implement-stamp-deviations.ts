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
</CHANGE_SUMMARY>
*/

import { parse as yamlParse } from "yaml";
import type { OriginGit } from "../verification-origin.ts";
import { implementationSurface } from "../implementation-surface.ts";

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
  rfcId?: string;
  rfcIds?: string[];
  isolation?: string;
  isolationFallback?: string;
  blockLevel?: string;
  contractSemantics?: string;
  contractImpactSurfaces?: string[];
  candidateSha?: string;
  deviations: ReviewDeviation[];
}

const DEVIATION_ENTRY_PATTERN = /^-\s+([A-Za-z0-9._-]+)\s+\(review\s+([A-Za-z0-9._-]+)\)\s*:/;
const DEVIATIONS_HEADING = /^## Deviations\s*$/m;
const RESOLUTIONS = new Set(["fix", "amend"]);

function frontmatterOf(content: string): Record<string, unknown> | null {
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
  const listed = await git.run(["ls-tree", "-r", "--name-only", "HEAD", "--", `${reviewsDir}/code`]);
  const paths = (listed ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((p) => p.endsWith(".md"));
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
    const path = paths[i]!;
    const content = contents[i] ?? null;
    if (content === null) continue;
    const fm = frontmatterOf(content);
    const reviewId =
      fm && typeof fm["reviewId"] === "string" && fm["reviewId"].trim() !== ""
        ? fm["reviewId"]
        : `malformed:${path.split("/").pop() ?? path}`;
    const reviewer = fm?.["reviewer"];
    reviews.push({
      path,
      reviewId,
      malformed: fm === null,
      rfcId: fm && typeof fm["rfcId"] === "string" ? fm["rfcId"] : undefined,
      rfcIds: fm && Array.isArray(fm["rfcIds"])
        ? (fm["rfcIds"] as unknown[]).filter((x): x is string => typeof x === "string")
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
      deviations: fm ? deviationList(fm) : [],
    });
  }
  return reviews;
}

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


function criterionKey(line: string): string | null {
  const match = /^(\s*- )\[[ xX]\](\s+.*)$/.exec(line);
  return match ? `${match[1]}[*]${match[2]}` : null;
}

/**
 * The stamp ceremony itself mutates the RFC file after the reviewed candidate:
 * it flips evidenced checkboxes and writes status/implementedAt/updatedAt.
 * Those are certification metadata, not a semantic contract edit. Any other
 * RFC diff after candidateSha still invalidates freshness.
 */
export function rfcCertificationMutationOnly(diff: string): boolean {
  const removed = new Map<string, number>();
  const added = new Map<string, number>();
  let sawMetadata = false;
  const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (!line.startsWith("+") && !line.startsWith("-")) continue;
    const text = line.slice(1);
    if (/^(status|implementedAt|updatedAt):/.test(text)) {
      sawMetadata = true;
      continue;
    }
    const key = criterionKey(text);
    if (key === null) return false;
    bump(line.startsWith("-") ? removed : added, key);
  }
  if (removed.size !== added.size) return false;
  for (const [key, count] of removed) {
    if (added.get(key) !== count) return false;
  }
  return sawMetadata || removed.size > 0;
}

const RFC_CERTIFICATION_PATH = /^docs\/rfcs\/(?:archive\/)?rfc-\d{4}-[^/]+\.md$/;

/**
 * RFC-0029 / RFC-IMP-17 — implementation stamping may not rely on narrative
 * review claims. The newest committed code review bound to the RFC must be an
 * independent pass/warning verdict; absent, inline, malformed, soft-block, or
 * hard-block latest reports refuse the stamp.
 */
export async function evaluateIndependentReviewGate(input: {
  rfcId: string;
  git: OriginGit;
  reviewsDir: string | null;
}): Promise<{ errors: Array<{ rule: "RFC-IMP-17"; message: string; fixHint?: string }> }> {
  if (!input.reviewsDir) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${input.rfcId}: no reviewsDir binding — independent review evidence cannot be resolved`, fixHint: "bind paths.reviewsDir and commit the fo-review report" }] };
  }
  const reviews = await collectCommittedReviews(input.git, input.reviewsDir);
  const unparseable = reviews.filter((r) => r.malformed === true);
  if (unparseable.length > 0) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${input.rfcId}: committed review evidence contains unparseable report(s): ${unparseable.map((r) => r.path).join(", ")}`, fixHint: "repair or remove the unparseable committed review report(s); corrupt evidence cannot grant a closable verdict" }] };
  }
  const reviewOrderKey = (path: string): string => {
    const name = path.split("/").pop() ?? path;
    const match = /^review-(\d{4}-\d{2}-\d{2})-(\d{2})(?:-(\d{2}))?/.exec(name);
    return match ? `${match[1]}T${match[2]}:${match[3] ?? "00"}:${path}` : `0000:${path}`;
  };
  const bound = reviews
    .filter((r) => r.rfcId === input.rfcId || r.rfcIds?.includes(input.rfcId))
    .sort((a, b) => reviewOrderKey(b.path).localeCompare(reviewOrderKey(a.path)));
  if (bound.length === 0) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${input.rfcId}: no committed independent fo-review report carries rfcId: ${input.rfcId}`, fixHint: "run fo-review in independent mode and commit the persisted report before stamping" }] };
  }
  const latest = bound[0]!;
  const independent = latest.isolation === "subagent" || latest.isolation === "isolated-inline";
  const fallbackHonest =
    latest.isolation !== "isolated-inline" ||
    latest.isolationFallback === "no-subagent-primitive" ||
    latest.isolationFallback === "policy-forbids-dispatch";
  const closable = latest.blockLevel === "pass" || latest.blockLevel === "warning";
  if (!independent || !fallbackHonest || !closable) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${input.rfcId}: newest review ${latest.reviewId} is not a closable independent verdict (isolation=${latest.isolation ?? "missing"}, isolationFallback=${latest.isolationFallback ?? "missing"}, blockLevel=${latest.blockLevel ?? "missing"})`, fixHint: "run a full independent re-review and continue only when its committed latest verdict is pass or warning" }] };
  }
  const semanticsDeclared = latest.contractSemantics === "none" || latest.contractSemantics === "reviewed";
  const surfacesComplete =
    latest.contractSemantics !== "reviewed" ||
    (Array.isArray(latest.contractImpactSurfaces) && latest.contractImpactSurfaces.length > 0);
  if (!semanticsDeclared || !surfacesComplete) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${input.rfcId}: newest review ${latest.reviewId} does not declare contract-semantics impact truthfully (contractSemantics=${latest.contractSemantics ?? "missing"})`, fixHint: "record contractSemantics: none, or contractSemantics: reviewed with contractImpactSurfaces listing the semantic cone inspected" }] };
  }
  if (!latest.candidateSha || !/^[0-9a-f]{40}$/i.test(latest.candidateSha)) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${input.rfcId}: newest review ${latest.reviewId} lacks a full reviewed candidateSha`, fixHint: "re-run fo-review against the final implementation HEAD and record candidateSha as that exact 40-character commit" }] };
  }
  const sinceReview = await input.git.run(["diff", "--name-only", `${latest.candidateSha}..HEAD`]);
  if (sinceReview === null) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${input.rfcId}: cannot verify whether implementation changed after reviewed candidate ${latest.candidateSha}`, fixHint: "repair the git evidence surface or re-run fo-review against current HEAD" }] };
  }
  const stalePaths = sinceReview.split("\n").map((p) => p.trim()).filter((p) => p !== "" && implementationSurface(p));
  const blockingStalePaths: string[] = [];
  for (const path of stalePaths) {
    if (RFC_CERTIFICATION_PATH.test(path)) {
      const detail = await input.git.run(["diff", "--unified=0", `${latest.candidateSha}..HEAD`, "--", path]);
      if (detail !== null && rfcCertificationMutationOnly(detail)) continue;
    }
    blockingStalePaths.push(path);
  }
  if (blockingStalePaths.length > 0) {
    return { errors: [{ rule: "RFC-IMP-17", message: `${input.rfcId}: implementation surface changed after reviewed candidate ${latest.candidateSha}: ${blockingStalePaths.slice(0, 5).join(", ")}`, fixHint: "run a full independent re-review of the current implementation HEAD and commit its verdict" }] };
  }
  return { errors: [] };
}
