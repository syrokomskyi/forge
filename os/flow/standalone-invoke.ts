/*
<MODULE_CONTRACT>
<purpose>Standalone invoke adapter for flow handlers (RFC-1545) — when no
kernel invoke port is present, generated-owner regeneration commands still
run by spawning `pnpm exec forge <command>` inside the session
worktree, allowlisted to the declared generated-path owners only.</purpose>
<non-goals>
  <item>No in-process dispatch — forge's standalone registry builder lives in bin/cli.ts and is not an os/ seam; the spawn contract keeps the adapter kernel-free (FORGE-AUTONOMY-01).</item>
  <item>No free-form command execution — only owner commands recovered from generated-path declarations/markers may run, and flow.integrate is excluded (no re-entrant recursion).</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>Spawn over in-process dispatch — the standalone CLI has no registry surface; `pnpm exec forge` resolves the worktree's own forge and plugins.</item>
  <item>The allowlist is caller-derived (verdict.owners) — classifyRebaseConflicts names only recovered/generated-marker owners.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-0045: self-binary fallback — the executing forge CLI is always-available validation authority outside business territory</item>
  <item>RFC-0045: trust-boundary containment — no product-local authority fallback inside business territory</item>
  <item>RFC-1545: standalone invoke adapter for declared-generated rebase conflict regeneration under the forge CLI</item>
  <item>RFC-1545: standalone generated-conflict regeneration in flow.integrate</item>
</CHANGE_SUMMARY>
*/

import type {
  ExecResult,
  ForgeFlagValue,
  ForgeInvokeCommand,
  WorkspaceIO,
} from "../../src/types.ts";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { authoritativeForgeBinaryForSync, businessDiscoverySync } from "../../src/business/runtime.ts";

/**
 * Self-binary fallback (RFC-0045): the forge CLI already executing is always
 * an available authority — exactly as authoritative as the in-process kernel
 * invoke — so validation capability never depends on a worktree install.
 * Resolves `<packageRoot>/bin/cli.js` relative to this module (published
 * layout: dist/os/flow → package root); null when unresolvable.
 */
export function selfForgeCliEntry(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Layout-dependent: dist/os/flow → ../../../bin/cli.js (published and
  // workspace build), src-layout os/flow → ../../bin/cli.js (vitest direct).
  for (const rel of [
    path.join(here, "..", "..", "..", "bin", "cli.js"),
    path.join(here, "..", "..", "bin", "cli.js"),
  ]) {
    if (existsSync(rel)) return rel;
  }
  return null;
}

/** Serialize the flag record to argv — `true` → `--key`, `false` → `--no-key`, strings/arrays → `--key value`. */
function flagArgs(flags?: Record<string, ForgeFlagValue>): string[] {
  const args: string[] = [];
  for (const [key, value] of Object.entries(flags ?? {})) {
    if (value === true) args.push(`--${key}`);
    else if (value === false) args.push(`--no-${key}`);
    else if (Array.isArray(value)) for (const v of value) args.push(`--${key}`, v);
    else args.push(`--${key}`, String(value));
  }
  return args;
}

/**
 * RFC-1545 AC-2: `ForgeInvokeCommand` for the standalone `forge` CLI —
 * resolves each allowlisted owner command through `pnpm exec forge`
 * spawned in the session worktree (the worktree's own dependency graph
 * decides which forge build and plugins answer). Non-allowlisted commands fail
 * closed; a spawn failure or non-zero exit surfaces as a ForgeInvokeResult
 * the caller escalates to FLOW-INT-02.
 */
export function standaloneInvoke(
  io: WorkspaceIO,
  worktreePath: string,
  allowedCommands: readonly string[],
): ForgeInvokeCommand {
  const allowlist = new Set(allowedCommands);
  return async (commandName, flags) => {
    if (commandName === "flow.integrate" || !allowlist.has(commandName)) {
      return {
        exitCode: 1,
        ok: false,
        summary: `${commandName} is not in the generated-owner allowlist — refusing standalone invocation`,
      };
    }
    let result: ExecResult;
    try {
      const discovery = businessDiscoverySync(worktreePath);
      const businessRoot = discovery.root;
      const authorityBinary = businessRoot === null ? null : authoritativeForgeBinaryForSync(worktreePath);
      // Trust boundary (RFC-0045 review rounds 0-1): inside business territory
      // a product's own dependency graph is never authority, and UNCERTAIN
      // discovery (an unparseable forge.yaml on the walk) proves nothing —
      // both fail closed. `pnpm exec forge` there would resolve a
      // product-local binary — forbidden — so the fallback exists only when
      // the path is proven outside business territory.
      if ((businessRoot !== null || discovery.uncertain) && authorityBinary === null) {
        return {
          exitCode: 1,
          ok: false,
          summary: `standalone invoke of ${commandName} refused: business territory is present or unprovable and no authority forge binary resolves at the business root`,
        };
      }
      const localBin = path.join(worktreePath, "node_modules", ".bin", "forge");
      const selfEntry = selfForgeCliEntry();
      // Outside business territory the authority order is: the worktree's own
      // install (product-pinned version, spawned directly — `pnpm exec` would
      // rewrite pnpm-lock.yaml as a side effect, F-0201), then the executing
      // CLI itself (never install-dependent), then pnpm resolution as the
      // legacy last resort.
      result = authorityBinary
        ? await io.exec(authorityBinary, [commandName, ...flagArgs(flags)], { cwd: worktreePath })
        : existsSync(localBin)
          ? await io.exec(localBin, [commandName, ...flagArgs(flags)], { cwd: worktreePath })
          : selfEntry !== null
            ? await io.exec(
                process.execPath,
                [selfEntry, commandName, ...flagArgs(flags)],
                { cwd: worktreePath },
              )
            : await io.exec(
                "pnpm",
                ["exec", "forge", commandName, ...flagArgs(flags)],
                { cwd: worktreePath },
              );
    } catch (error) {
      return {
        exitCode: 1,
        ok: false,
        summary: `standalone invoke of ${commandName} failed to spawn: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const exitCode = result.exitCode ?? 1;
    const tail = (result.stderr.trim() || result.stdout.trim()).split("\n").pop() ?? "";
    return {
      exitCode,
      ok: exitCode === 0,
      summary: tail || `exit ${exitCode}`,
    };
  };
}
