/*
<MODULE_CONTRACT>
<purpose>
PluginContext factory (Werkstatt RFC-1648) — every port enforces the manifest's
capability declarations at runtime. Omitted capabilities are default-deny: a
manifest without a capability block receives no filesystem write, no network, no
spawn, no git mutation. This is auditability, not a sandbox.
</purpose>
<non-goals><item>No static circumvention scan — that lives in the contract node.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
<item>RFC-1648 (WP-5): initial capability-enforcing context.</item>
</CHANGE_SUMMARY>
*/

import { access, lstat, mkdir, open, opendir, readFile, readdir, readlink, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { dirname, resolve as pathResolve, sep } from "node:path";
import { promisify } from "node:util";

import { CapabilityViolation, type PluginContext, type PluginManifest } from "./types.ts";
import { resolveSpawnPlan } from "../utils/spawn.ts";
import { createPortableLink } from "../platform/fs-portable.ts";

const execFileAsync = promisify(execFile);

export interface ContextHostServices {
  /** Repo/workspace root the plugin is scoped to. */
  workspaceRoot: string;
  /** Trusted runtime installation-closure root; defaults to <workspaceRoot>/node_modules. */
  runtimeClosureRoot?: string;
  bindings?: Record<string, unknown>;
  hooks?: {
    evidenceConsult?: PluginContext["evidence"]["consult"];
    registerNode?: PluginContext["contracts"]["registerNode"];
    invoke?: PluginContext["invoke"];
  };
}

/* Dual-use commands (tag/branch/config) are conservative-denied: listing refs
   belongs to for-each-ref plumbing, config reads to file parsing. A security
   boundary refuses false negatives at the cost of false-positive friction. */
const MUTATING_GIT_OPS = new Set(["commit", "push", "update-ref", "checkout", "reset", "rebase", "merge", "cherry-pick", "apply", "commit-tree", "tag", "branch", "am", "stash", "rm", "mv", "clean", "gc", "fetch", "pull", "clone", "init", "add", "notes", "replace", "filter-branch", "update-index", "write-tree", "symbolic-ref", "worktree", "reflog", "config"]);

/* Git global flags consuming a separate value token — the subcommand is the first
   positional after these are skipped. `--flag=value` forms self-skip. */
const GIT_VALUE_FLAGS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--exec-path"]);

export function gitSubcommand(args: string[]): string | undefined {
  let i = 0;
  while (i < args.length) {
    const a = args[i];
    if (GIT_VALUE_FLAGS.has(a)) {
      i += 2;
      continue;
    }
    if (a.startsWith("-")) {
      i += 1;
      continue;
    }
    return a;
  }
  return undefined;
}

/* Resolve the git COMMON dir without spawning git: in a primary checkout .git is the
   dir itself; in a worktree it is a pointer file (`gitdir: <common>/worktrees/<name>`)
   and the common dir is two levels up. Returns null when no git state exists. */
export async function resolveGitCommonDir(workspaceRoot: string): Promise<string | null> {
  const dotGit = pathResolve(workspaceRoot, ".git");
  try {
    const st = await lstat(dotGit);
    if (st.isDirectory()) return dotGit;
    if (!st.isFile()) return null;
  } catch {
    return null;
  }
  try {
    const content = await readFile(dotGit, "utf8");
    const m = content.match(/^gitdir:\s*(.+)$/m);
    if (!m) return null;
    const gitdirPath = pathResolve(workspaceRoot, m[1].trim());
    // <common>/worktrees/<name> — strip the two trailing segments with the
    // platform's own separator semantics. Splitting on "/" loses the drive
    // letter root of a win32 path and cannot represent UNC roots at all.
    const worktreesDir = dirname(gitdirPath);
    const commonDir = dirname(worktreesDir);
    if (commonDir === worktreesDir || worktreesDir === gitdirPath) return null;
    return commonDir;
  } catch {
    return null;
  }
}


/** Scoped WorkspaceIOPort factory — one implementation behind every filesystem-shaped
   port (workspace, primaryState, future state spaces). `root` is the sandbox root;
   `grant()` reports the effective grant per call so capability changes evaluate fresh;
   `onDeny` raises the capability violation with the caller's capability dimension. */
function makeScopedPort(
  root: string,
  grant: () => string,
  onDeny: (capability: string, detail: string) => never,
  capability: string,
) {
  const scopedTo = (p: string): string => {
    /* OBS-B-29: string-prefix containment is a traversal hole — with root
       /tmp/work, "../work-escape/secret" resolves to /tmp/work-escape/secret
       which carries /tmp/work as a STRING prefix while living outside it.
       Containment is a path-boundary property: the resolved path must BE the
       root or descend from it through a separator boundary. */
    const rootResolved = pathResolve(root);
    const resolved = pathResolve(root, p);
    /* sep-aware boundary: on win32 pathResolve yields backslashes, so a
       hardcoded "/" boundary would deny everything (fail-closed but broken)
       — the separator must be the platform's own. */
    const bounded = rootResolved.endsWith(sep) ? rootResolved : rootResolved + sep;
    if (resolved !== rootResolved && !resolved.startsWith(bounded)) {
      onDeny(capability, `path escape outside ${capability} root: ${p}`);
    }
    return resolved;
  };
  /* OBS-B-31/B-34 round-20: ancestor components must derive from the RESOLVED
     absolute path against the RESOLVED root — never by splitting the caller's
     raw input (absolute in-root inputs would validate the wrong ancestors),
     and the split must accept both separators: on win32 pathResolve yields
     backslashes, so a '/'-only split validates ZERO ancestors and the chain
     check degenerates into the final-component-only hole it exists to close. */
  const ancestorSegmentsOf = (abs: string): string[] => {
    const rootResolved = pathResolve(root);
    const rel = abs.slice(rootResolved.length).replace(/^[\\/]+/, "");
    return rel.split(/[\\/]/).filter((x) => x.length > 0 && x !== ".");
  };
  return {
    async readFile(p: string) {
      if (grant() === "none")
        onDeny(capability, `readFile requires a ${capability} grant (plugin holds ${capability}:none)`);
      return readFile(scopedTo(p), "utf8");
    },
    async writeFile(p: string, content: string) {
      if (grant() !== "readwrite")
        onDeny(
          capability,
          `writeFile requires ${capability}:readwrite (plugin holds ${capability}:${grant()})`,
        );
      const target = scopedTo(p);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    },
    async writeFileBytes(p: string, content: Uint8Array) {
      if (grant() !== "readwrite")
        onDeny(
          capability,
          `writeFileBytes requires ${capability}:readwrite (plugin holds ${capability}:${grant()})`,
        );
      const target = scopedTo(p);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    },
    async exists(p: string) {
      if (grant() === "none") return false;
      try {
        await access(scopedTo(p));
        return true;
      } catch {
        return false;
      }
    },
    async list(dir: string) {
      if (grant() === "none")
        onDeny(capability, `list requires a ${capability} grant (plugin holds ${capability}:none)`);
      return readdir(scopedTo(dir));
    },
    async readlink(p: string) {
      if (grant() === "none")
        onDeny(capability, `readlink requires a ${capability} grant (plugin holds ${capability}:none)`);
      const target = await readlink(scopedTo(p));
      // Plugin paths use the portable slash form on every host; native
      // junction/readlink answers on win32 must not leak separator shape.
      return target.replaceAll(sep, "/");
    },
    async symlink(target: string, linkPath: string) {
      if (grant() !== "readwrite")
        onDeny(
          capability,
          `symlink requires ${capability}:readwrite (plugin holds ${capability}:${grant()})`,
        );
      const scopedLink = scopedTo(linkPath);
      await createPortableLink(target, scopedLink, { surface: `plugin symlink ${linkPath}` });
    },
    async unlink(p: string) {
      if (grant() !== "readwrite")
        onDeny(
          capability,
          `unlink requires ${capability}:readwrite (plugin holds ${capability}:${grant()})`,
        );
      await unlink(scopedTo(p));
    },
    async readFileBytes(p: string) {
      if (grant() === "none")
        onDeny(
          capability,
          `readFileBytes requires a ${capability} grant (plugin holds ${capability}:none)`,
        );
      return new Uint8Array(await readFile(scopedTo(p)));
    },
    async writeFileBytesExclusive(p: string, content: Uint8Array) {
      if (grant() !== "readwrite")
        onDeny(
          capability,
          `writeFileBytesExclusive requires ${capability}:readwrite (plugin holds ${capability}:${grant()})`,
        );
      const abs = scopedTo(p);
      /* O_CREAT|O_EXCL|O_NOFOLLOW on the final component: the destination
         must not exist at all — a pre-planted symlink or file fails EEXIST —
         and a symlinked final component fails ELOOP. Ancestors are validated
         symlink-free immediately before creation; the residual swap window
         inside the create itself is documented (pure userland has no
         dirfd-pinned resolution). Parents are materialized as real
         directories first — writeFile's mkdir behavior mirrored. */
      const segsW = ancestorSegmentsOf(abs);
      let cur = pathResolve(root);
      for (const seg of segsW.slice(0, -1)) {
        cur = `${cur}${sep}${seg}`;
        try {
          const st = await lstat(cur);
          if (st.isSymbolicLink() || !st.isDirectory()) {
            throw new Error(`exclusive write refused: ancestor ${seg} of ${p} is not a stable directory`);
          }
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            await mkdir(cur, { recursive: true });
          } else {
            throw err;
          }
        }
      }
      const { constants } = await import("node:fs");
      const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
        (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);
      const fh = await open(abs, flags as number);
      try {
        await fh.writeFile(content);
      } finally {
        await fh.close();
      }
    },
    async readFileBytesNoFollow(p: string) {
      if (grant() === "none")
        onDeny(
          capability,
          `readFileBytesNoFollow requires a ${capability} grant (plugin holds ${capability}:none)`,
        );
      const abs = scopedTo(p);
      /* fd-pinning discipline with ancestor-chain validation (RFC-0059 OBS-B-25
         round 17): the final-component check alone is insufficient — an ancestor
         directory swapped to a symlink before open makes open AND lstat agree on
         an outside inode. Every workspace-relative ancestor component is
         lstat-validated symlink-free immediately BEFORE the open and re-validated
         by dev+ino identity AFTER the fd is pinned. A swap outside the window is
         caught as a symlink; inside it, as inode drift. Residual: a sub-microsecond
         race inherent to pure-userland path resolution — openat2(RESOLVE_NO_SYMLINKS)
         would close it but Node exposes no dirfd-relative open. Documented residual,
         narrowest feasible. */
      const segs = ancestorSegmentsOf(abs);
      const ancestorStats = async () => {
        const out: Array<{ dev: number; ino: number }> = [];
        let cur = pathResolve(root);
        for (const seg of segs.slice(0, -1)) {
          cur = `${cur}${sep}${seg}`;
          const st = await lstat(cur);
          if (st.isSymbolicLink() || !st.isDirectory()) {
            throw new Error(`nofollow read refused: ancestor ${seg} of ${p} is not a stable directory`);
          }
          out.push({ dev: st.dev, ino: st.ino });
        }
        return out;
      };
      const before = await ancestorStats();
      /* OBS-B-64 round-13: verify the final component is a regular non-symlink
         file BEFORE open — a pre-planted FIFO blocks forever in open instead
         of refusing fail-closed. The post-open re-verification below stays as
         the TOCTOU defense. */
      const preOpen = await lstat(abs);
      if (preOpen.isSymbolicLink() || !preOpen.isFile()) {
        throw new Error(`nofollow read refused: ${p} is not a regular file — pre-open check`);
      }
      const fh = await open(abs, "r");
      try {
        const after = await ancestorStats();
        if (before.length !== after.length || before.some((b, i) => b.dev !== after[i]!.dev || b.ino !== after[i]!.ino)) {
          throw new Error(`nofollow read refused: ancestor chain of ${p} drifted during open — concurrent swap suspected`);
        }
        const fst = await fh.stat();
        const lst = await lstat(abs);
        if (!fst.isFile() || lst.isSymbolicLink() || !lst.isFile() || fst.dev !== lst.dev || fst.ino !== lst.ino) {
          throw new Error(`nofollow read refused: ${p} is not a stable regular file`);
        }
        return new Uint8Array(await fh.readFile());
      } finally {
        await fh.close();
      }
    },
    async rename(from: string, to: string) {
      if (grant() !== "readwrite")
        onDeny(
          capability,
          `rename requires ${capability}:readwrite (plugin holds ${capability}:${grant()})`,
        );
      await rename(scopedTo(from), scopedTo(to));
    },
    async rm(p: string, opts?: { recursive?: boolean }) {
      if (grant() !== "readwrite")
        onDeny(
          capability,
          `rm requires ${capability}:readwrite (plugin holds ${capability}:${grant()})`,
        );
      await rm(scopedTo(p), { recursive: opts?.recursive ?? false, force: true });
    },
    async stat(p: string) {
      if (grant() === "none")
        onDeny(capability, `stat requires a ${capability} grant (plugin holds ${capability}:none)`);
      const st = await stat(scopedTo(p));
      return { size: st.size, mtimeMs: st.mtimeMs, isDirectory: st.isDirectory() };
    },
    async lstat(p: string) {
      if (grant() === "none")
        onDeny(capability, `lstat requires a ${capability} grant (plugin holds ${capability}:none)`);
      const st = await lstat(scopedTo(p));
      return { size: st.size, mtimeMs: st.mtimeMs, isDirectory: st.isDirectory(), isSymbolicLink: st.isSymbolicLink(), isFile: st.isFile() };
    },
    async readdir(p: string) {
      if (grant() === "none")
        onDeny(capability, `readdir requires a ${capability} grant (plugin holds ${capability}:none)`);
      const entries = await readdir(scopedTo(p), { withFileTypes: true });
      return entries.map((e) => ({ name: e.name, isFile: e.isFile(), isDirectory: e.isDirectory() }));
    },
    async readdirBounded(p: string, maxEntries: number) {
      if (grant() === "none")
        onDeny(capability, `readdirBounded requires a ${capability} grant (plugin holds ${capability}:none)`);
      /* OBS-B-44: the cap must be a non-negative finite integer BEFORE opening
         — NaN/Infinity comparisons never succeed, so an invalid cap would
         silently consume the entire directory while reporting truncated:false. */
      if (!Number.isFinite(maxEntries) || !Number.isInteger(maxEntries) || maxEntries < 0) {
        throw new Error(`readdirBounded refuses invalid cap ${maxEntries} — bounded enumeration requires a non-negative integer limit`);
      }
      const dir = await opendir(scopedTo(p));
      const entries: { name: string; isFile: boolean; isDirectory: boolean }[] = [];
      let truncated = false;
      try {
        for await (const e of dir) {
          if (entries.length >= maxEntries) {
            truncated = true;
            break;
          }
          entries.push({ name: e.name, isFile: e.isFile(), isDirectory: e.isDirectory() });
        }
      } finally {
        try {
          await dir.close();
        } catch {
          /* already closed by iterator completion */
        }
      }
      return { entries, truncated };
    },
    async mkdir(p: string) {
      if (grant() !== "readwrite")
        onDeny(
          capability,
          `mkdir requires ${capability}:readwrite (plugin holds ${capability}:${grant()})`,
        );
      await mkdir(scopedTo(p), { recursive: true });
    },
  };
}


