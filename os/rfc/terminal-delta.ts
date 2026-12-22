/*
<MODULE_CONTRACT>
<purpose>RFC-0088 shared terminal-RFC delta primitives — verified git-revert
pairs, the evidence-path collector, terminal evidence removals (V-59), the
integration content-validation target set (changed RFCs plus evidence
dependents of deleted paths) and effective `replaces:` criteria. One
implementation serves rfc.validate, the integration preflight, the dry-run, the
FLOW-INT-22 classifier and the X-RFC trailer readers.</purpose>
<non-goals>
  <item>No verdict about review freshness — review-evidence-gate.ts owns it.</item>
  <item>No relaxation of RFC-0031 lifecycle classes; a revert clears only when it is the exact inverse.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0088 review r2 F-10/F-11: dependents match emptied evidence directories; fork point accepts SHA-256 names</item>
  <item>RFC-0088 review r1 F-1: V-59 removal is judged against merge-base(base, head)</item>
  <item>RFC-0088: verified revert pairs, evidence collector, terminal evidence removals, content-validation targets, effective replacements</item>
</CHANGE_SUMMARY>
*/

import { parseRfcFile } from "./frontmatter-io.ts";

/** Minimal git port: stdout on exit 0, null on any failure. */
export type GitRun = (args: string[]) => Promise<string | null>;

/** A git port with an optional batched object read (OriginGit satisfies it). */
export interface GitPort {
  run(args: string[]): Promise<string | null>;
  showMany?(specs: string[]): Promise<(string | null)[] | null>;
}

/** Batched `git show <spec>` with a sequential fallback. */
export async function showAll(port: GitPort, specs: string[]): Promise<(string | null)[]> {
  if (specs.length === 0) return [];
  const batched = port.showMany !== undefined ? await port.showMany(specs) : null;
  if (batched !== null && batched.length === specs.length) return batched;
  const out: (string | null)[] = [];
  for (const spec of specs) out.push(await port.run(["show", spec]));
  return out;
}

function asPort(run: GitRun | GitPort): GitPort {
  return typeof run === "function" ? { run } : run;
}

const TERMINAL = new Set(["implemented", "rejected", "superseded"]);
const RFC_PATH = /^docs\/rfcs\/(?:archive\/(?:implemented|rejected|superseded)\/)?rfc-(\d{4})-[^/]+\.md$/;
const REVERT_LINE = /This reverts commit ([0-9a-f]{40})\./;

export function rfcIdOfPath(path: string): string | null {
  const m = RFC_PATH.exec(path);
  if (m === null || m[1] === "0000") return null;
  return `RFC-${m[1]}`;
}

// ─── Verified reverts ────────────────────────────────────────────────────────

export interface RevertPair {
  /** The commit whose patch is undone. */
  reverted: string;
  /** The `git revert` commit. */
  revert: string;
}

export interface RevertAnalysis {
  /** Exact-inverse pairs whose revert is not itself undone by a later verified revert. */
  pairs: RevertPair[];
  /** Every commit in a standing pair — reverted commits and their reverts. */
  cleared: Set<string>;
  /** Commits that claim to revert a commit in range but are not its exact inverse. */
  inexact: RevertPair[];
  unverifiable: boolean;
}

/**
 * Verified reverts inside `range` (RFC-0088): a later commit R carries git's
 * revert line naming the full sha of C, and `git diff R R^` is byte-identical
 * to `git diff C^ C`. A revert of a revert re-arms the original commit.
 */
