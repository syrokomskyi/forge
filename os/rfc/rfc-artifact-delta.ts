/*
<MODULE_CONTRACT>
<purpose>RFC-0031 shared RFC artifact delta classification — recognizes closed
terminal lifecycle bookkeeping shapes per commit and fails terminal semantic or
unprovable mutation closed before independent-review freshness is consulted.</purpose>
<non-goals>
  <item>No independent-review verdict judgment — callers own evidence selection and freshness evaluation.</item>
  <item>No authorization judgment — rfc.validate and the human lifecycle remain authoritative.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0031: initial terminal lifecycle artifact-delta classifier</item>
  <item>RFC-0031: dependency-injected runtime classifier wiring</item>
  <item>RFC-0088: terminal-reverted class for violations cleared by a verified git revert</item>
</CHANGE_SUMMARY>
*/

import { parseRfcFile } from "./frontmatter-io.ts";
import { rfcCertificationMutationOnly } from "./handlers/implement-stamp-deviations.ts";
import type { OriginGit } from "./verification-origin.ts";

export type RfcArtifactDeltaClass =
  | "terminal-archive-relocation"
  | "governance-backreference"
  | "lifecycle-closure"
  | "implementation-certification"
  | "implementation-relevant"
  | "terminal-semantic"
  | "terminal-reverted"
  | "unclassified";

export interface RfcArtifactDeltaVerdict {
  rfcId: string;
  commit: string;
  paths: string[];
  class: RfcArtifactDeltaClass;
  terminalInBase: boolean;
  blocking: boolean;
  reason?: string;
  /** RFC-0088: the verified revert pair that cleared a terminal violation. */
  revertPair?: { reverted: string; revert: string };
}

export interface RfcArtifactDeltaInput {
  rfcId: string;
  commit: string;
  terminalInBase: boolean;
  beforePath: string | null;
  afterPath: string | null;
  beforeContent: string | null;
  afterContent: string | null;
  paths: string[];
}

const TERMINAL = new Set(["implemented", "rejected", "superseded"]);
const RFC_ID = /^RFC-\d{4}$/;
const RFC_PATH = /^docs\/rfcs\/(?:archive\/(implemented|rejected|superseded)\/)?rfc-(\d{4})-([^/]+\.md)$/;

export function rfcArtifactPathId(path: string): string | null {
  const match = RFC_PATH.exec(path);
  return match === null ? null : `RFC-${match[2]}`;
}

function archiveStatus(path: string): string | null {
  return RFC_PATH.exec(path)?.[1] ?? null;
}

