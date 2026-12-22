/*
<MODULE_CONTRACT>
<purpose>Pending release level for a line (RFC-1488): count the commits in
`&lt;since&gt;..HEAD` touching the line's paths, read their `X-RFC` trailers,
recover RFC signals already consumed by repo-line release tags in the same
package-line window, resolve each RFC's `versionBump` through the canonical
RFC reader named by forge.yaml resolverDoors.rfc, and report the highest
pending level plus the next release version it implies.</purpose>
<non-goals>
  <item>No tag listing or version-file reading — release-tags.ts and the handler own those.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>`patch` is the floor for any commit — `none` only when zero commits touched the line.</item>
  <item>Missing/unreadable RFC file counts as `patch` plus a FLOW-VER-03 warning — the RFC contract, and a safer under- than over-statement.</item>
  <item>RFC frontmatter is read only via `listRfcFiles`/`readAndParseRfc` (RFC-1465) — never re-parsed locally.</item>
  <item>Inherited repo-window signals apply only after observably consumed package-path commits; explicit packagesImpacted may exclude them.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
<item>RFC-1488: steps 2-4 — release tags, pending level (X-RFC + versionBump), flow.version command</item>
<item>RFC-1488: review r1 — parse guard, door/rules metadata, id-exact RFC binding, refname precision, FLOW-09 top-level anchor, test cleanup</item>
<item>RFC-1490: step 1 — explicit ref param on tag/level helpers + W1-2 +0.<hash>.dirty shape (AC-12)</item>
<item>RFC-1597: atomic cut preflight + covers-resume + worktree-bound owner regen (RFC-1597)</item>
<item>RFC-1616: refuse mid-window mmap writes and refusal-to-benign collapse</item>
  <history> F-0011, RFC-1488 </history>
</CHANGE_SUMMARY>
*/

import { join } from "node:path";

import { parse as parseYaml } from "yaml";

import { listRfcFiles, readAndParseRfc, rfcFileMatchesId } from "../rfc/frontmatter-io.ts";
import type { Diagnostic, WorkspaceIO } from "../../src/types.ts";
import { repoShaped } from "../../src/utils/verifier-git.ts";
import { git } from "./git.ts";
import { analyzeReverts } from "../rfc/terminal-delta.ts";
import type { ReleaseLine } from "./release-lines.ts";
import { listLineTags } from "./release-tags.ts";
import { bumpVersion, formatVersion, maxLevel, type ReleaseLevel, type SemVer } from "./semver.ts";

export interface PendingLevel {
  line: string;
  level: ReleaseLevel;
  /** Distinct direct/inherited RFC ids and each RFC's declared versionBump (null when absent/unreadable). */
  rfcs: Array<{ id: string; versionBump: string | null }>;
  /** lastVersion with `level` applied; null when `none` or no baseline tag. */
  nextVersion: string | null;
  /** Commits in `since..ref` touching the line's paths (0 on a failed count). */
  commitsSince: number;
  /** FLOW-VER-03 entries for RFC files that could not be read. */
  diagnostics: Diagnostic[];
}

const RFC_DIR = "docs/rfcs";
const VALID_BUMPS = new Set(["patch", "minor", "major"]);

/** Distinct `X-RFC:` trailer values in the commits of `range` touching `paths`. */
async function xRfcTrailers(
  repoRoot: string,
  range: string,
  paths: string[],
  io: WorkspaceIO,
): Promise<string[]> {
  const args = ["log", "--format=%H%x1f%(trailers:key=X-RFC,valueonly,separator=%x20)%x1e", range];
  if (paths.length > 0) args.push("--", ...paths);
  const result = await git(repoRoot, io, args);
  if (result.exitCode !== 0) return [];
  // RFC-0088: a commit undone by a verified git revert in the range carries
  // no release fact — its trailer does not count.
  const reverts = await analyzeReverts(async (a) => {
    const r = await git(repoRoot, io, a);
    return r.exitCode === 0 ? r.stdout : null;
  }, range);
  const ids = new Set<string>();
  for (const record of result.stdout.split("\x1e")) {
    const [sha = "", trailers = ""] = record.trim().split("\x1f");
    if (reverts.cleared.has(sha.trim())) continue;
    for (const token of trailers.split(/[\s]+/)) {
      if (/^RFC-\d+$/i.test(token)) ids.add(token.toUpperCase());
    }
  }
  return [...ids].sort();
}

const REPO_RELEASE_LINE: ReleaseLine = {
  id: "repo",
  tagPrefix: "v",
  versionFile: "package.json",
  paths: [],
};

interface RfcBumpResolution {
  id: string;
  /** Raw frontmatter versionBump string (null when absent/unreadable). */
  versionBump: string | null;
  /** The validated bump when versionBump is patch/minor/major. */
  bump: ReleaseLevel | null;
  /** Explicit package impacts; null when absent or not a list. */
  packagesImpacted: string[] | null;
}

