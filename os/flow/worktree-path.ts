/*
<MODULE_CONTRACT>
<purpose>Worktree path contracts for the session lifecycle (RFC-1487): the
primary checkout is always the first entry of `git worktree list --porcelain`,
and a flow branch's worktree sits beside the primary as
&lt;parent&gt;/&lt;repo&gt;@&lt;branch-slug&gt; — the sibling depth keeps
sibling-relative paths (../systems-cache, link:../…) resolving unchanged.</purpose>
<non-goals>
  <item>No worktree creation — flow.open decides names and calls git.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>`@` in the directory name is fixed operator policy — no governed branch slug contains it, so no collision.</item>
  <item>The path derives from the branch name only — renames of the primary directory stay invisible to the registry entry.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-1487: step 1 — worktree path contracts</item>
  <item>RFC-1487: step 1 — worktree path contracts, O_EXCL locks, branch registry and journal</item>
  <item>RFC-1487: close rfc-1487 review findings — dirty-check parity with git worktree remove, ownership-verified lock release, FLOW-07 registry-error mapping, residual RFC-1462 docs removed

The dirty gate for session worktrees now uses full porcelain status
(untracked files included) because it predicts 'git worktree remove';
the primary-clean gate keeps tracked-only semantics because it predicts
'merge --ff-only'. Lock release verifies the held payload before
unlinking. Registry/journal failures map to FLOW-07 in every handler.
The final branch-name collision reports FLOW-OPEN-04, flow.discard
propagates its teardown result and predicts FLOW-DIS-03 on --dry-run,
and integrate exposes teardown as its own field.</item>
  <item>RFC-1495: step 1 - forge state roots</item>
  <item>RFC-1495: steps 2-3 - workshop paths resolver and call-site migration</item>
  <item>RFC-0077: topology probes fall back loudly to a best-effort read on EVIDENCE-REFUSED</item>
</CHANGE_SUMMARY>
*/

import { basename, dirname, join } from "node:path";

import type { WorkspaceIO } from "../../src/types.ts";
import { canonicalRepoDir } from "../../src/utils/repo-path.ts";

import { EVIDENCE_REFUSED_PREFIX, currentVerifierPlatform, repoShaped } from "../../src/utils/verifier-git.ts";

import { gitEvidence, parseWorktreeListPorcelain, worktreeList, type EvidenceMode } from "./git.ts";

/**
 * Absolute path of the repository's primary worktree — the first entry of
 * `git worktree list --porcelain`, callable from any linked worktree. Throws
 * when the output lists no worktree; when every entry is bare it falls back
 * to the first entry.
 */
export async function primaryWorktree(
  io: WorkspaceIO,
  anyWorktree: string,
  opts?: { mode?: EvidenceMode },
): Promise<string> {
  // Primary-checkout resolution is topology, not verdict evidence. On win32
  // there is no judged channel yet, so use the same advisory topology mode as
  // resolveStateRoots instead of failing closed before the caller can even
  // decide which repository root it is operating on.
  const mode = opts?.mode ?? (currentVerifierPlatform() === "win32" ? "bestEffort" : undefined);
  const worktrees = await worktreeList(anyWorktree, io, { mode });
  const primary = worktrees.find((w) => !w.bare) ?? worktrees[0];
  if (!primary) {
    throw new Error("git worktree list returned no worktree — bare repository?");
  }
  return primary.path;
}

/**
 * `<parent>/<repo>@<branch-slug>` — e.g.
 * `/home/u/projects/warpgogol/werkstatt` + `auto/session-261101-01-forge-flow`
 * → `/home/u/projects/warpgogol/werkstatt@auto-session-261101-01-forge-flow`.
 */
export function flowWorktreePath(primary: string, branch: string): string {
  return join(dirname(primary), `${basename(primary)}@${branch.replaceAll("/", "-")}`);
}

/**
 * RFC-1495: the two state roots — the current worktree (per-session code and
 * open missions) and the primary checkout (durable state). In a single
 * worktree both are the same directory, so unadopted repositories resolve
 * every path exactly as before. Non-git directories degrade to the passed
 * root rather than throwing.
 */
