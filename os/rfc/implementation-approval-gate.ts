/*
<MODULE_CONTRACT>
<purpose>Refuse integration of explicitly claimed implementations whose local
RFC or ADR has not been accepted. Read only the pinned committed candidate.</purpose>
<non-goals><item>No acceptance verification or review-evidence substitution.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0414: check implementation authorization before integration.</item></CHANGE_SUMMARY>
*/
import type { Diagnostic } from "../../src/types.ts";
import { parseRfcFile } from "./frontmatter-io.ts";
import { createOriginGit, type OriginGit } from "./verification-origin.ts";

const ids = (text: string): string[] => [...new Set(text.match(/\b(?:RFC|ADR)-\d{4}\b/g) ?? [])];

export async function evaluateImplementationApproval(input: {
  workspaceRoot: string; base: string; head: string; sessionBase?: string; git?: OriginGit;
}): Promise<Diagnostic[]> {
  const git = input.git ?? createOriginGit(input.workspaceRoot);
  const diagnostics: Diagnostic[] = [];
  const refuse = (message: string): void => { diagnostics.push({
    ruleId: "FLOW-INT-26", severity: "error", message,
    fixHint: "accept the local RFC/ADR through its decision process, or correct an inaccurate implementation claim; unreadable evidence must be repaired",
  }); };
  const head = await git.run(["rev-parse", "--verify", `${input.head}^{commit}`]);
  const base = await git.run(["rev-parse", "--verify", `${input.base}^{commit}`]);
  if (!head || !base || !/^[a-f0-9]{40,64}$/.test(head.trim()) || !/^[a-f0-9]{40,64}$/.test(base.trim())) {
    refuse("cannot resolve the implementation approval range"); return diagnostics;
  }
  let rangeBase = base.trim();
  let commits = await git.run(["rev-list", "--reverse", `${rangeBase}..${head.trim()}`]);
  if (commits === null) { refuse("cannot read the implementation approval range"); return diagnostics; }
  if (commits.trim() === "" && input.sessionBase && input.sessionBase !== head.trim()) {
    const originalBase = await git.run(["rev-parse", "--verify", `${input.sessionBase}^{commit}`]);
    if (!originalBase || !/^[a-f0-9]{40,64}$/.test(originalBase.trim())) {
      refuse("cannot resolve the original session range for an already-contained candidate"); return diagnostics;
    }
    rangeBase = originalBase.trim();
    commits = await git.run(["rev-list", "--reverse", `${rangeBase}..${head.trim()}`]);
    if (commits === null) { refuse("cannot read the original session range"); return diagnostics; }
  }
  const claims: Array<{commit: string; id: string}> = [];
  for (const commit of commits.trim().split("\n").filter(Boolean)) {
    if (!/^[a-f0-9]{40,64}$/.test(commit)) { refuse("invalid commit in implementation approval range"); return diagnostics; }
    const metadata = await git.run(["show", "-s", "--format=%s%x00%(trailers:key=Implements,valueonly)", commit]);
    if (metadata === null) { refuse(`cannot read implementation claims for ${commit}`); continue; }
    const [subject = "", trailers = ""] = metadata.split("\0");
    const subjectClaims = /^(?:implement(?:\([^)]*\))?:?|rfc:\s+implement)\s/i.test(subject) ? ids(subject) : [];
    const claimed = [...new Set([...subjectClaims, ...ids(trailers)])];
    if (!claimed.length) continue;
    const changed = await git.run(["show", "--format=", "--name-only", "--no-renames", "-z", "--root", "--diff-merges=first-parent", commit]);
    if (changed === null) { refuse(`cannot read implementation paths for ${commit}`); continue; }
    // RFC-0038 authoring-only exemption, independent of review freshness.
    if (!changed.split("\0").some((raw) => {
      const path = raw.replace(/^\n+/, "");
      return path !== "" && !/^(?:docs|\.agents|\.forge)\//.test(path) && !/\.md$/i.test(path);
    })) continue;
    for (const id of claimed) claims.push({commit, id});
  }
  if (!claims.length) return diagnostics;
  const listed = await git.run(["ls-tree", "-r", "--name-only", "-z", head.trim(), "--", "docs/rfcs", "docs/adrs"]);
  if (listed === null) { refuse("cannot resolve local RFC/ADR records"); return diagnostics; }
  const baseListed = await git.run(["ls-tree", "-r", "--name-only", "-z", base.trim(), "--", "docs/rfcs", "docs/adrs"]);
  if (baseListed === null) { refuse("cannot resolve baseline local RFC/ADR records"); return diagnostics; }
  const common = await git.run(["merge-base", base.trim(), head.trim()]);
  if (!common || !/^[a-f0-9]{40,64}$/.test(common.trim())) { refuse("cannot resolve approval ancestry"); return diagnostics; }
  const paths = listed.split("\0").filter(Boolean);
  const basePaths = baseListed.split("\0").filter(Boolean);
  // A local decision created and later deleted within this range is still
  // local. Endpoint-only lookup would let deletion turn it into an exempt
  // cross-product reference. Read the same pinned range used for the claims.
  const history = await git.run(["log", "--full-history", "--format=", "--name-only", "--no-renames", "-z", `${rangeBase}..${head.trim()}`, "--", "docs/rfcs", "docs/adrs"]);
  if (history === null) { refuse("cannot resolve historical local RFC/ADR records"); return diagnostics; }
  const historicalPaths = history.split("\0").map((path) => path.replace(/^\n+/, "")).filter(Boolean);
  for (const {commit, id} of claims) {
    const stem = id.toLowerCase();
    const matchesId = (path: string): boolean => {
      const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
      return name === `${stem}.md` || name.startsWith(`${stem}-`) && name.endsWith(".md");
    };
    const matches = paths.filter(matchesId);
    if (!matches.length) {
      if (basePaths.some(matchesId) || historicalPaths.some(matchesId)) refuse(`${commit.slice(0, 9)} implements ${id}, but its local decision is missing from the candidate`);
      continue; // Only genuinely external references are exempt.
    }
    if (matches.length !== 1) { refuse(`${commit.slice(0, 9)} claims ambiguous local ${id}: ${matches.join(", ")}`); continue; }
    const path = matches[0]!;
    let source = await git.run(["show", `${head.trim()}:${path}`]);
    // An unchanged session record inherits the operator's decision on develop
    // when the upcoming rebase can carry it forward without a content conflict.
    if (common.trim() !== base.trim()) {
      const oldSource = await git.run(["show", `${common.trim()}:${path}`]);
      if (source !== null && oldSource === source && basePaths.includes(path)) {
        source = await git.run(["show", `${base.trim()}:${path}`]);
      }
    }
    try {
      if (source === null) throw new Error("unreadable committed record");
      const fm = parseRfcFile(source).frontmatter;
      if (fm.id !== id || typeof fm.status !== "string") throw new Error("missing or mismatched id/status");
      if (fm.status !== "accepted" && fm.status !== "implemented") refuse(`commit ${commit.slice(0, 9)} implements ${id}, whose status is ${fm.status} (${path})`);
    } catch (error) { refuse(`cannot read ${id} approval in ${path}: ${String(error)}`); }
  }
  return diagnostics;
}