/** Read one RFC through the canonical reader and resolve its declared bump. */
async function resolveRfcBump(
  rfcDirPath: string,
  rfcFiles: string[],
  id: string,
  diagnostics: Diagnostic[],
  reference = "X-RFC trailer",
): Promise<RfcBumpResolution> {
  const fileName = rfcFiles.find((f) => rfcFileMatchesId(f, id));
  if (fileName === undefined) {
    diagnostics.push({
      ruleId: "FLOW-VER-03",
      severity: "warning",
      message: `${reference} names ${id} but no RFC file under ${RFC_DIR} matches — counted as patch`,
    });
    return { id, versionBump: null, bump: null, packagesImpacted: null };
  }
  const parsed = await readAndParseRfc(rfcDirPath, fileName);
  // The filename match is a prefix heuristic — a trailer like RFC-148
  // would otherwise bind rfc-1488-*'s bump. The frontmatter id is
  // authoritative; a mismatch counts as missing.
  const frontmatterId =
    parsed && "parsed" in parsed
      ? String(parsed.parsed.frontmatter["id"] ?? "")
          .trim()
          .toUpperCase()
      : "";
  if (!parsed || !("parsed" in parsed) || frontmatterId !== id) {
    diagnostics.push({
      ruleId: "FLOW-VER-03",
      severity: "warning",
      message: `could not read ${id} (${fileName}) — counted as patch`,
    });
    return { id, versionBump: null, bump: null, packagesImpacted: null };
  }
  const raw = parsed.parsed.frontmatter["versionBump"];
  const bump = typeof raw === "string" && VALID_BUMPS.has(raw) ? (raw as ReleaseLevel) : null;
  const rawImpacts = parsed.parsed.frontmatter["packagesImpacted"];
  const packagesImpacted = Array.isArray(rawImpacts)
    ? rawImpacts
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.replace(/^packages\//, "").replace(/^@[^/]+\//, ""))
    : null;
  return {
    id,
    versionBump: typeof raw === "string" ? raw : null,
    bump,
    packagesImpacted,
  };
}

/** Count commits in `range` touching `paths`; repo-shaped read failures stay fail-closed. */
async function countCommitsTouching(
  repoRoot: string,
  range: string,
  paths: string[],
  io: WorkspaceIO,
): Promise<number> {
  const args = ["rev-list", "--count", range];
  if (paths.length > 0) args.push("--", ...paths);
  const result = await git(repoRoot, io, args);
  if (result.exitCode !== 0) {
    if (repoShaped(repoRoot)) {
      throw new Error(`countCommitsTouching: rev-list failed (${result.exitCode}): ${result.stderr.trim()}`);
    }
    return 0;
  }
  const count = Number.parseInt(result.stdout.trim(), 10);
  return Number.isFinite(count) ? count : 0;
}

/** Commits in `range`, oldest first, so repo-release tags replay in consumption order. */
async function orderedRangeCommits(
  repoRoot: string,
  range: string,
  io: WorkspaceIO,
): Promise<string[]> {
  const result = await git(repoRoot, io, ["rev-list", "--reverse", range]);
  if (result.exitCode !== 0) {
    if (repoShaped(repoRoot)) {
      throw new Error(`orderedRangeCommits: rev-list failed (${result.exitCode}): ${result.stderr.trim()}`);
    }
    return [];
  }
  return result.stdout.split("\n").filter((line) => line.trim().length > 0);
}

/** RFC ids declared by one forge/release-tag@1 annotation body. */
async function releaseTagRfcIds(
  repoRoot: string,
  tag: string,
  io: WorkspaceIO,
): Promise<string[]> {
  const result = await git(repoRoot, io, ["tag", "-l", "--format=%(contents)", tag]);
  if (result.exitCode !== 0) return [];
  const body = result.stdout;
  const yamlStart = body.indexOf("\n\n");
  const yamlText = yamlStart === -1 ? body : body.slice(yamlStart + 2);
  let parsed: unknown;
  try {
    parsed = parseYaml(yamlText);
  } catch {
    return [];
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const rfcs = (parsed as Record<string, unknown>)["rfcs"];
  if (!Array.isArray(rfcs)) return [];
  const ids = new Set<string>();
  for (const entry of rfcs) {
    if (typeof entry === "string" && /^RFC-\d+$/i.test(entry)) ids.add(entry.toUpperCase());
  }
  return [...ids].sort();
}

/**
 * RFC ids whose signals a repo-line release consumed inside this package
 * line's pending window. Replay repo tags oldest-first: whenever package-path
 * commits not yet consumed by an earlier repo tag reach the tag's target,
 * that release absorbed this line's work and its annotation becomes evidence.
 */
async function repoWindowInheritedRfcIds(
  line: ReleaseLine,
  since: string,
  io: WorkspaceIO,
  repoRoot: string,
  ref: string,
): Promise<string[]> {
  if (line.id === "repo" || line.paths.length === 0) return [];
  const repoTags = await listLineTags(repoRoot, REPO_RELEASE_LINE, io, ref);
  if (repoTags.reachable.length === 0) return [];

  const tagsByTarget = new Map<string, string[]>();
  for (const tag of repoTags.reachable) {
    const targetResult = await git(repoRoot, io, ["rev-parse", "--verify", "-q", `${tag}^{}`]);
    if (targetResult.exitCode !== 0) continue;
    const target = targetResult.stdout.trim();
    const group = tagsByTarget.get(target) ?? [];
    group.push(tag);
    tagsByTarget.set(target, group);
  }
  if (tagsByTarget.size === 0) return [];

  const range = since === "" ? ref : `${since}..${ref}`;
  const ordered = await orderedRangeCommits(repoRoot, range, io);
  const inherited = new Set<string>();
  let cursor: string | null = since === "" ? null : since;
  for (const target of ordered) {
    const tagNames = tagsByTarget.get(target);
    if (tagNames === undefined) continue;
    const overlapRange = cursor === null ? target : `${cursor}..${target}`;
    const consumedPackageCommits = await countCommitsTouching(repoRoot, overlapRange, line.paths, io);
    if (consumedPackageCommits > 0) {
      for (const tag of tagNames) {
        for (const id of await releaseTagRfcIds(repoRoot, tag, io)) inherited.add(id);
      }
    }
    cursor = target;
  }
  return [...inherited].sort();
}

/**
 * Pending level of `line` over `since..HEAD` (`since` = "" → all of HEAD).
 * `lastVersion` (the line's last tag version) anchors `nextVersion`; null
 * keeps `nextVersion` null.
 */
export async function pendingLevel(
  line: ReleaseLine,
  since: string,
  io: WorkspaceIO,
  repoRoot: string,
  lastVersion: SemVer | null,
  ref = "HEAD",
): Promise<PendingLevel> {
  const range = since === "" ? ref : `${since}..${ref}`;
  const countArgs = ["rev-list", "--count", range];
  if (line.paths.length > 0) countArgs.push("--", ...line.paths);
  const count = await git(repoRoot, io, countArgs);
  // A failed count on a repo-shaped surface is unverifiable — `0`
  // fabricates level "none" and skips the whole pending bump (CX-r23-B,
  // isBare's repoShaped pattern). Non-repo workdirs keep the benign read.
  if (count.exitCode !== 0 && repoShaped(repoRoot)) {
    throw new Error(`pendingLevel: rev-list failed (${count.exitCode}): ${count.stderr.trim()}`);
  }
  const commitsSince = count.exitCode === 0 ? Number.parseInt(count.stdout.trim(), 10) : 0;

  const diagnostics: Diagnostic[] = [];
  const rfcs: PendingLevel["rfcs"] = [];
  let level: ReleaseLevel = Number.isFinite(commitsSince) && commitsSince > 0 ? "patch" : "none";

  if (commitsSince > 0) {
    const rfcDirPath = join(repoRoot, RFC_DIR);
    const rfcFiles = await listRfcFiles(rfcDirPath);
    const directIds = await xRfcTrailers(repoRoot, range, line.paths, io);
    const inheritedIds = await repoWindowInheritedRfcIds(line, since, io, repoRoot, ref);
    const directSet = new Set(directIds);
    const allIds = [...new Set([...directIds, ...inheritedIds])].sort();
    for (const id of allIds) {
      const inheritedOnly = !directSet.has(id);
      const resolution = await resolveRfcBump(
        rfcDirPath,
        rfcFiles,
        id,
        diagnostics,
        inheritedOnly ? "repo release annotation" : "X-RFC trailer",
      );
      // An inherited repo-window annotation is weaker evidence than a direct
      // trailer on the line's own commit. Trust an explicit non-empty
      // packagesImpacted list when it says the RFC belongs to another line;
      // an empty/absent list stays inheritable because the package-line
      // commits were observably consumed in that repo release window.
      const explicitlyOtherLine =
        resolution.packagesImpacted !== null &&
        resolution.packagesImpacted.length > 0 &&
        !resolution.packagesImpacted.includes(line.id);
      if (inheritedOnly && explicitlyOtherLine) continue;
      if (resolution.bump !== null) level = maxLevel(level, resolution.bump);
      rfcs.push({ id, versionBump: resolution.versionBump });
    }
  }

  const nextVersion =
    level !== "none" && lastVersion !== null
      ? formatVersion(bumpVersion(lastVersion, level as Exclude<ReleaseLevel, "none">))
      : null;

  return {
    line: line.id,
    level,
    rfcs,
    nextVersion,
    commitsSince: Number.isFinite(commitsSince) ? commitsSince : 0,
    diagnostics,
  };
}
