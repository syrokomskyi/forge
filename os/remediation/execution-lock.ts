/*
<MODULE_CONTRACT>
<purpose>RFC-0087 cooperative repository-scoped remediation execution heartbeat lease.</purpose>
<non-goals><item>Not a security boundary against a malicious same-user process.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial execution lock helpers.</item></CHANGE_SUMMARY>
*/

import { join } from "node:path";

import type { WorkspaceIO } from "../../src/types.ts";
import { commonGitDir } from "../flow/registry.ts";

export const EXECUTION_LOCK_STALE_MS = 10 * 60 * 1000;

export interface RemediationExecutionLock {
  schema: "forge/remediation-execution-lock@1";
  proposalId: string;
  proposalDigest: string;
  executionId: string;
  agent: string;
  startedAt: string;
  heartbeatAt: string;
  pid?: number;
}

export async function executionLockPath(workspaceRoot: string, io: WorkspaceIO): Promise<string> {
  return join(await commonGitDir(io, workspaceRoot), "forge", "remediation-execution.lock");
}

export async function readExecutionLock(workspaceRoot: string, io: WorkspaceIO): Promise<{ lock?: RemediationExecutionLock; malformed?: string; path: string }> {
  const path = await executionLockPath(workspaceRoot, io);
  try {
    const parsed = JSON.parse(await io.readFile(path)) as Partial<RemediationExecutionLock>;
    if (parsed.schema !== "forge/remediation-execution-lock@1" || typeof parsed.proposalId !== "string" || typeof parsed.proposalDigest !== "string" || typeof parsed.executionId !== "string" || typeof parsed.heartbeatAt !== "string") {
      return { path, malformed: "execution lock payload is malformed" };
    }
    return { path, lock: parsed as RemediationExecutionLock };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { path };
    return { path, malformed: (error as Error).message };
  }
}

export function executionLockFresh(lock: RemediationExecutionLock, now = Date.now()): boolean {
  const heartbeat = Date.parse(lock.heartbeatAt);
  return Number.isFinite(heartbeat) && now - heartbeat <= EXECUTION_LOCK_STALE_MS;
}

export async function writeExecutionLock(workspaceRoot: string, io: WorkspaceIO, lock: RemediationExecutionLock): Promise<void> {
  const path = await executionLockPath(workspaceRoot, io);
  await io.writeFileExclusive(path, `${JSON.stringify(lock, null, 2)}\n`);
}

export async function heartbeatExecutionLock(workspaceRoot: string, io: WorkspaceIO, lock: RemediationExecutionLock): Promise<void> {
  const path = await executionLockPath(workspaceRoot, io);
  await io.writeFile(path, `${JSON.stringify({ ...lock, heartbeatAt: new Date().toISOString() }, null, 2)}\n`);
}

export async function releaseExecutionLock(workspaceRoot: string, io: WorkspaceIO): Promise<void> {
  await io.rm(await executionLockPath(workspaceRoot, io));
}

/** Release only the exact cooperative lease a close attempt validated. */
export async function releaseExecutionLockIfMatches(workspaceRoot: string, io: WorkspaceIO, expected: RemediationExecutionLock): Promise<void> {
  const current = await readExecutionLock(workspaceRoot, io);
  const lock = current.lock;
  if (lock === undefined) return;
  const same = lock.proposalId === expected.proposalId && lock.proposalDigest === expected.proposalDigest &&
    lock.executionId === expected.executionId && lock.startedAt === expected.startedAt;
  if (same) await releaseExecutionLock(workspaceRoot, io);
}
