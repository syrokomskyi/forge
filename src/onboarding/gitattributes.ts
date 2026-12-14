/*
<MODULE_CONTRACT>
<purpose>RFC-0073: canonical consumer .gitattributes hygiene — pin LF text bytes while preserving consumer additions through additive idempotent reconciliation.</purpose>
<non-goals><item>Do not remove or rewrite consumer-specific rules; conflicting earlier rules are overridden by appended canonical lines.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial canonical gitattributes reconciliation helper.</item>
</CHANGE_SUMMARY>
*/

import path from "node:path";
import type { WorkspaceIO } from "../types.ts";
import { writeFileIfChanged } from "../utils/fs-idempotent.ts";
import { resolveIo } from "../utils/io.ts";
import * as syncFs from "../utils/sync-fs.ts";

export const CANONICAL_GITATTRIBUTES = `# Auto detect text files and perform LF normalization
* text=auto eol=lf

# Source code
*.ts text eol=lf
*.tsx text eol=lf
*.astro text eol=lf
*.css text eol=lf
*.scss text eol=lf
*.json text eol=lf
*.jsonc text eol=lf
*.md text eol=lf
*.yml text eol=lf
*.yaml text eol=lf
*.mjs text eol=lf
*.cjs text eol=lf
*.js text eol=lf
*.jsx text eol=lf
*.sh text eol=lf
*.ps1 text eol=lf

# Ensure Windows batch files still have CRLF (if any)
*.cmd text eol=crlf
*.bat text eol=crlf

# Binary files (do not modify)
*.png binary
*.jpg binary
*.jpeg binary
*.gif binary
*.ico binary
*.svg binary
*.woff binary
*.woff2 binary
*.ttf binary
*.eot binary
*.mp4 binary
*.webm binary
*.webp binary
`;

const REQUIRED_LINES = CANONICAL_GITATTRIBUTES.split("\n").filter((line) => line.length > 0 && !line.startsWith("#"));

export type GitattributesStatus = "created" | "updated" | "unchanged" | "would-create" | "would-update";

export function reconcileGitattributesContent(existing: string | null): { content: string; changed: boolean; absent: boolean } {
  if (existing === null) return { content: CANONICAL_GITATTRIBUTES, changed: true, absent: true };
  const lfExisting = existing.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const existingLines = new Set(lfExisting.split("\n").map((line) => line.trimEnd()));
  const missing = REQUIRED_LINES.filter((line) => !existingLines.has(line));
  if (missing.length === 0 && lfExisting === existing) return { content: existing, changed: false, absent: false };
  const base = lfExisting.endsWith("\n") || lfExisting.length === 0 ? lfExisting : `${lfExisting}\n`;
  const separator = base.length > 0 && !base.endsWith("\n\n") ? "\n" : "";
  const addition = missing.length > 0 ? `${separator}# forge LF pinning (RFC-0073)\n${missing.join("\n")}\n` : "";
  return { content: `${base}${addition}`, changed: true, absent: false };
}

export async function ensureRootGitattributes(
  workspaceRoot: string,
  io?: WorkspaceIO,
  options: { dryRun?: boolean } = {},
): Promise<{ status: GitattributesStatus; path: string }> {
  const fio = resolveIo(io);
  const filePath = path.join(workspaceRoot, ".gitattributes");
  const existing = (await fio.exists(filePath)) ? await fio.readFile(filePath) : null;
  const reconciled = reconcileGitattributesContent(existing);
  if (!reconciled.changed) return { status: "unchanged", path: filePath };
  if (options.dryRun) return { status: reconciled.absent ? "would-create" : "would-update", path: filePath };
  await writeFileIfChanged(filePath, reconciled.content, fio);
  return { status: reconciled.absent ? "created" : "updated", path: filePath };
}

export function ensureRootGitattributesSync(workspaceRoot: string): { status: Exclude<GitattributesStatus, "would-create" | "would-update">; path: string } {
  const filePath = path.join(workspaceRoot, ".gitattributes");
  const existing = syncFs.existsSync(filePath) ? syncFs.readFileSync(filePath, "utf8") : null;
  const reconciled = reconcileGitattributesContent(existing);
  if (!reconciled.changed) return { status: "unchanged", path: filePath };
  syncFs.writeFileSync(filePath, reconciled.content, "utf8");
  return { status: reconciled.absent ? "created" : "updated", path: filePath };
}
