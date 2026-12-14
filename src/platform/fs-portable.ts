/*
<MODULE_CONTRACT>
<purpose>RFC-0073: portable executable-bit and link primitives — POSIX preserves chmod/symlink semantics; win32 uses junction/copy fallbacks or typed WIN32 refusals.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial portable fs primitives.</item>
</CHANGE_SUMMARY>
*/

import { chmod, copyFile, lstat, symlink } from "node:fs/promises";
import path from "node:path";
import { formatPlatformRefusal, platformRefusal } from "./platform.ts";

export async function chmodExecutable(filePath: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  // Windows executable activation does not depend on the POSIX mode bit; git-
  // tracked executables are pinned through git update-index where needed.
  if (platform === "win32") return;
  await chmod(filePath, 0o755);
}

function symlinkUnavailable(surface: string): Error {
  return new Error(
    formatPlatformRefusal(
      platformRefusal({
        id: "WIN32-SYMLINK-UNAVAILABLE",
        surface,
        reason: "file symlink creation requires Windows Developer Mode or elevation and copy semantics would not preserve the requested link behavior",
        remediation: "Enable Windows Developer Mode, run with the required privilege, or use a POSIX machine/WSL.",
      }),
    ),
  );
}

/**
 * Create a link portably. Directory targets use junctions on win32. File
 * targets first try a real symlink; when policy forbids it, copyFallback may
 * substitute a byte copy only for snapshot/materialization semantics. Live
 * link semantics refuse with WIN32-SYMLINK-UNAVAILABLE instead of degrading.
 */
export async function createPortableLink(
  target: string,
  linkPath: string,
  options: { copyFallback?: boolean; surface?: string; platform?: NodeJS.Platform } = {},
): Promise<"symlink" | "junction" | "copy"> {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") {
    await symlink(target, linkPath);
    return "symlink";
  }
  const statTarget = path.isAbsolute(target) ? target : path.resolve(path.dirname(linkPath), target);
  const targetStat = await lstat(statTarget).catch(() => null);
  if (targetStat?.isDirectory()) {
    await symlink(target, linkPath, "junction");
    return "junction";
  }
  try {
    await symlink(target, linkPath, "file");
    return "symlink";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!["EPERM", "ENOSYS", "ENOTSUP", "EACCES"].includes(code ?? "")) throw error;
    if (options.copyFallback === true && targetStat?.isFile()) {
      await copyFile(statTarget, linkPath);
      return "copy";
    }
    throw symlinkUnavailable(options.surface ?? "symlink");
  }
}
