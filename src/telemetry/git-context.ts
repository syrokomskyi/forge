/*
<MODULE_CONTRACT>
<purpose>RFC-0050 bounded one-shot git telemetry context resolution: common telemetry root plus optional flow-session identity.</purpose>
<non-goals><item>No lifecycle policy, event schema, or write behavior.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0050: bounded shared git telemetry context resolution</item></CHANGE_SUMMARY>
*/

import path from "node:path";

import type { WorkspaceIO } from "../types.ts";
import { consumeTelemetryCaptureBudget } from "./correlation.ts";

export interface TelemetryGitContext {
  commonGitDir: string;
  branch?: string;
  sessionId?: string;
}

/** Session branch names carry `/`, which the telemetry identifier grammar deliberately excludes. */
export function telemetrySessionIdForBranch(branch: string): string | undefined {
  if (!/^auto\/session-[0-9]{6}-[0-9]{2}-[a-z0-9][a-z0-9-]{2,47}$/.test(branch)) return undefined;
  return branch.replaceAll("/", ":");
}

/** Resolve common git dir and current branch in one bounded git call; incapable hosts degrade to undefined. */
export async function resolveTelemetryGitContextWithinBudget(
  io: WorkspaceIO,
  cwd: string,
  budgetMs = 100,
): Promise<TelemetryGitContext | undefined> {
  return await consumeTelemetryCaptureBudget(budgetMs, async (budget) => {
    if (typeof io.exec !== "function") return undefined;
    try {
      const startedAt = Date.now();
      const timeoutMs = Math.max(1, Math.floor(budget * 0.8));
      const result = await io.exec(
        "git",
        ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        { cwd, timeoutMs },
      );
      if (result.exitCode !== 0) return undefined;
      const commonRaw = result.stdout.trim();
      if (commonRaw === "") return undefined;
      const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedAt));
      const branchResult = await io.exec("git", ["branch", "--show-current"], { cwd, timeoutMs: remainingMs }).catch(() => undefined);
      const branchRaw = branchResult?.exitCode === 0 ? branchResult.stdout.trim() : "";
      const branch = branchRaw === "" || branchRaw === "HEAD" ? undefined : branchRaw;
      return {
        commonGitDir: path.resolve(commonRaw),
        ...(branch === undefined ? {} : { branch }),
        ...(branch === undefined ? {} : { sessionId: telemetrySessionIdForBranch(branch) }),
      };
    } catch {
      return undefined;
    }
  }, { exempt: true }) ?? undefined;
}
