/*
<MODULE_CONTRACT>
<purpose>Byte-faithful materialization of a committed git tree as plain files for trust-boundary verification and immutable authority construction.</purpose>
<non-goals>
  <item>No git-object trust policy — callers supply a trusted git port; this helper only enumerates and writes the tree safely.</item>
  <item>No cache lifecycle, locking, or provenance authority.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>No `git archive` and no tar: archive output honors export-ignore/export-subst/eol attributes and tar resolution can be session-shaped; direct ls-tree plus re-hashed cat-file bytes is faithful to the committed tree.</item>
  <item>Committed paths and symlink targets are bounded to the export root; out-of-bounds links degrade to plain target text.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-0076: extract the hardened committed-tree export so base-authority construction can reuse the same byte-faithful boundary</item>
</CHANGE_SUMMARY>
*/

import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

/** Minimal byte-faithful git port required for committed-tree export. */
export interface CommittedTreeGitPort {
  runExit?(args: string[]): Promise<{ code: number; stdout: string; bytes?: Buffer } | null>;
  showManyBytes?(specs: string[]): Promise<(Buffer | null)[] | null>;
}

interface TreeEntry {
  mode: string;
  type: string;
  sha: string;
  size: number;
  path: string;
}

/**
 * Materialize a committed tree as plain files — no `git archive`, no tar
 * (CX-116: `tar` resolved through ambient PATH could be a session shim;
 * CX-117: archive honors `.gitattributes` export-ignore/export-subst/eol
 * rewrites, so the exported bytes were NOT the committed bytes). Direct
 * `ls-tree` enumeration plus re-hashed `cat-file --batch` blob reads is
 * byte-faithful to the committed tree by construction, attributes never
 * apply, and nothing but the pinned git binary executes.
 */
export async function exportCommittedTree(
  git: CommittedTreeGitPort,
  sha: string,
  out: string,
): Promise<string | null> {
  if (!git.runExit || !git.showManyBytes) {
    return "trusted git channel lacks byte-faithful reads";
  }
  const listed = await git.runExit(["ls-tree", "-r", "-z", "-l", sha]);
  if (listed === null || listed.code !== 0 || !listed.bytes) {
    return "ls-tree failed — committed tree unreadable";
  }
  const entries: TreeEntry[] = [];
  for (const rec of listed.bytes.toString("utf8").split("\0")) {
    if (!rec) continue;
    const tab = rec.indexOf("\t");
    const meta = tab === -1 ? rec : rec.slice(0, tab);
    const p = tab === -1 ? "" : rec.slice(tab + 1);
    const m = /^(\d+) (\S+) ([0-9a-f]{40,64})\s+(-|\d+)$/.exec(meta);
    if (!m || !p) return `ls-tree record unparsed: ${JSON.stringify(rec.slice(0, 80))}`;
    entries.push({
      mode: m[1]!,
      type: m[2]!,
      sha: m[3]!,
      size: m[4] === "-" ? 0 : Number(m[4]),
      path: p,
    });
  }
  // A committed path must never write outside the export root.
  for (const e of entries) {
    if (e.path.startsWith("/") || e.path.split("/").includes("..") || /^[a-zA-Z]:/.test(e.path)) {
      return `refusing path outside the export root: ${e.path}`;
    }
  }
  // Blobs are read in chunks bounded by cumulative size so each batch stays
  // under the channel's maxBuffer; gitlinks and tree records carry no blob.
  const BLOB_CHUNK_BYTES = 48 * 1024 * 1024;
  const blobs = entries.filter((e) => e.type === "blob");
  for (const e of entries) {
    if (e.type === "commit") {
      // gitlink — archive semantics leave an empty directory for a submodule.
      await mkdir(join(out, ...e.path.split("/")), { recursive: true });
    }
  }
  for (let i = 0; i < blobs.length;) {
    const chunk: TreeEntry[] = [];
    let acc = 0;
    while (i < blobs.length && (chunk.length === 0 || acc + blobs[i]!.size <= BLOB_CHUNK_BYTES)) {
      acc += blobs[i]!.size;
      chunk.push(blobs[i]!);
      i++;
    }
    const got = await git.showManyBytes(chunk.map((c) => c.sha));
    if (got === null) return "cat-file --batch failed — committed tree unreadable";
    for (let j = 0; j < chunk.length; j++) {
      const buf = got[j];
      if (buf === null || buf === undefined) {
        return `blob ${chunk[j]!.sha} (${chunk[j]!.path}) unreadable`;
      }
      const abs = join(out, ...chunk[j]!.path.split("/"));
      await mkdir(dirname(abs), { recursive: true });
      if (chunk[j]!.mode === "120000") {
        // A committed symlink's blob is its target path — but the target is
        // session-authored too: an absolute or root-escaping link would let a
        // reviewer read outside the export. Only an in-bounds relative target
        // is materialized as a link; anything else lands as the target text.
        const target = buf.toString("utf8");
        const inBounds =
          !target.startsWith("/") &&
          !/^[a-zA-Z]:/.test(target) &&
          resolve(dirname(abs), target).startsWith(resolve(out) + sep);
        try {
          if (inBounds) await symlink(target, abs);
          else await writeFile(abs, buf);
        } catch {
          await writeFile(abs, buf);
        }
      } else {
        await writeFile(abs, buf);
        if (chunk[j]!.mode === "100755") await chmod(abs, 0o755);
      }
    }
  }
  return null;
}