function basename(path: string): string {
  return path.split("/").pop() ?? path;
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

function frontmatterWithout(source: Record<string, unknown>, keys: ReadonlySet<string>): string {
  return canonicalJson(Object.fromEntries(Object.entries(source).filter(([key]) => !keys.has(key))));
}

function validDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function dateNotEarlier(after: unknown, before: unknown): boolean {
  if (!validDate(after)) return false;
  return !validDate(before) || after >= before;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function appendedIds(before: unknown, after: unknown): boolean {
  const a = stringList(before);
  const b = stringList(after);
  if (b.length <= a.length) return false;
  if (!a.every((entry, index) => b[index] === entry)) return false;
  const added = b.slice(a.length);
  return added.every((entry) => RFC_ID.test(entry)) && new Set(b).size === b.length;
}

function reviewersClosureOnly(before: unknown, after: unknown): boolean {
  const a = stringList(before);
  const b = stringList(after);
  if (b.length < a.length) return false;
  if (!a.every((entry, index) => b[index] === entry)) return false;
  return b.slice(a.length).every((entry) => entry.startsWith("human:"));
}

interface ParsedBlob {
  frontmatter: Record<string, unknown>;
  body: string;
  status: string;
}

function parseBlob(content: string): ParsedBlob | null {
  try {
    const parsed = parseRfcFile(content);
    const status = parsed.frontmatter["status"];
    if (typeof status !== "string") return null;
    return { frontmatter: parsed.frontmatter, body: parsed.body, status };
  } catch {
    return null;
  }
}

function governanceBackreference(before: ParsedBlob, after: ParsedBlob): boolean {
  if (before.body !== after.body) return false;
  const volatile = new Set(["amendedBy", "updatedAt"]);
  if (frontmatterWithout(before.frontmatter, volatile) !== frontmatterWithout(after.frontmatter, volatile)) return false;
  if (!appendedIds(before.frontmatter["amendedBy"], after.frontmatter["amendedBy"])) return false;
  return dateNotEarlier(after.frontmatter["updatedAt"], before.frontmatter["updatedAt"]);
}

function lifecycleClosure(before: ParsedBlob, after: ParsedBlob): boolean {
  if (before.body !== after.body) return false;
  if (before.status !== "implemented" || after.status !== "superseded") return false;
  const volatile = new Set(["status", "closedAt", "updatedAt", "reviewers", "supersededBy"]);
  if (frontmatterWithout(before.frontmatter, volatile) !== frontmatterWithout(after.frontmatter, volatile)) return false;
  if (!validDate(after.frontmatter["closedAt"])) return false;
  if (!dateNotEarlier(after.frontmatter["updatedAt"], before.frontmatter["updatedAt"])) return false;
  const supersededBy = after.frontmatter["supersededBy"];
  if (typeof supersededBy !== "string" || !RFC_ID.test(supersededBy)) return false;
  return reviewersClosureOnly(before.frontmatter["reviewers"], after.frontmatter["reviewers"]);
}

function lifecycleOnlyMutation(before: ParsedBlob, after: ParsedBlob): boolean {
  return governanceBackreference(before, after) || lifecycleClosure(before, after);
}

function verdict(input: RfcArtifactDeltaInput, cls: RfcArtifactDeltaClass, reason?: string): RfcArtifactDeltaVerdict {
  return {
    rfcId: input.rfcId,
    commit: input.commit,
    paths: input.paths,
    class: cls,
    terminalInBase: input.terminalInBase,
    blocking: input.terminalInBase && (cls === "terminal-semantic" || cls === "unclassified"),
    ...(reason === undefined ? {} : { reason }),
  };
}

/**
 * Classify one RFC's artifact delta inside one commit. The input is deliberately
 * small and git-free so the precedence rules are testable without shelling out.
 */
export function classifyRfcArtifactDelta(input: RfcArtifactDeltaInput): RfcArtifactDeltaVerdict {
  if (input.beforeContent === null && input.afterContent === null) {
    return verdict(input, "unclassified", "no before or after blob evidence");
  }
  if (input.beforeContent !== null && input.afterContent !== null) {
    const before = parseBlob(input.beforeContent);
    const after = parseBlob(input.afterContent);
    if (before === null || after === null) return verdict(input, "unclassified", "unparseable RFC frontmatter");

    if (input.beforePath !== null && input.afterPath !== null && input.beforePath !== input.afterPath) {
      const targetStatus = archiveStatus(input.afterPath);
      const correctTarget =
        targetStatus !== null &&
        TERMINAL.has(targetStatus) &&
        targetStatus === after.status &&
        TERMINAL.has(after.status) &&
        basename(input.beforePath) === basename(input.afterPath);
      if (!correctTarget) {
        return verdict(input, input.terminalInBase ? "terminal-semantic" : "implementation-relevant", "not a terminal archive relocation");
      }
      const relocatedLifecycleOnly =
        input.beforeContent === input.afterContent || lifecycleOnlyMutation(before, after);
      return verdict(
        input,
        relocatedLifecycleOnly ? "terminal-archive-relocation" : (input.terminalInBase ? "terminal-semantic" : "implementation-relevant"),
        relocatedLifecycleOnly ? undefined : "relocation carries semantic mutation",
      );
    }

    if (rfcCertificationMutationOnly(input.beforeContent, input.afterContent)) {
      return verdict(input, "implementation-certification");
    }
    if (input.terminalInBase) {
      if (lifecycleClosure(before, after)) return verdict(input, "lifecycle-closure");
      if (governanceBackreference(before, after)) return verdict(input, "governance-backreference");
      if (input.beforeContent === input.afterContent) return verdict(input, "governance-backreference", "byte-identical artifact");
      return verdict(input, "terminal-semantic", "terminal RFC mutation outside lifecycle bookkeeping");
    }
    return verdict(input, "implementation-relevant");
  }

  if (input.terminalInBase) {
    return verdict(input, "terminal-semantic", "terminal RFC artifact added, deleted, or moved without a recognized pair");
  }
  return verdict(input, "implementation-relevant", "nonterminal RFC artifact topology changed");
}

interface NameStatusEntry {
  status: string;
  path: string;
  oldPath?: string;
}

function parseNameStatusZ(raw: string): NameStatusEntry[] {
  const parts = raw.split("\0").filter((part) => part !== "");
  const entries: NameStatusEntry[] = [];
  for (let i = 0; i < parts.length;) {
    const status = parts[i++]!;
    if (/^[RC]/.test(status)) {
      const oldPath = parts[i++];
      const path = parts[i++];
      if (oldPath !== undefined && path !== undefined) entries.push({ status, path, oldPath });
    } else {
      const path = parts[i++];
      if (path !== undefined) entries.push({ status, path });
    }
  }
  return entries;
}

async function baseTerminalStatuses(git: OriginGit, base: string): Promise<Map<string, boolean> | null> {
  const listing = await git.run(["ls-tree", "-r", "--name-only", base, "--", "docs/rfcs"]);
  if (listing === null) return null;
  const statuses = new Map<string, boolean>();
  const firstPaths: Array<{ rfcId: string; path: string }> = [];
  const seen = new Set<string>();
  for (const path of listing.split("\n").map((line) => line.trim()).filter(Boolean)) {
    const rfcId = rfcArtifactPathId(path);
    if (rfcId === null || seen.has(rfcId)) continue;
    seen.add(rfcId);
    firstPaths.push({ rfcId, path });
  }
  // RFC-0088: one batched cat-file read instead of a spawn per RFC (rfc.validate
  // runs this scan on every branch-delta validation).
  const specs = firstPaths.map((entry) => `${base}:${entry.path}`);
  const batched = git.showMany !== undefined && specs.length > 0 ? await git.showMany(specs) : null;
  for (const [index, { rfcId, path }] of firstPaths.entries()) {
    const content = batched !== null && batched.length === specs.length
      ? batched[index] ?? null
      : await git.run(["show", `${base}:${path}`]);
    const parsed = content === null ? null : parseBlob(content);
    statuses.set(rfcId, parsed !== null && TERMINAL.has(parsed.status));
  }
  return statuses;
}

/** Scan every commit in base..head and classify every RFC artifact delta. */
export async function scanRfcArtifactDeltas(
  git: OriginGit,
  base: string,
  head: string,
  classify: (input: RfcArtifactDeltaInput) => RfcArtifactDeltaVerdict,
): Promise<{ verdicts: RfcArtifactDeltaVerdict[]; unverifiable: boolean; terminalIds: string[] }> {
  const terminal = await baseTerminalStatuses(git, base);
  const commitsRaw = await git.run(["rev-list", "--reverse", `${base}..${head}`]);
  if (terminal === null || commitsRaw === null) return { verdicts: [], unverifiable: true, terminalIds: [] };
  const verdicts: RfcArtifactDeltaVerdict[] = [];
  let unverifiable = false;
  for (const commit of commitsRaw.split("\n").map((line) => line.trim()).filter(Boolean)) {
    const raw = await git.run(["diff", "--name-status", "--find-renames", "-z", `${commit}^`, commit]);
    if (raw === null) {
      unverifiable = true;
      continue;
    }
    const entries = parseNameStatusZ(raw)
      .flatMap((entry) => {
        const paths = [entry.oldPath, entry.path].filter((p): p is string => p !== undefined);
        const rfcId = paths.map(rfcArtifactPathId).find((id) => id !== null) ?? null;
        return rfcId === null ? [] : [{ ...entry, rfcId }];
      });
    const byRfc = new Map<string, typeof entries>();
    for (const entry of entries) {
      const list = byRfc.get(entry.rfcId) ?? [];
      list.push(entry);
      byRfc.set(entry.rfcId, list);
    }
    for (const [rfcId, group] of byRfc) {
      const modified = group.find((entry) => !/^[ADRC]/.test(entry.status) || entry.status.startsWith("M"));
      const renamed = group.find((entry) => entry.status.startsWith("R"));
      const added = group.find((entry) => entry.status.startsWith("A"));
      const deleted = group.find((entry) => entry.status.startsWith("D"));
      const beforePath = renamed?.oldPath ?? deleted?.path ?? modified?.path ?? null;
      const afterPath = renamed?.path ?? added?.path ?? modified?.path ?? null;
      if (group.length > 2 || (group.length === 2 && renamed === undefined && (added === undefined || deleted === undefined))) {
        verdicts.push({
          rfcId,
          commit,
          paths: group.flatMap((entry) => [entry.oldPath, entry.path].filter((p): p is string => p !== undefined)),
          class: "unclassified",
          terminalInBase: terminal.get(rfcId) === true,
          blocking: terminal.get(rfcId) === true,
          reason: "multiple unmatched RFC artifact deltas in one commit",
        });
        continue;
      }
      const beforeContent = beforePath === null ? null : await git.run(["show", `${commit}^:${beforePath}`]);
      const afterContent = afterPath === null ? null : await git.run(["show", `${commit}:${afterPath}`]);
      const paths = [...new Set(group.flatMap((entry) => [entry.oldPath, entry.path].filter((p): p is string => p !== undefined)))];
      verdicts.push(classify({
        rfcId,
        commit,
        terminalInBase: terminal.get(rfcId) === true,
        beforePath,
        afterPath,
        beforeContent,
        afterContent,
        paths,
      }));
    }
  }
  return { verdicts, unverifiable, terminalIds: [...terminal].filter(([, isTerminal]) => isTerminal).map(([id]) => id).sort() };
}
