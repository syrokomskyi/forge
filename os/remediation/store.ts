/*
<MODULE_CONTRACT>
<purpose>RFC-0087 immutable per-record remediation event store and write serialization.</purpose>
<non-goals><item>No proposal derivation or command-result shaping.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial immutable event store.</item></CHANGE_SUMMARY>
*/

import { createHash, randomUUID } from "node:crypto";
import { join, relative } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import type { WorkspaceIO } from "../../src/types.ts";
import { ambientIo } from "../../src/utils/io.ts";
import { acquireStampLock } from "../core/stamp-lock.ts";
import { markLockReleased } from "../core/lock-holder.ts";
import { commonGitDir } from "../flow/registry.ts";
import { remediationEventSchema, type RemediationEvent, type RemediationEventType, type StoredRemediationEvent } from "./schemas.ts";

export const REMEDIATION_EVENTS_DIR = "docs/remediation/events";

export function sha256Text(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

async function walkYaml(io: WorkspaceIO, dir: string, out: string[]): Promise<void> {
  let entries;
  try { entries = await io.readdir(dir); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory) await walkYaml(io, path, out);
    else if (entry.isFile && entry.name.endsWith(".yaml")) out.push(path);
  }
}

export async function loadRemediationEvents(
  workspaceRoot: string,
  io: WorkspaceIO = ambientIo,
): Promise<{ events: StoredRemediationEvent[]; malformed: string[] }> {
  const root = join(workspaceRoot, REMEDIATION_EVENTS_DIR);
  const files: string[] = [];
  await walkYaml(io, root, files);
  const events: StoredRemediationEvent[] = [];
  const malformed: string[] = [];
  const ids = new Set<string>();
  for (const file of files.sort()) {
    const rel = relative(workspaceRoot, file).replaceAll("\\", "/");
    try {
      const content = await io.readFile(file);
      const parsed = remediationEventSchema.safeParse(parseYaml(content));
      if (!parsed.success) {
        malformed.push(`${rel}: schema-invalid remediation event`);
        continue;
      }
      if (ids.has(parsed.data.eventId)) {
        malformed.push(`${rel}: duplicate remediation event id ${parsed.data.eventId}`);
        continue;
      }
      const expected = `${parsed.data.eventType}-${parsed.data.eventId}.yaml`;
      if (!rel.endsWith(`/${expected}`)) {
        malformed.push(`${rel}: filename does not match eventType/eventId`);
        continue;
      }
      ids.add(parsed.data.eventId);
      events.push({ path: rel, sha256: sha256Text(content), event: parsed.data });
    } catch (error) {
      malformed.push(`${rel}: unreadable or invalid YAML (${(error as Error).message})`);
    }
  }
  events.sort((a, b) => a.event.occurredAt.localeCompare(b.event.occurredAt) || a.event.eventId.localeCompare(b.event.eventId));
  return { events, malformed };
}

export function remediationEventContent(event: RemediationEvent): string {
  return stringifyYaml(event, { indent: 2 });
}

export async function appendRemediationEvent(
  workspaceRoot: string,
  type: RemediationEventType,
  actor: string,
  payload: Record<string, unknown>,
  io: WorkspaceIO = ambientIo,
  now: Date = new Date(),
): Promise<StoredRemediationEvent> {
  const event: RemediationEvent = {
    schema: "forge/remediation-event@1",
    eventId: `rme-${randomUUID()}`,
    eventType: type,
    occurredAt: now.toISOString(),
    actor,
    payload,
  };
  remediationEventSchema.parse(event);
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dir = join(workspaceRoot, REMEDIATION_EVENTS_DIR, yyyy, mm);
  await io.mkdir(dir);
  const filename = `${type}-${event.eventId}.yaml`;
  const finalPath = join(dir, filename);
  const content = remediationEventContent(event);
  // The port's exclusive-create primitive is the immutability boundary: an
  // existing record is never overwritten, even when a caller races the same id.
  await io.writeFileExclusive(finalPath, content);
  const rel = relative(workspaceRoot, finalPath).replaceAll("\\", "/");
  return { path: rel, sha256: sha256Text(content), event };
}

export async function withRemediationWriteLock<T>(
  workspaceRoot: string,
  io: WorkspaceIO,
  fn: () => Promise<T>,
): Promise<T> {
  const common = await commonGitDir(io, workspaceRoot);
  const lockDir = join(common, "forge");
  await io.mkdir(lockDir);
  const lockPath = join(lockDir, "remediation-write.lock");
  const acquired = await acquireStampLock(lockPath);
  if (!acquired.acquired) throw new Error(`remediation write lock is held: ${lockPath}`);
  try {
    return await fn();
  } finally {
    if (acquired.held?.token !== undefined) {
      await markLockReleased(lockPath, { pid: acquired.held.pid, token: acquired.held.token }, new Date().toISOString());
    }
  }
}
