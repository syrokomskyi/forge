/*
<MODULE_CONTRACT>
<purpose>RFC-0077: resolve the forge CLI a child process should run. A managed
product never carries its own `node_modules/.bin/forge` (control-plane
policy), so callers must not assume one exists. Order: `FORGE_BIN` env →
the running forge (argv entry, then this package's own root) → the nearest
ancestor `node_modules/.bin/forge` → the workspace-local path.</purpose>
<non-goals>
  <item>Never falls back to `pnpm exec forge` — it re-resolves and may rewrite the lockfile (F-0201).</item>
  <item>No installation or materialisation of forge inside a product.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0077: forge CLI resolution for acceptance run probes</item>
</CHANGE_SUMMARY>
*/

import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface ForgeInvocation {
  /** Executable to spawn. */
  command: string;
  /** Arguments that precede the forge command name (the cli.js path when `command` is node). */
  prefixArgs: string[];
  /** Which rule produced the result — for diagnostics. */
  source: "env" | "argv" | "package" | "ancestor" | "workspace";
}

const FORGE_CLI_ENTRY = /[\\/]@warpgogol[\\/]forge[\\/](?:dist[\\/])?bin[\\/]cli\.js$/;

/** The `@warpgogol/forge` package root containing `fromDir`, or null. */
export function forgePackageRoot(
  fromDir: string,
  readFile: (p: string) => string | null = (p) => {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return null;
    }
  },
): string | null {
  let dir = resolve(fromDir);
  for (;;) {
    const raw = readFile(join(dir, "package.json"));
    if (raw !== null) {
      try {
        if ((JSON.parse(raw) as { name?: unknown }).name === "@warpgogol/forge") return dir;
      } catch {
        /* unparseable manifest — keep walking */
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function resolveForgeInvocation(options: {
  workspaceRoot: string;
  env?: Record<string, string | undefined>;
  argv?: readonly string[];
  execPath?: string;
  exists?: (path: string) => boolean;
  /** This module's directory — the package-root anchor (injectable for tests; null disables). */
  moduleDir?: string | null;
  packageRoot?: (fromDir: string) => string | null;
}): ForgeInvocation {
  const env = options.env ?? process.env;
  const argv = options.argv ?? process.argv;
  const execPath = options.execPath ?? process.execPath;
  const exists = options.exists ?? existsSync;
  const moduleDir =
    options.moduleDir === undefined ? dirname(fileURLToPath(import.meta.url)) : options.moduleDir;
  const findRoot = options.packageRoot ?? ((d: string) => forgePackageRoot(d));

  const fromEnv = env["FORGE_BIN"]?.trim();
  if (fromEnv) return { command: fromEnv, prefixArgs: [], source: "env" };

  const script = argv[1];
  if (script) {
    if (FORGE_CLI_ENTRY.test(script) && exists(script)) {
      return { command: execPath, prefixArgs: [script], source: "argv" };
    }
    if (basename(script) === "forge" && exists(script)) {
      return { command: script, prefixArgs: [], source: "argv" };
    }
  }

  if (moduleDir !== null) {
    const root = findRoot(moduleDir);
    if (root !== null) {
      const launcher = join(root, "bin", "cli.js");
      if (exists(launcher)) return { command: execPath, prefixArgs: [launcher], source: "package" };
    }
  }

  let dir = resolve(options.workspaceRoot);
  for (;;) {
    const candidate = join(dir, "node_modules", ".bin", "forge");
    if (exists(candidate)) return { command: candidate, prefixArgs: [], source: "ancestor" };
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return {
    command: join(resolve(options.workspaceRoot), "node_modules", ".bin", "forge"),
    prefixArgs: [],
    source: "workspace",
  };
}
