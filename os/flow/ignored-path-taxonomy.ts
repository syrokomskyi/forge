/*
<MODULE_CONTRACT>
<purpose>Single ignored-path taxonomy for worktree freeze, dirt classification, and removal protection (RFC-0082). Built-in rules classify durable evidence, regenerable output, machine-local process state, and fail-closed protected paths; consumer declarations may widen only regenerable/durable roots without weakening built-ins.</purpose>
<non-goals><item>No carry-over execution and no resident-process judgment — teardown machinery consumes these typed verdicts.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0082: ignored-path taxonomy authority and consumer declaration validation</item></CHANGE_SUMMARY>
*/

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

import type { WorkspaceIO } from "../../src/types.ts";

export type IgnoredPathClass =
  | "durable-evidence"
  | "regenerable"
  | "machine-local"
  | "protected";

export interface IgnoredPathVerdict {
  path: string;
  class: IgnoredPathClass;
  source: "builtin" | "consumer-binding" | "plugin" | "default-protected";
  remedy: "carry-over" | "remove" | "remove-after-process-scan" | "refuse";
  detail?: string;
}

export interface IgnoredPathDeclarations {
  regenerableCaches: string[];
  durableEvidence: string[];
  pluginRegenerableCaches: string[];
  pluginDurableEvidence: string[];
}

export class IgnoredPathTaxonomyConfigError extends Error {}

const REGENERABLE_ROOTS = new Set(["node_modules", ".turbo", "dist", "coverage", ".astro", ".forge-selfhost"]);
const PACKAGE_REGENERABLE_AT_INDEX_2 = new Set(["node_modules", ".turbo", "dist"]);
const MACHINE_LOCAL_ROOTS = [".rfc-locks/", ".werkstatt/locks/", ".git/forge/"] as const;
const MACHINE_LOCAL_LOCKFILE_NAMES = new Set(["pnpm-lock.yaml", "package-lock.json", "yarn.lock"]);
const BUILTIN_DURABLE_ROOTS = ["missions/", ".agents/memory/", ".agents/jots/"] as const;
const BUILTIN_DURABLE_FILES = [
  "docs/.index/checks/counters.jsonl",
  "docs/.index/checks/journal.jsonl",
] as const;

export function normalizeIgnoredRelativePath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

function pathOverlaps(a: string, b: string): boolean {
  const left = normalizeIgnoredRelativePath(a);
  const right = normalizeIgnoredRelativePath(b);
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

function underDeclaredRoot(path: string, root: string): boolean {
  const normalized = normalizeIgnoredRelativePath(path);
  const declared = normalizeIgnoredRelativePath(root);
  return normalized === declared || normalized.startsWith(`${declared}/`);
}

export function containsNodeModulesSegment(path: string): boolean {
  return normalizeIgnoredRelativePath(path).split("/").includes("node_modules");
}

export function isBuiltinRegenerablePath(path: string): boolean {
  const normalized = normalizeIgnoredRelativePath(path);
  const parts = normalized.split("/");
  if (REGENERABLE_ROOTS.has(parts[0] ?? "")) return true;
  if (parts[0] === "packages" && parts.length >= 3 && PACKAGE_REGENERABLE_AT_INDEX_2.has(parts[2] ?? "")) return true;
  return containsNodeModulesSegment(normalized);
}

function isBuiltinMachineLocalPath(path: string): boolean {
  const normalized = normalizeIgnoredRelativePath(path);
  const basename = normalized.split("/").pop() ?? "";
  if (MACHINE_LOCAL_LOCKFILE_NAMES.has(basename)) return false;
  const lockShape = basename.endsWith(".lock") ||
    /\.lock\.released\.[^/]+$/.test(basename) ||
    /\.lock\.break\.[^/]+$/.test(basename);
  return lockShape && MACHINE_LOCAL_ROOTS.some((root) => normalized.startsWith(root));
}

function isBuiltinDurableEvidencePath(path: string): boolean {
  const normalized = normalizeIgnoredRelativePath(path);
  if (BUILTIN_DURABLE_ROOTS.some((root) => normalized === root.slice(0, -1) || normalized.startsWith(root))) return true;
  if ((BUILTIN_DURABLE_FILES as readonly string[]).includes(normalized)) return true;
  const basename = normalized.split("/").pop() ?? "";
  return basename === "counters.jsonl";
}

function verdict(path: string, cls: IgnoredPathClass, source: IgnoredPathVerdict["source"], detail?: string): IgnoredPathVerdict {
  return {
    path,
    class: cls,
    source,
    remedy: cls === "durable-evidence"
      ? "carry-over"
      : cls === "regenerable"
        ? "remove"
        : cls === "machine-local"
          ? "remove-after-process-scan"
          : "refuse",
    ...(detail !== undefined ? { detail } : {}),
  };
}

export function validateIgnoredPathDeclarations(declarations: IgnoredPathDeclarations): void {
  const roots = [
    ...declarations.regenerableCaches.map((root) => ({ root, source: "consumer bindings.paths.regenerableCaches" })),
    ...declarations.durableEvidence.map((root) => ({ root, source: "consumer bindings.paths.durableEvidence" })),
    ...declarations.pluginRegenerableCaches.map((root) => ({ root, source: "plugin regenerableCaches" })),
    ...declarations.pluginDurableEvidence.map((root) => ({ root, source: "plugin durableEvidence" })),
  ];
  for (const { root, source } of roots) {
    const normalized = normalizeIgnoredRelativePath(root);
    if (normalized === "" || normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized) || normalized.split("/").includes("..")) {
      throw new IgnoredPathTaxonomyConfigError(`${source} entry '${root}' must be a repo-relative root inside the worktree`);
    }
  }
  const regenerable = [
    ...declarations.regenerableCaches.map((root) => ({ root, source: "consumer bindings.paths.regenerableCaches" })),
    ...declarations.pluginRegenerableCaches.map((root) => ({ root, source: "plugin regenerableCaches" })),
  ];
  for (const { root, source } of regenerable) {
    for (const durableRoot of BUILTIN_DURABLE_ROOTS) {
      if (pathOverlaps(root, durableRoot)) {
        throw new IgnoredPathTaxonomyConfigError(`${source} entry '${root}' overlaps built-in durable root '${durableRoot}'`);
      }
    }
    for (const durableFile of BUILTIN_DURABLE_FILES) {
      if (pathOverlaps(root, durableFile)) {
        throw new IgnoredPathTaxonomyConfigError(`${source} entry '${root}' overlaps built-in durable evidence '${durableFile}'`);
      }
    }
    for (const machineRoot of MACHINE_LOCAL_ROOTS) {
      if (pathOverlaps(root, machineRoot)) {
        throw new IgnoredPathTaxonomyConfigError(`${source} entry '${root}' overlaps built-in machine-local root '${machineRoot}'`);
      }
    }
  }
}

