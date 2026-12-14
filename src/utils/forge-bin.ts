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
  <item>RFC-0078: createForgeChildEnv — a FORGE_BIN/PATH shim so shell-bound children (outcomeBuild/outcomeServe) run the same governing forge</item>
</CHANGE_SUMMARY>
*/

import {
  closeSync,
  existsSync,
  fchmodSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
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

export interface ForgeChildEnv {
  /** Environment for the child: FORGE_BIN and a PATH that resolves `forge` to the shim. */
  env: Record<string, string | undefined>;
  /** The invocation the shim forwards to; null when nothing resolvable was found. */
  invocation: ForgeInvocation | null;
  /** Removes the shim directory. Idempotent. */
  dispose(): void;
}

function shQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function pathKeyOf(env: Record<string, string | undefined>): string {
  return Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
}

/**
 * RFC-0078: environment for a shell-bound child that may itself call forge —
 * `outcomeBuild`/`outcomeServe` bindings and whatever they spawn (`forge …`,
 * `pnpm exec forge …`, or a resolver that honours FORGE_BIN). A managed
 * product has no `node_modules/.bin/forge`, so without this a bare `forge`
 * falls through to whatever PATH holds — a stale global install that cannot
 * resolve the control plane's plugins. The shim directory holds one `forge`
 * launcher that forwards to exactly the invocation `resolveForgeInvocation`
 * picks (RFC-0077 order), and is prepended to PATH; FORGE_BIN names it.
 * Never materialises forge inside the product: the shim lives under tmpdir.
 */
export function createForgeChildEnv(options: {
  workspaceRoot: string;
  baseEnv?: Record<string, string | undefined>;
  /** Injected invocation (tests); default resolves through resolveForgeInvocation. */
  invocation?: ForgeInvocation;
  platform?: NodeJS.Platform;
}): ForgeChildEnv {
  const baseEnv = options.baseEnv ?? process.env;
  const platform = options.platform ?? process.platform;
  const invocation =
    options.invocation ?? resolveForgeInvocation({ workspaceRoot: options.workspaceRoot, env: baseEnv });
  // The last-resort workspace path is a guess that does not exist in a
  // managed product; shimming it would only mask the real failure.
  if (invocation.source === "workspace" && !existsSync(invocation.command)) {
    return { env: { ...baseEnv }, invocation: null, dispose: () => {} };
  }
  const shimDir = mkdtempSync(join(tmpdir(), "forge-child-bin-"));
  const windows = platform === "win32";
  const shimPath = join(shimDir, windows ? "forge.cmd" : "forge");
  const shellBody = `#!/bin/sh\nexec ${[invocation.command, ...invocation.prefixArgs].map(shQuote).join(" ")} "$@"\n`;
  const shimPaths = [shimPath];
  const writeShim = (file: string, body: string, executable: boolean) => {
    const fd = openSync(file, "w");
    try {
      writeSync(fd, body);
      if (executable) fchmodSync(fd, 0o755);
    } finally {
      closeSync(fd);
    }
  };
  if (windows) {
    // Native Windows authoring executes shell bindings through Git-for-Windows
    // sh, while cmd/PowerShell resolution needs a .cmd companion. Publish both
    // forms from the same shim directory so a bare `forge` resolves to the
    // governing runtime in either shell. FORGE_BIN remains the conventional
    // .cmd executable name; direct-process callers still must use the platform
    // spawn seam because Windows scripts are not CreateProcess executables.
    writeShim(shimPath, `@echo off\r\n${[invocation.command, ...invocation.prefixArgs].map((a) => `"${a}"`).join(" ")} %*\r\n`, false);
    const shellShimPath = join(shimDir, "forge");
    writeShim(shellShimPath, shellBody, true);
    shimPaths.push(shellShimPath);
  } else {
    writeShim(shimPath, shellBody, true);
  }
  const pathKey = pathKeyOf(baseEnv);
  const currentPath = baseEnv[pathKey];
  const env: Record<string, string | undefined> = {
    ...baseEnv,
    FORGE_BIN: shimPath,
    [pathKey]: currentPath ? `${shimDir}${delimiter}${currentPath}` : shimDir,
  };
  let disposed = false;
  return {
    env,
    invocation,
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        for (const file of shimPaths) {
          try { unlinkSync(file); } catch { /* already removed */ }
        }
        rmdirSync(shimDir);
      } catch {
        /* already removed */
      }
    },
  };
}
