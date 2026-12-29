/*
<MODULE_CONTRACT>
<purpose>RFC-1600 AC-3 (F-0260): scan a branch's diff against develop for
duplicate governance ids — file families under docs/rfcs, docs/adrs,
docs/frictions (rfc-NNNN/adr-NNNN/F-NNNN) and rule literals (V-*,
RFC-IMP-*, FLOW-*-*) added by the branch while already present on develop —
producing the FLOW-INT-19 violation list before the heavyweight gate arms
spawn.</purpose>
<non-goals>
  <item>Never auto-renumbers — this scanner produces refusal data only;
  renumbering is a manual, per-family next-id operation.</item>
  <item>Does not judge uncommitted worktree dirt — that is FLOW-INT-01.</item>
  <item>Does not reserve ids — allocation lives in os/rfc/next-id.ts; this
  is the integrate-time backstop for allocations that raced it.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0028: fail closed on develop grep read errors distinct from no-match</item>
  <item>RFC-0028: same-branch duplicate evidence and task-id backstop</item>
  <item>F-0201: scanBranchGovernanceDelta extraction — the raw branch-adds/base-inventory scan shared with the validate-time V-62 rule</item>
</CHANGE_SUMMARY>
*/

import { git } from "./git.ts";
import type { WorkspaceIO } from "../../src/types.ts";

export interface DupIdViolation {
  /** The duplicated governance id, e.g. RFC-1600, ADR-0132, F-0300, FLOW-INT-25. */
  id: string;
  /** Where the branch introduced it (path, or `path (added literal)`). */
  onBranch: string;
  /** Where develop already carries it (path). */
  onDevelop: string;
}

export interface DupIdScanResult {
  fileIds: DupIdViolation[];
  ruleIds: DupIdViolation[];
  /** True when every side read succeeded; a partial scan reports what it found. */
  complete: boolean;
}

const GOVERNANCE_DIRS = ["docs/rfcs", "docs/adrs", "docs/frictions", "queue/tasks"];

/** Canonical id for a governance path — `rfc-1600-x.md` → `RFC-1600`, `F-0283.yaml` → `F-0283`. */
function fileId(relPath: string): string | null {
  const base = relPath.split("/").pop() ?? "";
  const m = /^(rfc|adr)-(\d{4})-/.exec(base);
  if (m) return `${m[1]!.toUpperCase()}-${m[2]}`;
  const f = /^F-(\d{4})[.-]/.exec(base);
  if (f) return `F-${f[1]}`;
  const t = /^T-(\d{4})\.yaml$/.exec(base);
  return t ? `T-${t[1]}` : null;
}

/**
 * Rule literals a branch diff may add — in DECLARATION position only:
 * `id: "X"` / `- id: X` (command `rules:` entries and their generated
 * manifest projections). `ruleId:` emissions, fix-hints, and prose mentions
 * recur legitimately — counting them refused this scan's own first live run
 * on documentation alone (F-0286).
 */