export function emptyIgnoredPathDeclarations(): IgnoredPathDeclarations {
  return {
    regenerableCaches: [],
    durableEvidence: [],
    pluginRegenerableCaches: [],
    pluginDurableEvidence: [],
  };
}

/** Read consumer declarations without making a missing/legacy forge.yaml an error — unmanaged fixtures keep built-ins only. */
export function readIgnoredPathDeclarations(worktreePath: string): IgnoredPathDeclarations {
  const empty = emptyIgnoredPathDeclarations();
  const configPath = join(worktreePath, "forge.yaml");
  if (!existsSync(configPath)) return empty;
  let parsed: unknown;
  try {
    parsed = parseYaml(readFileSync(configPath, "utf8"));
  } catch (error) {
    throw new IgnoredPathTaxonomyConfigError(`ignored-path declarations could not be loaded: ${error instanceof Error ? error.message : String(error)}`);
  }
  const bindings = typeof parsed === "object" && parsed !== null
    ? (parsed as { bindings?: { paths?: Record<string, unknown> } }).bindings
    : undefined;
  const paths = bindings?.paths;
  if (paths === undefined || typeof paths !== "object") return empty;
  const readArray = (key: "regenerableCaches" | "durableEvidence"): string[] => {
    const value = paths[key];
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
      throw new IgnoredPathTaxonomyConfigError(`bindings.paths.${key} must be an array of repo-relative strings`);
    }
    return value as string[];
  };
  const declarations = {
    regenerableCaches: readArray("regenerableCaches"),
    durableEvidence: readArray("durableEvidence"),
    pluginRegenerableCaches: [],
    pluginDurableEvidence: [],
  };
  validateIgnoredPathDeclarations(declarations);
  return declarations;
}

export function classifyIgnoredPath(path: string, declarations: IgnoredPathDeclarations = emptyIgnoredPathDeclarations()): IgnoredPathVerdict {
  const normalized = normalizeIgnoredRelativePath(path);
  validateIgnoredPathDeclarations(declarations);

  const durableBuiltin = isBuiltinDurableEvidencePath(normalized);
  const machineBuiltin = isBuiltinMachineLocalPath(normalized);
  const regenerableBuiltin = isBuiltinRegenerablePath(normalized);
  if (durableBuiltin) return verdict(normalized, "durable-evidence", "builtin", "mission, jot journal, counter, or session-memory evidence");
  if (machineBuiltin) return verdict(normalized, "machine-local", "builtin", "runtime-owned lock or pid state");
  if (regenerableBuiltin) return verdict(normalized, "regenerable", "builtin", "reproducible install/build output");

  const consumerDurable = declarations.durableEvidence.some((root) => underDeclaredRoot(normalized, root));
  const pluginDurable = declarations.pluginDurableEvidence.some((root) => underDeclaredRoot(normalized, root));
  if (consumerDurable) return verdict(normalized, "durable-evidence", "consumer-binding", "declared durableEvidence root");
  if (pluginDurable) return verdict(normalized, "durable-evidence", "plugin", "plugin-declared durableEvidence root");

  const consumerRegenerable = declarations.regenerableCaches.some((root) => underDeclaredRoot(normalized, root));
  const pluginRegenerable = declarations.pluginRegenerableCaches.some((root) => underDeclaredRoot(normalized, root));
  if (consumerRegenerable) return verdict(normalized, "regenerable", "consumer-binding", "declared regenerableCaches root");
  if (pluginRegenerable) return verdict(normalized, "regenerable", "plugin", "plugin-declared regenerableCaches root");

  return verdict(normalized, "protected", "default-protected", "unclassified ignored data");
}

/** Classify every path with the consumer declarations loaded from the worktree's forge.yaml. */
export async function classifyIgnoredPaths(
  worktreePath: string,
  paths: string[],
  io: WorkspaceIO,
): Promise<IgnoredPathVerdict[]> {
  // io is deliberately part of the contract: callers already operate through
  // the workspace port, and future plugin/root probing must not bypass it.
  void io;
  const declarations = readIgnoredPathDeclarations(worktreePath);
  return paths.map((path) => classifyIgnoredPath(path, declarations));
}

/** Convenience for freeze/removal callers that need only the reproducbility judgment. */
export function isRegenerableIgnoredPath(path: string, declarations?: IgnoredPathDeclarations): boolean {
  return classifyIgnoredPath(path, declarations).class === "regenerable";
}

export function joinWorktreeRelative(worktreePath: string, relative: string): string {
  return join(worktreePath, ...normalizeIgnoredRelativePath(relative).split("/"));
}
