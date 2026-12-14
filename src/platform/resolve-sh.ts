/*
<MODULE_CONTRACT>
<purpose>RFC-0073: resolve the POSIX sh interpreter for shell-level lifecycle execution through the Git-for-Windows blessed toolchain chain.</purpose>
<non-goals><item>No MSYS2-standalone/Cygwin/BusyBox support and no silent fallback to cmd.exe.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial win32-aware sh resolution chain.</item>
</CHANGE_SUMMARY>
*/

import { existsSync } from "node:fs";
import path from "node:path";
import { currentPlatform, platformRefusal, type PlatformId, type PlatformRefusal } from "./platform.ts";

export interface ShResolution {
  resolved: string | null;
  source: "path" | "git-derived" | "well-known" | null;
  refusal: PlatformRefusal | null;
}

export interface ResolveShOptions {
  platform?: PlatformId;
  env?: NodeJS.ProcessEnv;
  exists?: (candidate: string) => boolean;
}

function executableNames(name: string, platform: PlatformId, env: NodeJS.ProcessEnv): string[] {
  if (platform !== "win32") return [name];
  if (/\.(?:exe|cmd|bat|com)$/i.test(name)) return [name];
  const exts = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  return exts.map((ext) => `${name}${ext.toLowerCase()}`);
}

function findOnPath(name: string, env: NodeJS.ProcessEnv, platform: PlatformId, exists: (candidate: string) => boolean): string | null {
  const p = platform === "win32" ? path.win32 : path.posix;
  for (const rawDir of (env.PATH ?? "").split(platform === "win32" ? ";" : ":")) {
    const dir = rawDir.replace(/^"|"$/g, "");
    if (!dir) continue;
    for (const fileName of executableNames(name, platform, env)) {
      const candidate = p.join(dir, fileName);
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

function deriveFromGit(gitExe: string, platform: PlatformId, exists: (candidate: string) => boolean): string | null {
  const p = platform === "win32" ? path.win32 : path.posix;
  let dir = p.dirname(gitExe);
  for (;;) {
    for (const rel of [p.join("usr", "bin", "sh.exe"), p.join("bin", "sh.exe")]) {
      const candidate = p.join(dir, rel);
      if (exists(candidate)) return candidate;
    }
    const parent = p.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Resolve sh. POSIX keeps the historical bare `sh` fast path byte-for-byte. */
export function resolveSh(options: ResolveShOptions = {}): ShResolution {
  const platform = options.platform ?? currentPlatform();
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  if (platform !== "win32") return { resolved: "sh", source: "path", refusal: null };

  const onPath = findOnPath("sh", env, platform, exists);
  if (onPath !== null) return { resolved: onPath, source: "path", refusal: null };

  const gitExe = findOnPath("git", env, platform, exists);
  if (gitExe !== null) {
    const derived = deriveFromGit(gitExe, platform, exists);
    if (derived !== null) return { resolved: derived, source: "git-derived", refusal: null };
  }

  const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], env.PROGRAMFILES].filter(
    (v): v is string => typeof v === "string" && v.length > 0,
  );
  const p = platform === "win32" ? path.win32 : path.posix;
  for (const root of roots) {
    for (const rel of [p.join("Git", "usr", "bin", "sh.exe"), p.join("Git", "bin", "sh.exe")]) {
      const candidate = p.join(root, rel);
      if (exists(candidate)) return { resolved: candidate, source: "well-known", refusal: null };
    }
  }

  return {
    resolved: null,
    source: null,
    refusal: platformRefusal({
      id: "WIN32-SH-UNRESOLVED",
      surface: "sh",
      reason: "no usable sh.exe was found on PATH, derived from git.exe, or under the Git-for-Windows installation roots",
      remediation: "Install or repair Git for Windows, then re-run the command.",
    }),
  };
}

export interface ShellSpawnResolution {
  shell: true | string | null;
  refusal: PlatformRefusal | null;
}

/** Shell value for Node's spawn `shell` option: true preserves the POSIX default; win32 uses Git-for-Windows sh. */
export function resolveShellForSpawn(options: ResolveShOptions = {}): ShellSpawnResolution {
  const platform = options.platform ?? currentPlatform();
  if (platform !== "win32") return { shell: true, refusal: null };
  const sh = resolveSh(options);
  return { shell: sh.resolved, refusal: sh.refusal };
}
