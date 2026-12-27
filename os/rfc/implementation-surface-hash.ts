/*
<MODULE_CONTRACT>
<purpose>RFC-0107: canonical content hash of the implementation surface of a
git tree — the content-keyed freshness oracle. Two trees whose implementation
content is byte-identical after certification projection hash equal regardless
of the commit topology behind them.</purpose>
<non-goals>
<item>No freshness verdicts and no review-evidence judgment — the gate evaluator consumes this primitive.</item>
<item>No working-tree reads — trees only, never the dirty surface.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0107: initial surface-hash primitive with certification projection and hash-diff</item>
</CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";

import { loadForgeConfig } from "../../src/config/forge-config.ts";
import { certificationProjection } from "./certification-projection.ts";
import { implementationSurface } from "./implementation-surface.ts";
import type { OriginGit } from "./verification-origin.ts";

/** RFC document paths carry certification metadata that must be projected out before hashing. */
/** Resolve the configured reviewsDir, defaulting honestly when the workspace
 * carries no readable forge.yaml — the hash is content truth, not config truth. */
export function reviewsDirFor(workspaceRoot: string): string {
  try {
    return (loadForgeConfig(workspaceRoot).bindings?.paths?.reviewsDir ?? "docs/reviews").replace(/\/+$/, "");
  } catch {
    return "docs/reviews";
  }
}

export function rfcDocumentPath(path: string): boolean {
  return /^docs\/rfcs\/(?:archive\/(?:implemented|rejected|superseded)\/)?rfc-\d{4}-[^/]+\.md$/.test(path);
}

interface SurfaceEntry {
  path: string;
  mode: string;
  contentHash: string;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Enumerate the implementation-surface entries of a tree. Paths are filtered
 * by the shared taxonomy — the fail-closed default means anything unexempted
 * is hashed. RFC document blobs hash through certificationProjection;
 * every other blob reuses its git sha, already a content address.
 * Returns null when the tree cannot be read at all.
 */
export async function implementationSurfaceEntries(
  git: OriginGit,
  treeSpec: string,
  reviewsDir?: string,
): Promise<SurfaceEntry[] | null> {
  const listed = git.runExit !== undefined
    ? await git.runExit(["ls-tree", "-r", "-z", treeSpec])
    : null;
  const raw = listed !== null && listed.code === 0
    ? listed.stdout
    : await git.run(["ls-tree", "-r", "-z", treeSpec]);
  if (raw === null || raw === "") {
    // An empty string is a legitimately empty tree only when the command
    // verifiably ran; without runExit we cannot tell empty from unreadable,
    // so absence of output there means unverifiable.
    if (listed !== null && listed.code === 0) return [];
    return null;
  }
  const entries: SurfaceEntry[] = [];
  const rfcSpecs: Array<{ index: number; spec: string }> = [];
  for (const record of raw.split("\0")) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    if (tab === -1) continue;
    const meta = record.slice(0, tab);
    const path = record.slice(tab + 1);
    const parts = meta.split(" ");
    if (parts.length < 3) continue;
    const [mode, , sha] = parts as [string, string, string];
    if (!implementationSurface(path, reviewsDir)) continue;
    entries.push({ path, mode, contentHash: sha });
    if (rfcDocumentPath(path)) rfcSpecs.push({ index: entries.length - 1, spec: `${treeSpec}:${path}` });
  }
  if (rfcSpecs.length > 0) {
    let blobs: (string | null)[] | null = git.showMany !== undefined
      ? await git.showMany(rfcSpecs.map((r) => r.spec))
      : null;
    if (blobs === null) {
      blobs = [];
      for (const r of rfcSpecs) blobs.push(await git.run(["show", r.spec]));
    }
    for (const [i, r] of rfcSpecs.entries()) {
      const content = blobs[i] ?? null;
      if (content === null) return null;
      entries[r.index]!.contentHash = sha256Hex(certificationProjection(content));
    }
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return entries;
}

function serializeEntries(entries: SurfaceEntry[]): string {
  return entries.map((e) => `${e.path}\0${e.mode}\0${e.contentHash}`).join("\n");
}

/**
 * The canonical implementation-surface content hash of a tree spec.
 * Null when the tree is unreadable — callers must treat null as
 * unverifiable, never as empty.
 */
export async function implementationSurfaceHash(
  git: OriginGit,
  treeSpec: string,
  reviewsDir?: string,
): Promise<string | null> {
  const entries = await implementationSurfaceEntries(git, treeSpec, reviewsDir);
  if (entries === null) return null;
  return sha256Hex(serializeEntries(entries));
}

/**
 * Paths whose surface entries differ between two trees — content changed,
 * added on one side, or removed on one side. Null when either tree is
 * unreadable. Works across any topology because it compares content,
 * never history.
 */
export async function implementationSurfaceHashDiff(
  git: OriginGit,
  specA: string,
  specB: string,
  reviewsDir?: string,
): Promise<{ hashA: string; hashB: string; divergentPaths: string[] } | null> {
  const a = await implementationSurfaceEntries(git, specA, reviewsDir);
  const b = await implementationSurfaceEntries(git, specB, reviewsDir);
  if (a === null || b === null) return null;
  const mapA = new Map(a.map((e) => [e.path, e]));
  const mapB = new Map(b.map((e) => [e.path, e]));
  const divergent = new Set<string>();
  for (const [path, entry] of mapA) {
    const other = mapB.get(path);
    if (other === undefined || other.contentHash !== entry.contentHash || other.mode !== entry.mode) divergent.add(path);
  }
  for (const path of mapB.keys()) {
    if (!mapA.has(path)) divergent.add(path);
  }
  return {
    hashA: sha256Hex(serializeEntries(a)),
    hashB: sha256Hex(serializeEntries(b)),
    divergentPaths: [...divergent].sort(),
  };
}