export interface StateRoots {
  /** `git rev-parse --show-toplevel` — the worktree this call runs in. */
  worktreeRoot: string;
  /** The first non-bare entry of `git worktree list` — the primary checkout. */
  primaryRoot: string;
  /** worktreeRoot === primaryRoot. */
  isPrimary: boolean;
}

/** Sink for RFC-0077 topology-fallback warnings — replaceable in tests. */
export const topologyWarn: { current: (message: string) => void } = {
  current: (message) => {
    process.stderr.write(`${message}\n`);
  },
};

/**
 * RFC-0077 (F-0479): workshop topology (`rev-parse --show-toplevel`,
 * `worktree list`) is path resolution, not a verdict input — it never
 * needs the evidence-grade channel. The judged read is tried first; an
 * EVIDENCE-REFUSED answer warns LOUDLY, naming the refused surface, and
 * re-reads through the scrubbed best-effort channel (same argv
 * allowlist, no judgment) instead of silently degrading to single-root.
 */
async function topologyRead(repoRoot: string, args: string[]): Promise<string | null> {
  // Native win32 has no judged evidence verifier yet. Topology is explicitly
  // non-verdict path resolution, so the expected platform posture is a direct
  // advisory read — not a loud fallback warning on every command.
  if (currentVerifierPlatform() === "win32") {
    const advisory = await gitEvidence(repoRoot, args, { mode: "bestEffort" });
    return advisory.exitCode === 0 ? advisory.stdout : null;
  }
  const judged = await gitEvidence(repoRoot, args);
  if (judged.exitCode === 0) return judged.stdout;
  if (!judged.stderr.startsWith(EVIDENCE_REFUSED_PREFIX)) return null;
  // A refused read on a dir with no repo shape is a true "not a repo"
  // (CX-151 discriminator) — the honest single-root answer, no warning.
  if (!repoShaped(repoRoot)) return null;
  topologyWarn.current(
    `forge: warning: workshop topology probe \`git ${args.join(" ")}\` in ${repoRoot} was refused by the evidence channel (${judged.stderr.trim()}); falling back to a best-effort read`,
  );
  const fallback = await gitEvidence(repoRoot, args, { mode: "bestEffort" });
  if (fallback.exitCode === 0) return fallback.stdout;
  topologyWarn.current(
    `forge: warning: best-effort \`git ${args.join(" ")}\` in ${repoRoot} also failed (exit ${fallback.exitCode}); state roots degrade to single-root — the primary checkout (and its .env) is unreachable`,
  );
  return null;
}

export async function resolveStateRoots(repoRoot: string, io: WorkspaceIO): Promise<StateRoots> {
  void io;
  const topOut = await topologyRead(repoRoot, ["rev-parse", "--show-toplevel"]);
  const top = topOut === null ? null : canonicalRepoDir(topOut.trim());
  // Both frames canonicalized — git's toplevel and worktreeList paths are
  // native real paths, while the caller's repoRoot may be an 8.3 alias or
  // symlinked spelling of the same directory. Comparing raw strings would
  // silently degrade every Windows call to single-root.
  const canonicalRoot = canonicalRepoDir(repoRoot.replace(/[/\\]+$/, ""));
  // The workshop anchor is the caller's root — only when that root IS the
  // repository worktree root does worktree topology apply. A subdirectory
  // of a repo (or a non-git dir) has no workshop layout to resolve.
  if (!top || top !== canonicalRoot) {
    return { worktreeRoot: repoRoot, primaryRoot: repoRoot, isPrimary: true };
  }
  const listOut = await topologyRead(repoRoot, ["worktree", "list", "--porcelain"]);
  const worktrees = listOut === null ? [] : parseWorktreeListPorcelain(listOut);
  const primary = worktrees.find((w) => !w.bare) ?? worktrees[0];
  if (!primary) {
    // worktree list empty or unparseable (non-git io, bare fixtures) —
    // degrade to single-root rather than throwing.
    return { worktreeRoot: repoRoot, primaryRoot: repoRoot, isPrimary: true };
  }
  return {
    worktreeRoot: top,
    primaryRoot: primary.path,
    isPrimary: top === primary.path,
  };
}