/** Deferred-root space port — state spaces whose root resolves per call (the gitdir
   pointer can change across the process lifetime in theory, and context construction
   is synchronous). Each method resolves the root fresh and delegates to the shared
   scoped implementation. A null root (no git state) degrades reads to absent-shape
   and refuses writes with a plain error — never a capability violation, since the
   cause is topology, not grants. */
function makeDeferredSpacePort(
  capability: string,
  grant: () => string,
  onDeny: (capability: string, detail: string) => never,
  resolveRoot: () => Promise<string | null>,
) {
  const space = async () => {
    const root = await resolveRoot();
    if (root === null) return null;
    return makeScopedPort(root, grant, onDeny, capability);
  };
  const unreachable = (): never => {
    throw new Error(`${capability} unreachable: no git state resolvable from workspace`);
  };
  return {
    async readFile(p: string) {
      const s = await space();
      if (!s) throw new Error(`${capability} unreadable: no git state resolvable from workspace`);
      return s.readFile(p);
    },
    async writeFile(p: string, content: string) {
      const s = await space();
      if (!s) unreachable();
      return s!.writeFile(p, content);
    },
    async writeFileBytes(p: string, content: Uint8Array) {
      const s = await space();
      if (!s) unreachable();
      return s!.writeFileBytes(p, content);
    },
    async exists(p: string) {
      const s = await space();
      if (!s) return false;
      return s.exists(p);
    },
    async list(dir: string) {
      const s = await space();
      if (!s) throw new Error(`${capability} unreadable: no git state resolvable from workspace`);
      return s.list(dir);
    },
    async readlink(p: string) {
      const s = await space();
      if (!s) throw new Error(`${capability} unreadable: no git state resolvable from workspace`);
      return s.readlink(p);
    },
    async symlink(target: string, linkPath: string) {
      const s = await space();
      if (!s) unreachable();
      return s!.symlink(target, linkPath);
    },
    async unlink(p: string) {
      const s = await space();
      if (!s) unreachable();
      return s!.unlink(p);
    },
    async readFileBytes(p: string) {
      const s = await space();
      if (!s) throw new Error(`${capability} unreadable: no git state resolvable from workspace`);
      return s.readFileBytes(p);
    },
    async readFileBytesNoFollow(p: string) {
      const s = await space();
      if (!s) throw new Error(`${capability} unreadable: no git state resolvable from workspace`);
      const fn = (s as { readFileBytesNoFollow?: (x: string) => Promise<Uint8Array> }).readFileBytesNoFollow;
      if (typeof fn !== "function") {
        throw new Error(`${capability} nofollow read unavailable: underlying space cannot bind bytes to validated paths — fail closed`);
      }
      return fn.call(s, p);
    },
    async writeFileBytesExclusive(p: string, content: Uint8Array) {
      const s = await space();
      if (!s) unreachable();
      const fn = (s as { writeFileBytesExclusive?: (x: string, c: Uint8Array) => Promise<void> }).writeFileBytesExclusive;
      if (typeof fn !== "function") {
        throw new Error(`${capability} exclusive write unavailable: underlying space cannot pin exclusive creation — fail closed`);
      }
      return fn.call(s, p, content);
    },
    async rename(from: string, to: string) {
      const s = await space();
      if (!s) unreachable();
      return s!.rename(from, to);
    },
    async rm(p: string, opts?: { recursive?: boolean }) {
      const s = await space();
      if (!s) unreachable();
      return s!.rm(p, opts);
    },
    async stat(p: string) {
      const s = await space();
      if (!s) throw new Error(`${capability} unreadable: no git state resolvable from workspace`);
      return s.stat(p);
    },
    async lstat(p: string) {
      const s = await space();
      if (!s) throw new Error("deferred space unresolvable");
      return s.lstat(p);
    },
    async readdir(p: string) {
      const s = await space();
      if (!s) throw new Error(`${capability} unreadable: no git state resolvable from workspace`);
      return s.readdir(p);
    },
    /* OBS-C-25 final-round-5: types.ts states primaryState shares the workspace
       port method surface exactly — readdirBounded must delegate identically,
       resolving the underlying space per call and failing closed when no space
       resolves, never silently absent. */
    async readdirBounded(p: string, maxEntries: number) {
      const s = await space();
      if (!s) throw new Error(`${capability} unreadable: no git state resolvable from workspace`);
      if (typeof s.readdirBounded !== "function") throw new Error(`${capability} unreadable: underlying space lacks bounded enumeration`);
      return s.readdirBounded(p, maxEntries);
    },
    async mkdir(p: string) {
      const s = await space();
      if (!s) unreachable();
      return s!.mkdir(p);
    },
  };
}