export async function analyzeReverts(run: GitRun, range: string): Promise<RevertAnalysis> {
  const raw = await run(["log", "--reverse", "--format=%H%x1f%B%x1e", range]);
  if (raw === null) return { pairs: [], cleared: new Set(), inexact: [], unverifiable: true };
  const order: string[] = [];
  const bodies = new Map<string, string>();
  for (const record of raw.split("\x1e")) {
    const trimmed = record.replace(/^\s+/, "");
    if (trimmed === "") continue;
    const sep = trimmed.indexOf("\x1f");
    if (sep < 0) continue;
    const sha = trimmed.slice(0, sep).trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) continue;
    order.push(sha);
    bodies.set(sha, trimmed.slice(sep + 1));
  }
  const position = new Map(order.map((sha, i) => [sha, i]));
  const candidates: RevertPair[] = [];
  const inexact: RevertPair[] = [];
  let unverifiable = false;
  for (const revert of order) {
    const m = REVERT_LINE.exec(bodies.get(revert) ?? "");
    if (m === null) continue;
    const reverted = m[1]!;
    const at = position.get(reverted);
    if (at === undefined || at >= position.get(revert)!) continue;
    const forward = await run(["diff", "--binary", "--full-index", `${reverted}^`, reverted]);
    const backward = await run(["diff", "--binary", "--full-index", revert, `${revert}^`]);
    if (forward === null || backward === null) {
      unverifiable = true;
      continue;
    }
    if (forward === backward && forward !== "") candidates.push({ reverted, revert });
    else inexact.push({ reverted, revert });
  }
  const revertsOf = new Map<string, string[]>();
  for (const pair of candidates) {
    const list = revertsOf.get(pair.reverted) ?? [];
    list.push(pair.revert);
    revertsOf.set(pair.reverted, list);
  }
  const memo = new Map<string, boolean>();
  const isUndone = (sha: string): boolean => {
    const known = memo.get(sha);
    if (known !== undefined) return known;
    memo.set(sha, false);
    const undone = (revertsOf.get(sha) ?? []).some((revert) => !isUndone(revert));
    memo.set(sha, undone);
    return undone;
  };
  const pairs = candidates.filter((pair) => !isUndone(pair.revert));
  const cleared = new Set<string>();
  for (const pair of pairs) {
    if (!isUndone(pair.reverted)) continue;
    cleared.add(pair.reverted);
    cleared.add(pair.revert);
  }
  return { pairs: pairs.filter((pair) => cleared.has(pair.reverted)), cleared, inexact, unverifiable };
}

// ─── Evidence paths ──────────────────────────────────────────────────────────

export interface RfcEvidencePath {
  criterion: string;
  path: string;
  source: "annotation" | "probe";
}

/**
 * Every file an RFC names as acceptance evidence: `test:` and `<path>:<line>`
 * annotations on checked criteria, and `file:`/`path:` of frontmatter probes.
 */