const RULE_LITERAL = /\bid\s*[:=]\s*["']?(V-\d+|RFC-IMP-\d+|FLOW-(?:INT|CUT|OPEN|GUARD)-\d+|SYSTEM-FRICTION-\d+)\b/g;

/**
 * Generated projections (validator inventory, command manifest, …) mirror a
 * source declaration — a branch regenerating one after develop added a rule
 * in source is catching up, not allocating. Collisions are judged on source
 * declarations only, on both sides.
 */
const GENERATED_PROJECTION = /\.generated\.[A-Za-z0-9]+$/;

export interface BranchGovernanceDelta {
  /** Status-A/R governance-doc files the branch adds (modified files are not allocations). */
  adds: { id: string; path: string }[];
  /** id → path of governance docs already present on the base ref. */
  developIds: Map<string, string>;
  /** Base-side paths the branch deletes — the honest rename/move exception. */
  branchDeleted: Set<string>;
  /** False when either underlying git read failed; the scan reports what it found. */
  complete: boolean;
}

/**
 * Raw file-family governance scan over `base...head` — the shared evidence
 * base of the FLOW-INT-19 integration scanner and the validate-time V-62
 * early-visibility rule (F-0201): both must read the same branch-added ids,
 * the same base-side inventory, and the same rename deletions.
 */
export async function scanBranchGovernanceDelta(
  repo: string,
  io: WorkspaceIO,
  base: string,
  head: string,
): Promise<BranchGovernanceDelta> {
  const range = `${base}...${head}`;
  const result: BranchGovernanceDelta = {
    adds: [],
    developIds: new Map(),
    branchDeleted: new Set(),
    complete: true,
  };
  const nameStatus = await git(repo, io, [
    "diff",
    "--name-status",
    range,
    "--",
    ...GOVERNANCE_DIRS,
  ]);
  const developTree = await git(repo, io, [
    "ls-tree",
    "--name-only",
    "-r",
    base,
    "--",
    ...GOVERNANCE_DIRS,
  ]);
  if (nameStatus.exitCode !== 0 || developTree.exitCode !== 0) {
    result.complete = false;
    return result;
  }
  for (const line of developTree.stdout.split("\n")) {
    const rel = line.trim();
    if (!rel) continue;
    const id = fileId(rel);
    if (id) result.developIds.set(id, rel);
  }
  for (const line of nameStatus.stdout.split("\n")) {
    const [status, ...paths] = line.split("\t");
    if (!status || paths.length === 0) continue;
    if (status === "D") {
      result.branchDeleted.add(paths[0]!);
      continue;
    }
    // A/M/R: the new side is the last path on the line.
    const newPath = status.startsWith("R") ? paths[paths.length - 1]! : paths[0]!;
    if (status.startsWith("R")) result.branchDeleted.add(paths[0]!);
    const id = fileId(newPath);
    if (id && status !== "M") result.adds.push({ id, path: newPath });
  }
  return result;
}

/**
 * Compare `base...head` inside `repo`: the branch's unique commits (three-dot
 * merge-base diff — rebase-replayed content counts once, and a same-id file
 * already on develop at ANY path collides only when the branch did not also
 * delete that develop path, i.e. an honest rename/move).
 */
export async function scanDuplicateGovernanceIds(
  repo: string,
  io: WorkspaceIO,
  base: string,
  head: string,
): Promise<DupIdScanResult> {
  const violations: DupIdScanResult = { fileIds: [], ruleIds: [], complete: true };
  const range = `${base}...${head}`;

  // -- file families -------------------------------------------------------
  const fileScan = await scanBranchGovernanceDelta(repo, io, base, head);
  if (!fileScan.complete) {
    violations.complete = false;
  } else {
    const { adds: branchAdds, developIds, branchDeleted } = fileScan;
    const branchAddsById = new Map<string, string[]>();
    for (const { id, path: newPath } of branchAdds) {
      const paths = branchAddsById.get(id) ?? [];
      paths.push(newPath);
      branchAddsById.set(id, paths);
    }
    for (const [id, paths] of branchAddsById) {
      if (paths.length > 1) {
        violations.fileIds.push({ id, onBranch: paths.join(", "), onDevelop: "(same branch)" });
      }
    }
    for (const { id, path: newPath } of branchAdds) {
      const developPath = developIds.get(id);
      // A rename that deleted the develop-side path is a move, not a dup.
      if (developPath !== undefined && !branchDeleted.has(developPath)) {
        violations.fileIds.push({ id, onBranch: newPath, onDevelop: developPath });
      }
    }
  }

  // -- rule literals ---------------------------------------------------------
  const content = await git(repo, io, ["diff", "--unified=0", range, "--", "packages", "docs"]);
  if (content.exitCode !== 0) {
    violations.complete = false;
  } else {
    // literal → the branch file(s) where a `+` line introduces it.
    const added = new Map<string, Set<string>>();
    let currentFile = "";
    for (const line of content.stdout.split("\n")) {
      const fileMarker = /^\+\+\+ b\/(.+)$/.exec(line);
      if (fileMarker) {
        currentFile = fileMarker[1]!;
        continue;
      }
      if (!line.startsWith("+") || line.startsWith("+++")) continue;
      if (GENERATED_PROJECTION.test(currentFile)) continue;
      for (const m of line.matchAll(RULE_LITERAL)) {
        const set = added.get(m[1]!) ?? new Set<string>();
        if (set.size === 0) added.set(m[1]!, set);
        set.add(currentFile);
      }
    }
    for (const [literal, branchFiles] of added) {
      // The develop side must also carry the literal in declaration position —
      // a prose mention there is not an allocation either.
      const carriers = await git(repo, io, [
        "grep",
        "-l",
        "-E",
        `id[[:space:]]*[:=][[:space:]]*["']?${literal}`,
        base,
      ]);
      if (carriers.exitCode === 1) continue; // git-grep no-match → absent on develop
      if (carriers.exitCode !== 0) {
        violations.complete = false;
        continue;
      }
      for (const hit of carriers.stdout
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)) {
        // `git grep <rev>` prefixes each path with `<rev>:` — strip it for
        // the same-file comparison and keep the raw form in the payload.
        const carrier = hit.startsWith(`${base}:`) ? hit.slice(base.length + 1) : hit;
        if (GENERATED_PROJECTION.test(carrier)) continue;
        // Same id + same file = a re-landed same-site rule — not a collision.
        if (!branchFiles.has(carrier)) {
          violations.ruleIds.push({
            id: literal,
            onBranch: [...branchFiles].join(", "),
            onDevelop: hit,
          });
        }
      }
    }
  }
  return violations;
}
