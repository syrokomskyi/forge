/*
<MODULE_CONTRACT>
<purpose>
RFC-1152 (Wave 2a): the standalone-CLI ambient WorkspaceIO adapter. Forge
helpers take an optional `io?: WorkspaceIO` — when absent, `resolveIo` returns
this ambient adapter so the standalone `forge` CLI keeps working without a
kernel context. Kernel callers (`forge/os` handlers) pass `context.io` through.
</purpose>
<non-goals>
  <item>Do not record WriteIntents — forge CLI has no execution-report surface.</item>
  <item>Do not enforce sync parity — WorkspaceIO is async-only; sync helpers stay ambient.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>createDefaultIO is deliberately unused — forge keeps a minimal ambient adapter for the standalone CLI.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-0028: ambient exclusive-create file primitive</item>
  <item>RFC-1152 Wave 2a: initial ambient adapter for forge standalone CLI.</item>
</CHANGE_SUMMARY>
*/

import {
  readFile as fsReadFile,
  mkdir as fsMkdir,
  rm as fsRm,
  readdir as fsReaddir,
  stat as fsStat,
  lstat as fsLstat,
  rename as fsRename,
  appendFile as fsAppendFile,
  copyFile as fsCopyFile,
  mkdtemp as fsMkdtemp,
  realpath as fsRealpath,
  glob as fsGlob,
  open as fsOpen,
  link as fsLink,
} from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import type { ExecOptions, ExecResult, WorkspaceIO } from "../types.ts";
import { writeFileAtomic } from "./fs-atomic.ts";
import { resolveSpawnPlan } from "./spawn.ts";

async function execImpl(command: string, args: string[], opts?: ExecOptions): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    // Bare names (pnpm/npm/sh) need PATHEXT resolution on Windows — .cmd
    // shims route through cmd.exe; unresolved names keep ENOENT semantics.
    const plan = resolveSpawnPlan(command, args);
    const child = spawn(plan.command, plan.args, {
      cwd: opts?.cwd,
      env: opts?.env ? { ...process.env, ...opts.env } : undefined,
      windowsVerbatimArguments: plan.verbatim,
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout?.on("data", (chunk) => {
      stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    child.stderr?.on("data", (chunk) => {
      stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    let timedOut = false;
    let forceTimer: NodeJS.Timeout | undefined;
    const timer = opts?.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill();
          forceTimer = setTimeout(() => {
            child.kill("SIGKILL");
          }, 1_000);
          forceTimer.unref?.();
        }, opts.timeoutMs)
      : undefined;
    timer?.unref?.();
    child.on("close", (exitCode) => {
      if (timer) clearTimeout(timer);
      if (forceTimer) clearTimeout(forceTimer);
      resolve({
        exitCode,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        ...(timedOut ? { timedOut: true } : {}),
      });
    });
    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      if (forceTimer) clearTimeout(forceTimer);
      reject(error);
    });
  });
}

/**
 * The ambient adapter — real fs, no intent recording. Used by forge helpers
 * when no `io` is injected (standalone `forge` CLI path).
 */
