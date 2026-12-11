/*
<MODULE_CONTRACT>
<purpose>RFC-0051 deterministic tiered telemetry retention, crash-safe rotation, and exact deletion/protection tombstones.</purpose>
<non-goals><item>No silent deletion, no export, and no rewriting of lines retained by policy.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0051: tiered retention and rotation</item></CHANGE_SUMMARY>
*/

import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { stringify as stringifyYaml } from "yaml";

import type { WorkspaceIO } from "../types.ts";
import { readTelemetryTombstones, telemetrySourceKey, type TelemetryTombstone } from "./migration.ts";
import {
  readTelemetryEventRecordsFromDir,
  telemetryEventsDir,
  telemetryMigratedEventsDir,
  telemetryRetentionDir,
  telemetryTombstonesDir,
  type TelemetryEventRecord,
} from "./store.ts";

export const TELEMETRY_HIGH_FREQUENCY_RETENTION_DAYS = 7;
export const TELEMETRY_LIFECYCLE_RETENTION_DAYS = 180;
const HIGH_FREQUENCY_KINDS = new Set(["model-request", "tool", "file", "network", "browser"]);

export interface TelemetryRotationResult {
  rotationId: string;
  dryRun: boolean;
  filesScanned: number;
  linesScanned: number;
  expired: number;
  retained: number;
  activeSessionProtected: number;
  invalidRetained: number;
  tombstones: number;
  manifestPath?: string;
  errors: string[];
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function expiryMs(kind: string, highFrequencyDays: number, lifecycleDays: number): number {
  return (HIGH_FREQUENCY_KINDS.has(kind) ? highFrequencyDays : lifecycleDays) * 86_400_000;
}

/** Rotate expired valid telemetry lines by atomic whole-file replacement; malformed/schema-invalid lines are retained for explicit migration/quarantine evidence. */
export async function rotateTelemetryEvidence(
  io: WorkspaceIO,
  commonGitDir: string,
  options: {
    now?: Date;
    dryRun?: boolean;
    activeSessionIds?: ReadonlySet<string>;
    highFrequencyDays?: number;
    lifecycleDays?: number;
  } = {},
): Promise<TelemetryRotationResult> {
  const now = options.now ?? new Date();
  const dryRun = options.dryRun === true;
  const highFrequencyDays = options.highFrequencyDays ?? TELEMETRY_HIGH_FREQUENCY_RETENTION_DAYS;
  const lifecycleDays = options.lifecycleDays ?? TELEMETRY_LIFECYCLE_RETENTION_DAYS;
  const activeSessionIds = options.activeSessionIds ?? new Set<string>();
  const rotationId = `rotation-${now.toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
  const result: TelemetryRotationResult = { rotationId, dryRun, filesScanned: 0, linesScanned: 0, expired: 0, retained: 0, activeSessionProtected: 0, invalidRetained: 0, tombstones: 0, errors: [] };
  const existingTombstones = await readTelemetryTombstones(io, commonGitDir);
  const protectedKeys = new Set(existingTombstones.tombstones.filter((tombstone) => tombstone.action === "active-session-protected").map((tombstone) => telemetrySourceKey(tombstone.source.file, tombstone.source.line, tombstone.source.sha256)));
  const expiredKeys = new Set(existingTombstones.tombstones.filter((tombstone) => tombstone.action === "retention-expired").map((tombstone) => telemetrySourceKey(tombstone.source.file, tombstone.source.line, tombstone.source.sha256)));
  const tombstones: TelemetryTombstone[] = [];
  const fileReports: Array<{ partition: string; file: string; expired: number; retained: number; protected: number; invalidRetained: number }> = [];

  for (const [partition, dir] of [["raw", telemetryEventsDir(commonGitDir)], ["migrated", telemetryMigratedEventsDir(commonGitDir)]] as const) {
    const read = await readTelemetryEventRecordsFromDir(io, dir);
    result.errors.push(...read.errors.map((message) => `${partition}: ${message}`));
    const byFile = new Map<string, TelemetryEventRecord[]>();
    for (const record of read.records) byFile.set(record.file, [...(byFile.get(record.file) ?? []), record]);
    for (const [file, records] of [...byFile.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      result.filesScanned += 1;
      result.linesScanned += records.length;
      const retainedRecords: TelemetryEventRecord[] = [];
      let expired = 0;
      let protectedCount = 0;
      let invalidRetained = 0;
      for (const record of records) {
        const key = telemetrySourceKey(record.file, record.line, record.sha256);
        if (record.event === undefined) {
          retainedRecords.push(record);
          invalidRetained += 1;
          continue;
        }
        if (record.event.sessionId !== undefined && activeSessionIds.has(record.event.sessionId)) {
          retainedRecords.push(record);
          protectedCount += 1;
          if (!protectedKeys.has(key) && !tombstones.some((tombstone) => telemetrySourceKey(tombstone.source.file, tombstone.source.line, tombstone.source.sha256) === key)) {
            tombstones.push({
              schema: "forge/telemetry-tombstone@1",
              tombstoneId: randomUUID(),
              at: now.toISOString(),
              action: "active-session-protected",
              reasonClass: "active-session",
              source: { file: record.file, line: record.line, sha256: record.sha256, eventId: record.event.eventId },
              provenance: { command: "telemetry.rotate", nonDestructive: true },
            });
          }
          continue;
        }
        const age = now.getTime() - Date.parse(record.event.at);
        if (Number.isFinite(age) && age > expiryMs(record.event.kind, highFrequencyDays, lifecycleDays)) {
          expired += 1;
          if (!expiredKeys.has(key)) {
            tombstones.push({
              schema: "forge/telemetry-tombstone@1",
              tombstoneId: randomUUID(),
              at: now.toISOString(),
              action: "retention-expired",
              reasonClass: "retention-policy",
              source: { file: record.file, line: record.line, sha256: record.sha256, eventId: record.event.eventId },
              provenance: { command: "telemetry.rotate", nonDestructive: true },
            });
          }
          continue;
        }
        retainedRecords.push(record);
      }
      result.expired += expired;
      result.retained += retainedRecords.length;
      result.activeSessionProtected += protectedCount;
      result.invalidRetained += invalidRetained;
      fileReports.push({ partition, file, expired, retained: retainedRecords.length, protected: protectedCount, invalidRetained });
      if (!dryRun && expired > 0) {
        const replacement = retainedRecords.map((record) => record.text).join("\n") + (retainedRecords.length === 0 ? "" : "\n");
        await io.writeFile(path.join(dir, file), replacement);
      }
    }
  }

  result.tombstones = tombstones.length;
  if (!dryRun) {
    if (tombstones.length > 0) {
      await io.appendFile(path.join(telemetryTombstonesDir(commonGitDir), `${rotationId}.jsonl`), tombstones.map((tombstone) => JSON.stringify(tombstone)).join("\n") + "\n");
    }
    const manifestPath = path.join(telemetryRetentionDir(commonGitDir), `${rotationId}.yaml`);
    await io.writeFile(manifestPath, stringifyYaml({
      schema: "forge/telemetry-retention@1",
      rotationId,
      createdAt: now.toISOString(),
      dryRun,
      policy: { highFrequencyDays, lifecycleDays },
      counts: {
        filesScanned: result.filesScanned,
        linesScanned: result.linesScanned,
        expired: result.expired,
        retained: result.retained,
        activeSessionProtected: result.activeSessionProtected,
        invalidRetained: result.invalidRetained,
        tombstones: result.tombstones,
      },
      files: fileReports,
      tombstoneSha256: tombstones.length === 0 ? null : sha256(tombstones.map((tombstone) => JSON.stringify(tombstone)).join("\n")),
    }));
    result.manifestPath = manifestPath;
  }
  return result;
}
