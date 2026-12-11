/*
<MODULE_CONTRACT>
<purpose>RFC-0051 repo-local append-only telemetry JSONL storage rooted at the resolved git common directory, with fail-open writes and strict/tolerant line-level reads through WorkspaceIO.</purpose>
<non-goals><item>No destructive retention, network export, or cross-machine ingestion.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0051: line-level telemetry evidence reads for non-destructive legacy migration</item><item>RFC-0050: best-effort telemetry-health self-accounting for dropped writes</item><item>RFC-0051: common-git-dir telemetry append-only JSONL store</item></CHANGE_SUMMARY>
*/

import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

import type { WorkspaceIO } from "../types.ts";
import { validateTelemetryEvent, type TelemetryEvent, type TelemetryValidationIssue } from "./events.ts";

export const TELEMETRY_RELATIVE_DIR = path.join("forge", "telemetry", "events");
export const TELEMETRY_MIGRATED_RELATIVE_DIR = path.join("forge", "telemetry", "migrated", "events");
export const TELEMETRY_TOMBSTONES_RELATIVE_DIR = path.join("forge", "telemetry", "tombstones");
export const TELEMETRY_MIGRATIONS_RELATIVE_DIR = path.join("forge", "telemetry", "migrations");
export const TELEMETRY_RETENTION_RELATIVE_DIR = path.join("forge", "telemetry", "retention");
export const TELEMETRY_INGESTION_RELATIVE_DIR = path.join("forge", "telemetry", "ingestion");

export interface TelemetryWriteResult {
  written: number;
  warning?: string;
}

export interface TelemetryEventRecord {
  file: string;
  line: number;
  text: string;
  sha256: string;
  malformed: boolean;
  truncatedTail: boolean;
  parsed?: unknown;
  event?: TelemetryEvent;
  issues: TelemetryValidationIssue[];
}

export interface TelemetryRecordsReadResult {
  records: TelemetryEventRecord[];
  events: TelemetryEvent[];
  malformedLines: number;
  schemaInvalidLines: number;
  truncatedTail: boolean;
  issues: Array<TelemetryValidationIssue & { file: string; line: number }>;
  errors: string[];
  sourceFiles: Array<{ file: string; sha256: string; lines: number }>;
}

export interface TelemetryReadResult {
  events: TelemetryEvent[];
  records: TelemetryEventRecord[];
  malformedLines: number;
  schemaInvalidLines: number;
  truncatedTail: boolean;
  issues: Array<TelemetryValidationIssue & { file: string; line: number }>;
  errors: string[];
  sourceFiles: Array<{ file: string; sha256: string; lines: number }>;
}

export async function resolveTelemetryGitCommonDir(io: WorkspaceIO, cwd: string, timeoutMs = 1_000): Promise<string | undefined> {
  try {
    const result = await io.exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, timeoutMs });
    if (result.exitCode !== 0) return undefined;
    const resolved = result.stdout.trim();
    return resolved === "" ? undefined : path.resolve(resolved);
  } catch {
    return undefined;
  }
}

export function telemetryEventsDir(commonGitDir: string): string {
  return path.join(commonGitDir, TELEMETRY_RELATIVE_DIR);
}

export function telemetryMigratedEventsDir(commonGitDir: string): string {
  return path.join(commonGitDir, TELEMETRY_MIGRATED_RELATIVE_DIR);
}

export function telemetryTombstonesDir(commonGitDir: string): string {
  return path.join(commonGitDir, TELEMETRY_TOMBSTONES_RELATIVE_DIR);
}

export function telemetryMigrationsDir(commonGitDir: string): string {
  return path.join(commonGitDir, TELEMETRY_MIGRATIONS_RELATIVE_DIR);
}

export function telemetryRetentionDir(commonGitDir: string): string {
  return path.join(commonGitDir, TELEMETRY_RETENTION_RELATIVE_DIR);
}

export function telemetryIngestionDir(commonGitDir: string): string {
  return path.join(commonGitDir, TELEMETRY_INGESTION_RELATIVE_DIR);
}

async function appendRawEvents(io: WorkspaceIO, commonGitDir: string, events: readonly TelemetryEvent[]): Promise<number> {
  const grouped = new Map<string, TelemetryEvent[]>();
  for (const event of events) {
    const day = event.at.slice(0, 10);
    grouped.set(day, [...(grouped.get(day) ?? []), event]);
  }
  const dir = telemetryEventsDir(commonGitDir);
  await io.mkdir(dir);
  let written = 0;
  for (const [day, dayEvents] of grouped) {
    await io.appendFile(path.join(dir, `${day}.jsonl`), dayEvents.map((event) => JSON.stringify(event)).join("\n") + "\n");
    written += dayEvents.length;
  }
  return written;
}