export const ambientIo: WorkspaceIO = {
  async readFile(path) {
    return fsReadFile(path, "utf8");
  },
  async readFileBytes(path) {
    return fsReadFile(path);
  },
  async readFileBytesPrefix(path, maxBytes) {
    const handle = await fsOpen(path, "r");
    try {
      const buffer = Buffer.alloc(maxBytes);
      let offset = 0;
      while (offset < maxBytes) {
        const { bytesRead } = await handle.read(buffer, offset, maxBytes - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      return new Uint8Array(buffer.subarray(0, offset));
    } finally {
      await handle.close();
    }
  },
  async exists(path) {
    try {
      await fsStat(path);
      return true;
    } catch {
      return false;
    }
  },
  async glob(pattern, opts) {
    const results: string[] = [];
    for await (const entry of fsGlob(pattern, { cwd: opts?.cwd })) {
      results.push(entry);
    }
    return results;
  },
  async readdir(path) {
    const entries = await fsReaddir(path, { withFileTypes: true });
    return entries.map((entry) => ({
      name: entry.name,
      isFile: entry.isFile(),
      isDirectory: entry.isDirectory(),
    }));
  },
  async stat(path) {
    const s = await fsStat(path);
    return { isFile: s.isFile(), isDirectory: s.isDirectory(), mtimeMs: s.mtimeMs, size: s.size };
  },
  async realpath(path) {
    return fsRealpath(path);
  },
  async writeFile(path, content) {
    await fsMkdir(dirname(path), { recursive: true });
    await writeFileAtomic(path, content);
  },
  async writeFileExclusive(path, content) {
    try {
      await fsMkdir(dirname(path), { recursive: true });
    } catch (error) {
      // Parent creation failure is not an exclusive-create refusal. In
      // particular, recursive mkdir can report raw EEXIST when the parent
      // path exists as a file; callers must never confuse that filesystem
      // failure with the destination payload already existing.
      throw new Error(
        `exclusive create parent directory is unavailable: ${dirname(path)}: ${(error as Error).message}`,
        { cause: error },
      );
    }
    const temporary = join(dirname(path), `.workspace-io-${process.pid}.${randomUUID()}.tmp`);
    let writingTemporary = true;
    let temporaryCreated = false;
    let temporaryForeign = false;
    let temporaryDisowned = false;
    let ownedInode = (_entry: { dev: number; ino: number }) => false;
    try {
      try {
        const handle = await fsOpen(temporary, "wx");
        temporaryCreated = true;
        try {
          let owned: { dev: number; ino: number };
          try {
            owned = await handle.stat();
          } catch (error) {
            temporaryDisowned = true;
            throw error;
          }
          ownedInode = (entry: { dev: number; ino: number }) =>
            entry.dev === owned.dev && entry.ino === owned.ino;
          await handle.writeFile(content);
        } finally {
          await handle.close();
        }
        let temporaryBeforePublication;
        try {
          temporaryBeforePublication = await fsLstat(temporary);
        } catch (error) {
          temporaryDisowned = true;
          throw error;
        }
        if (!ownedInode(temporaryBeforePublication)) {
          temporaryDisowned = true;
          throw new Error(`exclusive create temporary path was replaced before publication: ${temporary}`);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") temporaryForeign = true;
        throw error;
      }
      writingTemporary = false;
      await fsLink(temporary, path);
      let temporaryAfter;
      let published;
      try {
        [temporaryAfter, published] = await Promise.all([fsLstat(temporary), fsLstat(path)]);
      } catch (error) {
        temporaryDisowned = true;
        throw error;
      }
      if (!ownedInode(published)) {
        if (!ownedInode(temporaryAfter)) temporaryDisowned = true;
        throw new Error(`exclusive create could not verify published payload ownership: ${path}`);
      }
      if (!ownedInode(temporaryAfter)) {
        temporaryDisowned = true;
        throw new Error(`exclusive create temporary path was replaced after publication: ${temporary}`);
      }
    } catch (error) {
      if (temporaryForeign) {
        throw new Error(`exclusive create temporary path collision: ${temporary}`, {
          cause: error,
        });
      }
      if (!writingTemporary && (error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new Error(`exclusive create refuses to overwrite existing file: ${path}`);
      }
      throw error;
    } finally {
      if (temporaryCreated && !temporaryDisowned) {
        await fsRm(temporary, { force: true });
      }
    }
  },
  async appendFile(path, content) {
    await fsMkdir(dirname(path), { recursive: true });
    await fsAppendFile(path, content);
  },
  async mkdir(path) {
    await fsMkdir(path, { recursive: true });
  },
  async rm(path, opts) {
    await fsRm(path, { recursive: opts?.recursive ?? true, force: true });
  },
  async rename(src, dst) {
    await fsMkdir(dirname(dst), { recursive: true });
    await fsRename(src, dst);
  },
  async copyFile(src, dst) {
    await fsMkdir(dirname(dst), { recursive: true });
    await fsCopyFile(src, dst);
  },
  async mkdtemp(prefix) {
    return fsMkdtemp(prefix);
  },
  exec: execImpl,
};

/**
 * RFC-0028 capability floor: kernel hosts must provide exclusive creation
 * before a caller begins reserving governance identity or writing payloads.
 * Older JavaScript adapters fail explicitly instead of failing midway through
 * a reservation transaction.
 */
export function assertWriteFileExclusive(io: WorkspaceIO, caller: string): void {
  if (typeof (io as Partial<WorkspaceIO>).writeFileExclusive !== "function") {
    throw new Error(
      `${caller} requires WorkspaceIO.writeFileExclusive (RFC-0028); upgrade the kernel host adapter before invoking this command`,
    );
  }
}

/** Resolve the effective io for a helper: injected port or ambient default. */
export function resolveIo(io?: WorkspaceIO): WorkspaceIO {
  return io ?? ambientIo;
}
