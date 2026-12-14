/*
<MODULE_CONTRACT>
<purpose>
Candidate tree materialization (Werkstatt RFC-1647) — the contract graph evaluates
the exact content that would integrate. The frozen candidate tree object is
expanded into an ephemeral filesystem root through direct git plumbing; callers
own cleanup. No shell, git archive, tar binary, export-ignore, export-subst, or
line-ending rewrite participates in the materialization.
</purpose>
<non-goals>
  <item>No caching of materializations — evaluation frequency is human-scale.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1647 (WP-4): initial materializer.</item>
  <item>RFC-0074: replace the POSIX sh/tar pipeline with direct byte-faithful git plumbing so candidate materialization is portable to native Windows.</item>
</CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";

import {
  parseCatFileBatchBytes,
  parseLsTreeEntries,
  type CommittedTreeEntry,
} from "../utils/committed-tree-export.ts";

export interface MaterializedTree {
  root: string;
  cleanup(): void;
}

function gitBytes(repoDir: string, args: string[], input?: string): Buffer {
  return execFileSync("git", args, {
    cwd: repoDir,
    input,
    maxBuffer: 128 * 1024 * 1024,
  }) as Buffer;
}

function writeBlob(root: string, entry: CommittedTreeEntry, bytes: Buffer): void {
  const abs = join(root, ...entry.path.split("/"));
  mkdirSync(dirname(abs), { recursive: true });
  if (entry.mode === "120000") {
    const target = bytes.toString("utf8");
    const inBounds =
      !target.startsWith("/") &&
      !/^[a-zA-Z]:/.test(target) &&
      resolve(dirname(abs), target).startsWith(resolve(root) + sep);
    try {
      if (inBounds) symlinkSync(target, abs);
      else writeFileSync(abs, bytes);
    } catch {
      // Windows may deny symlink creation without Developer Mode. A candidate
      // materialization is a snapshot, so the byte-faithful target text is the
      // approved copy fallback; live link semantics are not claimed here.
      try { unlinkSync(abs); } catch { /* absent is the common failure path */ }
      writeFileSync(abs, bytes);
    }
    return;
  }
  writeFileSync(abs, bytes);
  if (entry.mode === "100755" && process.platform !== "win32") chmodSync(abs, 0o755);
}

/** Expand a git tree object into a fresh ephemeral directory. */
export function materializeTree(repoDir: string, treeDigest: string): MaterializedTree {
  const root = mkdtempSync(join(tmpdir(), "forge-candidate-"));
  try {
    const listed = gitBytes(repoDir, ["ls-tree", "-r", "-z", "-l", treeDigest]);
    const entries = parseLsTreeEntries(listed);
    if (typeof entries === "string") throw new Error(entries);
    for (const entry of entries) {
      if (entry.path.startsWith("/") || entry.path.split("/").includes("..") || /^[a-zA-Z]:/.test(entry.path)) {
        throw new Error(`refusing path outside the export root: ${entry.path}`);
      }
      if (entry.type === "commit") mkdirSync(join(root, ...entry.path.split("/")), { recursive: true });
    }

    const blobs = entries.filter((entry) => entry.type === "blob");
    const BLOB_CHUNK_BYTES = 48 * 1024 * 1024;
    for (let i = 0; i < blobs.length;) {
      const chunk: CommittedTreeEntry[] = [];
      let acc = 0;
      while (i < blobs.length && (chunk.length === 0 || acc + blobs[i]!.size <= BLOB_CHUNK_BYTES)) {
        acc += blobs[i]!.size;
        chunk.push(blobs[i]!);
        i++;
      }
      const specs = chunk.map((entry) => entry.sha);
      const out = gitBytes(repoDir, ["cat-file", "--batch"], `${specs.join("\n")}\n`);
      const payloads = parseCatFileBatchBytes(specs, out);
      if (payloads === null) throw new Error("cat-file --batch output framing was invalid");
      for (const [index, entry] of chunk.entries()) {
        const payload = payloads[index];
        if (!payload) throw new Error(`blob ${entry.sha} (${entry.path}) unreadable`);
        writeBlob(root, entry, payload);
      }
    }
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  return {
    root,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
