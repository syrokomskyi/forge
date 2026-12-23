/*
<MODULE_CONTRACT>
<purpose>Memory layer scaffold and health check (RFC-0664/RFC-0091). Creates .agents/memory/MEMORY.md, .agents/memory/daily/.gitkeep, and a marker-delimited .gitignore block covering daily memory and jot journals. Reports health for forge.doctor.</purpose>
<non-goals>
  <item>Do not overwrite existing MEMORY.md or daily/ files — idempotent only.</item>
  <item>Do not enforce the read discipline — that is advisory, via AGENTS.md rules.</item>
  <item>Do not change doctor's exit code — memory-layer warnings are advisory only.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0664: initial memory layer scaffold and health check.</item>
  <item>RFC-0091: add idempotent .agents/jots/ ignore coverage and health reporting.</item>
</CHANGE_SUMMARY>
*/

import * as fs from "../utils/sync-fs.ts";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { loadForgeConfig } from "../config/forge-config.ts";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const MEMORY_GITIGNORE_START = "# forge-agent-memory";
export const MEMORY_GITIGNORE_END = "# /forge-agent-memory";

export const DEFAULT_MEMORY_BUDGET = 4096;

const MEMORY_DIR = ".agents/memory";
export const JOTS_GITIGNORE_ENTRY = ".agents/jots/";
export const JOTS_GITIGNORE_START = "# forge-agent-jots";
export const JOTS_GITIGNORE_END = "# /forge-agent-jots";
const DAILY_DIR = "daily";
const MEMORY_MD = "MEMORY.md";
const GITKEEP = ".gitkeep";

const MEMORY_MD_TEMPLATE = `# Project Memory

Curated project context (RFC-0664). This file is versioned — daily logs in \`daily/\` are git-ignored.

## Current focus

<!-- What is being worked on right now. One to three bullets max. -->

## Decisions in flight

<!-- Decisions under discussion but not yet final. -->

## Environment notes

<!-- Tool versions, environment quirks, known issues. -->
`;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface MemoryScaffoldResult {
  created: string[];
  gitignoreUpdated: boolean;
  skipped: string[];
}

export interface MemoryLayerHealth {
  memoryMdChars: number;
  budget: number;
  gitignoreCoversDaily: boolean;
  gitignoreCoversJots: boolean;
  jotFileCount: number;
  dailyFileCount: number;
  memoryMdExists: boolean;
}

// ---------------------------------------------------------------------------
// Scaffold
// ---------------------------------------------------------------------------

function markerBlock(startMarker: string, entry: string, endMarker: string): string {
  return `${startMarker}\n${entry}\n${endMarker}`;
}

function replaceOrAppendBlock(content: string, startMarker: string, entry: string, endMarker: string): string {
  const block = markerBlock(startMarker, entry, endMarker);
  const start = content.indexOf(startMarker);
  const end = content.indexOf(endMarker, start + startMarker.length);
  if (start >= 0 && end >= 0) {
    // The marker-delimited region is forge-owned. Re-rendering it heals both
    // pre-RFC-0091 missing entries and the first rollout's misplaced jots line.
    const afterEnd = end + endMarker.length;
    return `${content.slice(0, start)}${block}${content.slice(afterEnd)}`;
  }
  const trimmed = content.length === 0 ? "" : (content.endsWith("\n") ? content : `${content}\n`);
  return `${trimmed}${trimmed === "" ? "" : "\n"}${block}\n`;
}

function normalizeManagedIgnoreBlocks(existingContent: string): string {
  let updated = replaceOrAppendBlock(existingContent, MEMORY_GITIGNORE_START, `${MEMORY_DIR}/${DAILY_DIR}/`, MEMORY_GITIGNORE_END);
  updated = replaceOrAppendBlock(updated, JOTS_GITIGNORE_START, JOTS_GITIGNORE_ENTRY, JOTS_GITIGNORE_END);
  return updated;
}

function fallbackIgnoreEntryPresent(content: string, entry: string): boolean {
  const positive = new Set([entry, `/${entry}`, entry.replace(/\/$/, ""), `/${entry.replace(/\/$/, "")}`]);
  const parent = entry.replace(/^(\.agents\/).*$/, ".agents/");
  if (parent !== entry) {
    positive.add(parent);
    positive.add(`/${parent}`);
    positive.add(parent.replace(/\/$/, ""));
    positive.add(`/${parent.replace(/\/$/, "")}`);
  }
  let covered = false;
  for (const rawLine of content.split(/\r?\n/)) {
    // Gitignore does not ignore leading whitespace: whitespace-only padding is
    // literal pattern text. Trailing whitespace is ignored unless escaped.
    const line = rawLine.replace(/(?<!\\)\s+$/, "");
    if (line === "" || line.startsWith("#")) continue;
    if (positive.has(line)) covered = true;
    if (line.startsWith("!") && positive.has(line.slice(1))) covered = false;
  }
  return covered;
}

function gitCheckIgnore(workspaceRoot: string, repoRelativePath: string): boolean | undefined {
  try {
    execFileSync("git", ["check-ignore", "-q", "--", repoRelativePath], { cwd: workspaceRoot, stdio: "ignore" });
    return true;
  } catch (error) {
    const status = typeof error === "object" && error !== null && "status" in error ? (error as { status?: unknown }).status : undefined;
    if (status === 1) return false;
    return undefined;
  }
}