/** Append events fail-open. A telemetry write failure is returned as a warning and never thrown into the observed command path. */
export async function appendTelemetryEvents(
  io: WorkspaceIO,
  cwd: string,
  events: readonly TelemetryEvent[],
  options: { selfAccountOnFailure?: boolean; commonGitDir?: string } = {},
): Promise<TelemetryWriteResult> {
  if (events.length === 0) return { written: 0 };
  let common = options.commonGitDir;
  if (common === undefined) {
    try {
      await io.stat(cwd);
    } catch {
      return { written: 0, warning: `telemetry skipped: workspace root ${cwd} no longer exists` };
    }
    common = await resolveTelemetryGitCommonDir(io, cwd);
  }
  if (common === undefined) return { written: 0, warning: "telemetry skipped: git common dir could not be resolved" };
  const validEvents: TelemetryEvent[] = [];
  let invalidCount = 0;
  for (const event of events) {
    if (validateTelemetryEvent(event).event !== undefined) validEvents.push(event);
    else invalidCount++;
  }
  if (invalidCount > 0) {
    const healthId = randomUUID();
    validEvents.push({
      schema: "forge/telemetry-event@1",
      eventId: healthId,
      kind: "telemetry-health",
      phase: "completed",
      at: new Date().toISOString(),
      product: events[0]?.product ?? "unknown",
      traceId: healthId,
      invocationId: healthId,
      actor: { type: "forge", name: "forge-telemetry-store" },
      outcome: "failure",
      usage: [{ name: "invalidTelemetryEvents", value: invalidCount, semantic: "count", unit: "count", source: "forge-runtime", fidelity: "derived" }],
      artifacts: [],
      redaction: "metadata-only",
      payload: { reasonClass: "schema-invalid" },
    });
  }
  if (validEvents.length === 0) return { written: 0, warning: `telemetry dropped ${invalidCount} schema-invalid event(s)` };
  let written = 0;
  try {
    written = await appendRawEvents(io, common, validEvents);
    return { written, ...(invalidCount > 0 ? { warning: `telemetry dropped ${invalidCount} schema-invalid event(s); self-accounted` } : {}) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const dropped = events.length - written;
    if (options.selfAccountOnFailure === false) {
      return { written, warning: `telemetry append failed: ${message}; dropped=${dropped}; accounting delegated to caller` };
    }
    const healthId = randomUUID();
    const health: TelemetryEvent = {
      schema: "forge/telemetry-event@1",
      eventId: healthId,
      kind: "telemetry-health",
      phase: "completed",
      at: new Date().toISOString(),
      product: events[0]?.product ?? "unknown",
      traceId: healthId,
      invocationId: healthId,
      actor: { type: "forge", name: "forge-telemetry-store" },
      outcome: "failure",
      usage: [{ name: "droppedTelemetryEvents", value: dropped, semantic: "count", unit: "count", source: "forge-runtime", fidelity: "derived" }],
      artifacts: [],
      redaction: "metadata-only",
      payload: { reasonClass: "append-failure", errorType: error instanceof Error ? error.name : "unknown" },
    };
    try {
      await appendRawEvents(io, common, [health]);
      return { written, warning: `telemetry append failed: ${message}; dropped=${dropped}; self-accounted as ${healthId}` };
    } catch (healthError) {
      const healthMessage = healthError instanceof Error ? healthError.message : String(healthError);
      return { written, warning: `telemetry append failed: ${message}; dropped=${dropped}; telemetry-health self-accounting also failed: ${healthMessage}` };
    }
  }
}

/** Tolerant line-level reader shared by validation, migration, retention, and export. */
export async function readTelemetryEventRecordsFromDir(io: WorkspaceIO, dir: string): Promise<TelemetryRecordsReadResult> {
  const result: TelemetryRecordsReadResult = { records: [], events: [], malformedLines: 0, schemaInvalidLines: 0, truncatedTail: false, issues: [], errors: [], sourceFiles: [] };
  let names: string[] = [];
  try {
    names = (await io.readdir(dir)).map((entry) => entry.name).filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.errors.push(`telemetry events dir unreadable: ${error instanceof Error ? error.message : String(error)}`);
    return result;
  }
  for (const name of names) {
    let text: string;
    try {
      text = await io.readFile(path.join(dir, name));
    } catch (error) {
      result.errors.push(`${name}: unreadable telemetry event file: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    result.sourceFiles.push({ file: name, sha256: createHash("sha256").update(text).digest("hex"), lines: text.split("\n").filter((line) => line !== "").length });
    const newlineTerminated = text.endsWith("\n");
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!;
      const record: TelemetryEventRecord = {
        file: name,
        line: index + 1,
        text: line,
        sha256: createHash("sha256").update(line).digest("hex"),
        malformed: false,
        truncatedTail: false,
        issues: [],
      };
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
        record.parsed = parsed;
      } catch {
        record.malformed = true;
        if (index === lines.length - 1 && !newlineTerminated) {
          record.truncatedTail = true;
          result.truncatedTail = true;
        } else {
          result.malformedLines++;
        }
        result.records.push(record);
        continue;
      }
      const validated = validateTelemetryEvent(parsed);
      if (validated.event) {
        record.event = validated.event;
        result.events.push(validated.event);
      } else {
        record.issues = validated.issues;
        result.schemaInvalidLines++;
        for (const issue of validated.issues) result.issues.push({ ...issue, file: name, line: index + 1 });
      }
      result.records.push(record);
    }
  }
  return result;
}

/** Tolerant reader for offline projections: valid records are returned, malformed complete lines are counted, and only an unterminated invalid final line is dropped as a crash tail. */
export async function readTelemetryEvents(io: WorkspaceIO, commonGitDir: string): Promise<TelemetryReadResult> {
  return await readTelemetryEventRecordsFromDir(io, telemetryEventsDir(commonGitDir));
}

/** Test/migration helper for non-primary event partitions such as migrated/events. */
export async function readTelemetryEventsFromDir(io: WorkspaceIO, dir: string): Promise<TelemetryReadResult> {
  return await readTelemetryEventRecordsFromDir(io, dir);
}