export function collectRfcEvidencePaths(content: string): RfcEvidencePath[] {
  let parsed: ReturnType<typeof parseRfcFile>;
  try {
    parsed = parseRfcFile(content);
  } catch {
    return [];
  }
  const out: RfcEvidencePath[] = [];
  const seen = new Set<string>();
  const add = (criterion: string, path: string, source: RfcEvidencePath["source"]): void => {
    const clean = path.trim();
    if (clean === "" || /[*?[\]{}]/.test(clean) || clean.startsWith("/")) return;
    const key = `${criterion}\0${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ criterion, path: clean, source });
  };
  const acceptance = parsed.frontmatter["acceptance"];
  if (Array.isArray(acceptance)) {
    for (const entry of acceptance) {
      if (entry === null || typeof entry !== "object") continue;
      const probe = entry as Record<string, unknown>;
      const criterion = typeof probe["criterion"] === "string" ? probe["criterion"] : "";
      if (criterion === "") continue;
      if (probe["probe"] === "test" && typeof probe["file"] === "string") add(criterion, probe["file"], "probe");
      if ((probe["probe"] === "file-exists" || probe["probe"] === "file-contains") && typeof probe["path"] === "string") {
        add(criterion, probe["path"], "probe");
      }
    }
  }
  for (const line of parsed.body.split("\n")) {
    const head = /^- \[x\]\s*(AC-\d+)\b/i.exec(line);
    if (head === null) continue;
    const evidence = [...line.matchAll(/\(evidence:\s*(.+?)\)/g)].at(-1)?.[1]?.trim();
    if (evidence === undefined) continue;
    const criterion = head[1]!.toUpperCase();
    if (evidence.startsWith("test:")) add(criterion, evidence.slice("test:".length), "annotation");
    else if (/^[^:\s]+:\d+$/.test(evidence)) add(criterion, evidence.slice(0, evidence.lastIndexOf(":")), "annotation");
  }
  return out;
}

// ─── Effective replacements ─────────────────────────────────────────────────

export interface Replacement {
  /** `RFC-NNNN/AC-N` — the replaced criterion. */
  criterion: string;
  /** The replacing RFC id. */
  replacingRfc: string;
  /** `RFC-NNNN/AC-M` or `RFC-NNNN/none`. */
  replacedBy: string;
  reason: string;
}

export interface ReplacesEntry {
  criterion: string;
  by: string;
  reason: string;
}

/** Raw `replaces:` entries of one frontmatter (shape-tolerant; V-61 judges shape). */
export function replacesEntries(frontmatter: Record<string, unknown>): ReplacesEntry[] {
  const raw = frontmatter["replaces"];
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    const record = entry !== null && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    return {
      criterion: typeof record["criterion"] === "string" ? record["criterion"].trim() : "",
      by: typeof record["by"] === "string" ? record["by"].trim() : "",
      reason: typeof record["reason"] === "string" ? record["reason"].trim() : "",
    };
  });
}

/**
 * Replacements in effect: declared by an `accepted` or `implemented` RFC whose
 * `amends` names the target. Keyed by the replaced `RFC-NNNN/AC-N`.
 */
export function effectiveReplacements(
  corpus: Iterable<{ frontmatter: Record<string, unknown> }>,
): Map<string, Replacement> {
  const out = new Map<string, Replacement>();
  for (const entry of corpus) {
    const fm = entry.frontmatter;
    const status = String(fm["status"] ?? "");
    if (status !== "accepted" && status !== "implemented") continue;
    const replacingRfc = String(fm["id"] ?? "");
    const amends = Array.isArray(fm["amends"]) ? (fm["amends"] as unknown[]).map(String) : [];
    for (const item of replacesEntries(fm)) {
      const m = /^(RFC-\d{4})\/(AC-\d+)$/.exec(item.criterion);
      if (m === null || !amends.includes(m[1]!)) continue;
      if (item.reason === "" || !/^(AC-\d+|none)$/.test(item.by)) continue;
      if (out.has(item.criterion)) continue;
      out.set(item.criterion, {
        criterion: item.criterion,
        replacingRfc,
        replacedBy: `${replacingRfc}/${item.by}`,
        reason: item.reason,
      });
    }
  }
  return out;
}

// ─── Terminal evidence removals (V-59) ───────────────────────────────────────

export interface TerminalEvidenceFinding {
  rfcId: string;
  rfcPath: string;
  criterion: string;
  path: string;
  /** removed: existed at base, gone at head; dangling: already absent at base. */
  kind: "removed" | "dangling";
  /** First commit in base..head that deleted the path (removed only). */
  commit?: string;
}

function rfcIdsIn(paths: Iterable<string>): Set<string> {
  const ids = new Set<string>();
  for (const p of paths) {
    const id = rfcIdOfPath(p);
    if (id !== null) ids.add(id);
  }
  return ids;
}

/**
 * An RFC artifact path that no longer exists because the RFC moved (archive
 * relocation) is not removed evidence: the RFC still exists under its id.
 */
function relocatedRfcArtifact(path: string, headRfcIds: ReadonlySet<string>): boolean {
  const id = rfcIdOfPath(path);
  return id !== null && headRfcIds.has(id);
}

/** File or directory (trailing slash, or any path below it) present in the tree. */
function inTree(tree: ReadonlySet<string>, path: string): boolean {
  if (tree.has(path)) return true;
  const dir = path.endsWith("/") ? path : `${path}/`;
  for (const p of tree) if (p.startsWith(dir)) return true;
  return false;
}

/** merge-base(base, head) as a full object name (SHA-1 or SHA-256), or null. */
export async function forkPoint(run: GitRun, base: string, head: string): Promise<string | null> {
  const fork = (await run(["merge-base", base, head]))?.trim() ?? "";
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(fork) ? fork : null;
}

/** The RFC document of `rfcId` in a docs/rfcs listing — never a verification envelope. */
export function locateRfcDocument(listing: readonly string[], rfcId: string): string | null {
  return listing.find((p) => p.endsWith(".md") && !p.startsWith("docs/rfcs/verification/") && rfcIdOfPath(p) === rfcId) ?? null;
}

async function treePaths(run: GitRun, ref: string): Promise<Set<string> | null> {
  const listing = await run(["ls-tree", "-r", "--name-only", "-z", ref]);
  if (listing === null) return null;
  return new Set(listing.split("\0").filter((p) => p !== ""));
}

/**
 * V-59 evidence: every path named as evidence by an RFC terminal at `base`
 * that the branch removes — present at merge-base(base, head), absent at
 * head — or that was already missing at both the fork point and the base.
 */
export async function terminalEvidenceFindings(
  git: GitRun | GitPort,
  base: string,
  head: string,
): Promise<{ findings: TerminalEvidenceFinding[]; unverifiable: boolean }> {
  const port = asPort(git);
  const run = (args: string[]) => port.run(args);
  // Removal is judged against the fork point: a path develop added after the
  // branch forked is absent at HEAD only because the branch is not rebased —
  // the rebase brings it, so it is no branch removal (review F-1).
  const fork = await forkPoint(run, base, head);
  if (fork === null) return { findings: [], unverifiable: true };
  const baseTree = await treePaths(run, base);
  const forkTree = await treePaths(run, fork);
  const headTree = await treePaths(run, head);
  if (baseTree === null || forkTree === null || headTree === null) return { findings: [], unverifiable: true };
  const findings: TerminalEvidenceFinding[] = [];
  let unverifiable = false;
  const seenIds = new Set<string>();
  const headRfcIds = rfcIdsIn(headTree);
  const rfcPaths: Array<{ rfcId: string; rfcPath: string }> = [];
  for (const rfcPath of [...baseTree].filter((p) => p.startsWith("docs/rfcs/")).sort()) {
    const rfcId = rfcIdOfPath(rfcPath);
    if (rfcId === null || seenIds.has(rfcId)) continue;
    seenIds.add(rfcId);
    rfcPaths.push({ rfcId, rfcPath });
  }
  const contents = await showAll(port, rfcPaths.map((entry) => `${base}:${entry.rfcPath}`));
  for (const [index, { rfcId, rfcPath }] of rfcPaths.entries()) {
    const content = contents[index] ?? null;
    if (content === null) {
      unverifiable = true;
      continue;
    }
    let status = "";
    try {
      status = String(parseRfcFile(content).frontmatter["status"] ?? "");
    } catch {
      continue;
    }
    if (!TERMINAL.has(status)) continue;
    for (const evidence of collectRfcEvidencePaths(content)) {
      if (inTree(headTree, evidence.path)) continue;
      if (relocatedRfcArtifact(evidence.path, headRfcIds)) continue;
      if (!inTree(forkTree, evidence.path)) {
        // Added on develop after the fork: the rebase restores it.
        if (inTree(baseTree, evidence.path)) continue;
        findings.push({ rfcId, rfcPath, criterion: evidence.criterion, path: evidence.path, kind: "dangling" });
        continue;
      }
      const log = await run(["log", "--reverse", "--format=%H", "--no-renames", "--diff-filter=D", `${fork}..${head}`, "--", evidence.path]);
      const commit = log?.split("\n").map((l) => l.trim()).find(Boolean);
      findings.push({
        rfcId,
        rfcPath,
        criterion: evidence.criterion,
        path: evidence.path,
        kind: "removed",
        ...(commit !== undefined ? { commit } : {}),
      });
    }
  }
  return { findings, unverifiable };
}

// ─── Content-validation targets (FLOW-INT-13) ───────────────────────────────

export interface EvidenceDependent {
  rfcId: string;
  deletedPath: string;
}

export interface ContentValidationTargets {
  ids: string[];
  changedIds: string[];
  dependents: EvidenceDependent[];
  unverifiable: boolean;
}

/**
 * RFC-0088: the RFCs the integration preflight validates — RFCs whose files
 * the branch changed (deletions excluded) plus every RFC whose evidence names
 * a path the branch deletes or renames away. `base...head` merge-base
 * semantics, matching the preflight's existing diff.
 */
export async function contentValidationTargets(
  git: GitRun | GitPort,
  base: string,
  head: string,
): Promise<ContentValidationTargets> {
  const port = asPort(git);
  const run = (args: string[]) => port.run(args);
  const raw = await run(["diff", "--name-status", "--no-renames", "-z", `${base}...${head}`]);
  if (raw === null) return { ids: [], changedIds: [], dependents: [], unverifiable: true };
  const parts = raw.split("\0").filter((p) => p !== "");
  const changed = new Set<string>();
  const deleted = new Set<string>();
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i]!;
    const path = parts[i + 1]!;
    if (status.startsWith("D")) {
      deleted.add(path);
      continue;
    }
    const id = rfcIdOfPath(path);
    if (id !== null) changed.add(id);
  }
  const dependents: EvidenceDependent[] = [];
  let unverifiable = false;
  if (deleted.size > 0) {
    const listing = await run(["ls-tree", "-r", "--name-only", "-z", head, "--", "docs/rfcs"]);
    if (listing === null) unverifiable = true;
    const rfcPaths = (listing ?? "").split("\0").filter((p) => p !== "").sort();
    const headRfcIds = rfcIdsIn(rfcPaths);
    for (const p of [...deleted]) if (relocatedRfcArtifact(p, headRfcIds)) deleted.delete(p);
    const candidates = deleted.size === 0 ? [] : rfcPaths.filter((p) => rfcIdOfPath(p) !== null);
    const contents = await showAll(port, candidates.map((p) => `${head}:${p}`));
    for (const [index, rfcPath] of candidates.entries()) {
      const rfcId = rfcIdOfPath(rfcPath)!;
      const content = contents[index] ?? null;
      if (content === null) {
        unverifiable = true;
        continue;
      }
      // Same path semantics as V-59: a file evidence path, or a directory the
      // branch empties completely (review r2 F-10).
      let hit = collectRfcEvidencePaths(content).find((evidence) => deleted.has(evidence.path));
      if (hit === undefined) {
        for (const evidence of collectRfcEvidencePaths(content)) {
          const dir = evidence.path.endsWith("/") ? evidence.path : `${evidence.path}/`;
          if (![...deleted].some((d) => d.startsWith(dir))) continue;
          const remaining = await run(["ls-tree", "-r", "--name-only", head, "--", dir]);
          if (remaining === null) {
            unverifiable = true;
            continue;
          }
          if (remaining.trim() === "") {
            hit = evidence;
            break;
          }
        }
      }
      if (hit !== undefined) dependents.push({ rfcId, deletedPath: hit.path });
    }
  }
  // Diff order is kept: the preflight validates (and refuses) in branch order.
  const changedIds = [...changed];
  const ids = [...new Set([...changedIds, ...dependents.map((d) => d.rfcId)])];
  return { ids, changedIds, dependents, unverifiable };
}
