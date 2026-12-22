/*
<MODULE_CONTRACT>
<purpose>
Verbatim sync of a skill's supporting files — every file in the skill source
dir except SKILL.md and the knowledge layer — into .agents/skills/<name>/.
Without it, reference docs such as fo-idea-audit/AUDIT-AXES.md reach a
consumer only once and then go stale across releases.
</purpose>
<non-goals>
  <item>Do not touch knowledge-layer files: frontmatter `knowledge:` entries (files, and `dir/` entries as prefixes) keep their append-only merge.</item>
  <item>Do not overwrite files whose source carries a `<!-- knowledge-layer:` header (e.g. `*.archive.md` from knowledge compaction) — consumers mutate them.</item>
  <item>Do not delete consumer-added files in the destination dir — sync only writes.</item>
</non-goals>
<KEY_DECISIONS>
  <item>Returned paths are the files forge wrote verbatim; callers add them to the RFC-1154 `.forge-managed` manifest.</item>
  <item>Nested subdirectories that carry their own SKILL.md are another skill's tree and are skipped.</item>
</KEY_DECISIONS>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Initial implementation — supporting files no longer go stale after first install.</item>
</CHANGE_SUMMARY>
*/

import path from "node:path";
import type { WorkspaceIO } from "../types.ts";
import { writeFileIfChanged } from "../utils/fs-idempotent.ts";
import * as sfs from "../utils/sync-fs.ts";
import { SKILL_MARKER_FILE } from "./skill-markers.ts";

const KNOWLEDGE_LAYER_HEADER = /^<!--\s*knowledge-layer:/;

/** True when `rel` (posix, relative to the skill dir) belongs to the knowledge layer. */
export function isKnowledgePath(rel: string, knowledgeEntries: readonly string[]): boolean {
  for (const raw of knowledgeEntries) {
    const entry = raw.replace(/\\/g, "/").replace(/^\.\//, "");
    if (entry.endsWith("/")) {
      if (rel.startsWith(entry)) return true;
    } else if (rel === entry || rel.startsWith(`${entry}/`)) {
      return true;
    }
  }
  return false;
}

function isSupportingCandidate(rel: string, knowledgeEntries: readonly string[]): boolean {
  if (rel === "SKILL.md" || rel === SKILL_MARKER_FILE) return false;
  return !isKnowledgePath(rel, knowledgeEntries);
}

async function listSupportingFiles(
  dir: string,
  io: WorkspaceIO,
  prefix = "",
): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await io.readdir(dir)) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory) {
      if (await io.exists(path.join(abs, "SKILL.md"))) continue; // nested skill
      out.push(...(await listSupportingFiles(abs, io, rel)));
    } else {
      out.push(rel);
    }
  }
  return out;
}

/**
 * Sync every supporting file of `skillSrcDir` into `destDir` verbatim through
 * `writeFileIfChanged`. Returns the relative paths written (or already
 * identical), for the `.forge-managed` manifest.
 */
export async function syncSkillSupportingFiles(
  skillSrcDir: string,
  destDir: string,
  knowledgeEntries: readonly string[],
  io: WorkspaceIO,
): Promise<string[]> {
  const synced: string[] = [];
  const files = (await listSupportingFiles(skillSrcDir, io)).sort();
  for (const rel of files) {
    if (!isSupportingCandidate(rel, knowledgeEntries)) continue;
    const content = await io.readFile(path.join(skillSrcDir, rel));
    if (KNOWLEDGE_LAYER_HEADER.test(content)) continue;
    const destPath = path.join(destDir, rel);
    await io.mkdir(path.dirname(destPath));
    await writeFileIfChanged(destPath, content, io);
    synced.push(rel);
  }
  return synced;
}

function listSupportingFilesSync(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of sfs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (sfs.existsSync(path.join(abs, "SKILL.md"))) continue; // nested skill
      out.push(...listSupportingFilesSync(abs, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

/** Sync twin for runInit (sync call path — no WorkspaceIO). */
export function syncSkillSupportingFilesSync(
  skillSrcDir: string,
  destDir: string,
  knowledgeEntries: readonly string[],
): string[] {
  const synced: string[] = [];
  const files = listSupportingFilesSync(skillSrcDir).sort();
  for (const rel of files) {
    if (!isSupportingCandidate(rel, knowledgeEntries)) continue;
    const content = sfs.readFileSync(path.join(skillSrcDir, rel), "utf8");
    if (KNOWLEDGE_LAYER_HEADER.test(content)) continue;
    const destPath = path.join(destDir, rel);
    sfs.mkdirSync(path.dirname(destPath), { recursive: true });
    let existing: string | null = null;
    try {
      existing = sfs.readFileSync(destPath, "utf8");
    } catch {
      existing = null;
    }
    if (existing !== content) sfs.writeFileSync(destPath, content, "utf8");
    synced.push(rel);
  }
  return synced;
}