/** Build a capability-enforcing PluginContext for one activated plugin. */
export function createPluginContext(manifest: PluginManifest, host: ContextHostServices): PluginContext {
  const caps = manifest.capabilities ?? {};
  const pid = manifest.id;
  const fsGrant = caps.filesystem ?? "none";

  const deny = (capability: string, detail: string): never => {
    throw new CapabilityViolation(capability, pid, detail);
  };

  return {
    ...(host.hooks?.invoke ? { invoke: host.hooks.invoke } : {}),
    workspace: makeScopedPort(host.workspaceRoot, () => fsGrant, deny, "filesystem"),
    cacheClone: makeScopedPort(
      pathResolve(host.workspaceRoot, "..", "systems-cache"),
      () => caps.cacheClone ?? "none",
      deny,
      "cacheClone",
    ),
    runtimeClosure: makeScopedPort(
      host.runtimeClosureRoot ?? pathResolve(host.workspaceRoot, "node_modules"),
      // Normalize unknown values down to none as defense in depth; manifest
      // verification rejects them first, and the port must remain read-only
      // even if a context is constructed around an unverified manifest.
      () => (caps.runtimeClosure === "read" ? "read" : "none"),
      deny,
      "runtimeClosure",
    ),
    primaryState: makeDeferredSpacePort(
      "primaryState",
      () => caps.primaryState ?? "none",
      deny,
      async () => {
        const common = await resolveGitCommonDir(host.workspaceRoot);
        if (!common) return null;
        // common is <primary>/.git — the space root is the primary checkout itself,
        // mirroring resolveWorkshopPaths primaryRoot semantics one-to-one.
        return dirname(common);
      },
    ),
    evidence: {
      consult: host.hooks?.evidenceConsult ?? (async () => ({ hit: false })),
    },
    contracts: {
      registerNode: host.hooks?.registerNode ?? (() => ({ ok: false as const, errors: ["contract registration unavailable in this host"] })),
    },
    bindings: {
      get<T>(key: string): T | undefined {
        return host.bindings?.[key] as T | undefined;
      },
      require<T>(key: string): T {
        const v = host.bindings?.[key];
        if (v === undefined) throw new Error(`required binding missing: ${key}`);
        return v as T;
      },
    },
    git: {
      async exec(args) {
        // Redirection flags escape the workspace scope for reads AND writes — refused outright.
        for (const a of args) {
          if (a === "-C" || a === "--git-dir" || a === "--work-tree" || a.startsWith("--git-dir=") || a.startsWith("--work-tree=")) {
            deny("filesystem", `git scope redirection refused: ${a}`);
          }
        }
        if (!caps.gitMutation) {
          const subcommand = gitSubcommand(args);
          if (subcommand && MUTATING_GIT_OPS.has(subcommand)) {
            deny(
              "gitMutation",
              `mutating git op refused: git ${subcommand} (plugin holds gitMutation:${caps.gitMutation ? "true" : "false"})`,
            );
          }
        }
        const gitPlan = resolveSpawnPlan("git", args);
        const { stdout } = await execFileAsync(gitPlan.command, gitPlan.args, {
          cwd: host.workspaceRoot,
          windowsVerbatimArguments: gitPlan.verbatim,
        });
        return stdout;
      },
    },
    process: {
      async spawn(cmd, args, opts) {
        const grant = caps.processSpawn;
        if (!grant) deny("processSpawn", `spawn refused: ${cmd} (plugin declares no processSpawn grant)`);
        if (Array.isArray(grant)) {
          /* OBS-C-22 final-round-2: platform-honest basename — Windows paths
             use backslashes and a node.exe basename, so splitting on '/' alone
             rejects a legitimate grant before execution. Normalize both
             separators and compare the .exe-stripped form too: a manifest
             granting [node] covers the platform's node.exe. */
          const base = cmd.split(/[\\/]/).pop() ?? cmd;
          const baseNoExe = base.replace(/\.exe$/i, "");
          if (!(grant.includes(cmd) || grant.includes(base) || grant.includes(baseNoExe))) {
            deny("processSpawn", `binary not in manifest allowlist: ${cmd} (allowlist: ${grant.join(", ")})`);
          }
        }
        const timeoutMs = opts?.timeoutMs ?? 120_000; // mandatory timeouts — hanging commands die as executor error
        try {
          const processPlan = resolveSpawnPlan(cmd, args);
          const { stdout, stderr } = await execFileAsync(processPlan.command, processPlan.args, {
            cwd: opts?.cwd ?? host.workspaceRoot,
            timeout: timeoutMs,
            maxBuffer: 16 * 1024 * 1024,
            windowsVerbatimArguments: processPlan.verbatim,
            /* RFC-0059 (OBS-B-2): an explicit env REPLACES inheritance — privacy-
               hardened children receive only the constructed allowlist. */
            ...(opts?.env ? { env: opts.env } : {}),
          });
          return { stdout, stderr, exitCode: 0 };
        } catch (err) {
          const e = err as { stdout?: string; stderr?: string; code?: number };
          return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", exitCode: typeof e.code === "number" ? e.code : 1 };
        }
      },
    },
    network: {
      async fetch(url, init) {
        if (!caps.network) deny("network", `fetch refused: ${url} (plugin holds network:${caps.network ? "true" : "false"})`);
        const res = await fetch(url, init);
        return { status: res.status, body: await res.text() };
      },
    },
    forgeState: {
      journal: {
        async tail(count) {
          if ((caps.forgeState ?? "none") === "none")
            deny("forgeState", `journal.tail requires forgeState:read (plugin holds forgeState:${caps.forgeState ?? "none"})`);
          const common = await resolveGitCommonDir(host.workspaceRoot);
          if (!common) return [];
          const journalPath = pathResolve(common, "forge", "journal.jsonl");
          let text: string;
          try {
            text = await readFile(journalPath, "utf8");
          } catch {
            return [];
          }
          const lines = text.split("\n").filter((l) => l.trim().length > 0);
          const records = [];
          for (const line of lines.slice(-count)) {
            try {
              records.push(JSON.parse(line));
            } catch {
              records.push({ event: "torn-line" });
            }
          }
          return records;
        },
        async size() {
          if ((caps.forgeState ?? "none") === "none")
            deny("forgeState", `journal.size requires forgeState:read (plugin holds forgeState:${caps.forgeState ?? "none"})`);
          const common = await resolveGitCommonDir(host.workspaceRoot);
          if (!common) return 0;
          try {
            const text = await readFile(pathResolve(common, "forge", "journal.jsonl"), "utf8");
            return text.split("\n").filter((l) => l.trim().length > 0).length;
          } catch {
            return 0;
          }
        },
      },
    },
    env: {
      get(key) {
        if (!(caps.envKeys ?? []).includes(key)) {
          deny(
            "env",
            `env key not declared in manifest envKeys: ${key} (declared: ${(caps.envKeys ?? []).join(", ") || "none"})`,
          );
        }
        return process.env[key];
      },
      declared(key) {
        return (caps.envKeys ?? []).includes(key);
      },
    },
    log: {
      info: (msg) => process.stderr.write(`[${pid}] ${msg}\n`),
      warn: (msg) => console.warn(`[${pid}] ${msg}`),
      error: (msg) => console.error(`[${pid}] ${msg}`),
    },
    paths: {
      resolve: (...parts) => pathResolve(host.workspaceRoot, ...parts),
      root: () => host.workspaceRoot,
      runtimeClosureRoot: () => host.runtimeClosureRoot ?? pathResolve(host.workspaceRoot, "node_modules"),
    },
  };
}