function effectiveIgnoreCoverage(workspaceRoot: string, repoRelativeProbe: string, entry: string): boolean {
  const gitVerdict = gitCheckIgnore(workspaceRoot, repoRelativeProbe);
  if (gitVerdict !== undefined) return gitVerdict;
  const gitignorePath = path.join(workspaceRoot, ".gitignore");
  if (!fs.existsSync(gitignorePath)) return false;
  return fallbackIgnoreEntryPresent(fs.readFileSync(gitignorePath, "utf8"), entry);
}

export function scaffoldMemoryLayer(workspaceRoot: string): MemoryScaffoldResult {
  const created: string[] = [];
  const skipped: string[] = [];
  let gitignoreUpdated = false;

  const memoryDir = path.join(workspaceRoot, MEMORY_DIR);
  const dailyDirPath = path.join(memoryDir, DAILY_DIR);
  const memoryMdPath = path.join(memoryDir, MEMORY_MD);
  const gitkeepPath = path.join(dailyDirPath, GITKEEP);

  // Create .agents/memory/ directory
  fs.mkdirSync(memoryDir, { recursive: true });
  fs.mkdirSync(dailyDirPath, { recursive: true });

  // MEMORY.md — create only if absent
  if (fs.existsSync(memoryMdPath)) {
    skipped.push(MEMORY_MD);
  } else {
    fs.writeFileSync(memoryMdPath, MEMORY_MD_TEMPLATE, "utf8");
    created.push(`${MEMORY_DIR}/${MEMORY_MD}`);
  }

  // daily/.gitkeep — create only if absent
  if (fs.existsSync(gitkeepPath)) {
    skipped.push(`${DAILY_DIR}/${GITKEEP}`);
  } else {
    fs.writeFileSync(gitkeepPath, "", "utf8");
    created.push(`${MEMORY_DIR}/${DAILY_DIR}/${GITKEEP}`);
  }

  // .gitignore — maintain the two forge-owned marker blocks idempotently.
  const gitignorePath = path.join(workspaceRoot, ".gitignore");
  const existing = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, "utf8") : "";
  const updated = normalizeManagedIgnoreBlocks(existing);
  if (updated !== existing) {
    fs.writeFileSync(gitignorePath, updated, "utf8");
    gitignoreUpdated = true;
  }

  return { created, gitignoreUpdated, skipped };
}

// ---------------------------------------------------------------------------
// Health check
// ---------------------------------------------------------------------------

export function resolveMemoryBudget(workspaceRoot: string): number {
  try {
    const config = loadForgeConfig(workspaceRoot);
    if (config.bindings?.memory?.budget !== undefined && config.bindings?.memory?.budget !== null) {
      return config.bindings.memory.budget;
    }
  } catch {
    // forge.yaml not loadable — use default
  }
  return DEFAULT_MEMORY_BUDGET;
}

export function checkMemoryLayerHealth(workspaceRoot: string): MemoryLayerHealth {
  const memoryDir = path.join(workspaceRoot, MEMORY_DIR);
  const dailyDirPath = path.join(memoryDir, DAILY_DIR);
  const memoryMdPath = path.join(memoryDir, MEMORY_MD);
  const gitignorePath = path.join(workspaceRoot, ".gitignore");

  // MEMORY.md char count
  let memoryMdChars = 0;
  const memoryMdExists = fs.existsSync(memoryMdPath);
  if (memoryMdExists) {
    memoryMdChars = fs.readFileSync(memoryMdPath, "utf8").length;
  }

  // Daily file count (exclude .gitkeep)
  let dailyFileCount = 0;
  if (fs.existsSync(dailyDirPath)) {
    const entries = fs.readdirSync(dailyDirPath);
    dailyFileCount = entries.filter((e) => e !== GITKEEP).length;
  }

  const jotsDirPath = path.join(workspaceRoot, ".agents", "jots");
  const jotFiles = fs.existsSync(jotsDirPath)
    ? fs.readdirSync(jotsDirPath).filter((entry) => entry.endsWith(".ndjson"))
    : [];
  const jotFileCount = jotFiles.length;

  // Health reports effective gitignore coverage, not marker text. In a git
  // worktree git itself is authoritative (including ordering, negation,
  // anchoring, and parent-directory patterns); the line evaluator is only the
  // non-git init scaffold fallback.
  const gitignoreCoversDaily = effectiveIgnoreCoverage(workspaceRoot, `${MEMORY_DIR}/${DAILY_DIR}/.health-probe.md`, `${MEMORY_DIR}/${DAILY_DIR}/`);
  const jotsProbes = jotFiles.length > 0 ? jotFiles.map((file) => `.agents/jots/${file}`) : [".agents/jots/.health-probe.ndjson"];
  const gitignoreCoversJots = jotsProbes.every((probe) => effectiveIgnoreCoverage(workspaceRoot, probe, JOTS_GITIGNORE_ENTRY));

  const budget = resolveMemoryBudget(workspaceRoot);

  return {
    memoryMdChars,
    budget,
    gitignoreCoversDaily,
    gitignoreCoversJots,
    jotFileCount,
    dailyFileCount,
    memoryMdExists,
  };
}
