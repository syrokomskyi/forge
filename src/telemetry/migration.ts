/*
<MODULE_CONTRACT>
<purpose>RFC-0051 non-destructive legacy telemetry evidence migration: classification, canonical copies, quarantine tombstones, and provenance manifests.</purpose>
<non-goals><item>No silent rewrite or deletion of historical raw event files; no destructive retention policy.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0051: non-destructive legacy telemetry migration and tombstone evidence</item></CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";

import type { WorkspaceIO } from "../types.ts";
import { validateTelemetryEvent, type TelemetryEvent } from "./events.ts";
import {
  readTelemetryEvents,
  readTelemetryEventsFromDir,
  telemetryMigratedEventsDir,
  telemetryMigrationsDir,
  telemetryTombstonesDir,
  type TelemetryEventRecord,
  type TelemetryReadResult,
} from "./store.ts";

export const TELEMETRY_TOMBSTONE_SCHEMA = "forge/telemetry-tombstone@1";
export const TELEMETRY_MIGRATION_SCHEMA = "forge/telemetry-migration@1";

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

export const telemetryTombstoneSchema = z.object({
  schema: z.literal(TELEMETRY_TOMBSTONE_SCHEMA),
  tombstoneId: z.string().min(1),
  at: z.string().datetime(),
  action: z.enum(["migrated", "quarantined", "retention-expired", "active-session-protected"]),
  reasonClass: z.enum(["legacy-pre-hardening-artifact-path", "legacy-unmigratable-schema", "retention-policy", "active-session"]),
  source: z.object({
    file: z.string().min(1),
    line: z.number().int().positive(),
    sha256: sha256Schema,
    eventId: z.string().min(1).optional(),
  }).strict(),
  migrationId: z.string().min(1).optional(),
  rotationId: z.string().min(1).optional(),
  replacementEventId: z.string().min(1).optional(),
  provenance: z.object({
    command: z.enum(["telemetry.migrate", "telemetry.rotate"]),
    nonDestructive: z.boolean(),
  }).strict(),
}).strict().superRefine((tombstone, context) => {
  const { action, provenance } = tombstone;
  const inconsistent = (message: string) => context.addIssue({ code: z.ZodIssueCode.custom, path: ["provenance"], message });
  if (action === "retention-expired" && (provenance.command !== "telemetry.rotate" || provenance.nonDestructive !== false)) {
    inconsistent("retention-expired tombstones must record telemetry.rotate with nonDestructive false");
  }
  if (action === "active-session-protected" && (provenance.command !== "telemetry.rotate" || provenance.nonDestructive !== true)) {
    inconsistent("active-session-protected tombstones must record telemetry.rotate with nonDestructive true");
  }
  if ((action === "migrated" || action === "quarantined") && (provenance.command !== "telemetry.migrate" || provenance.nonDestructive !== true)) {
    inconsistent("migration tombstones must record telemetry.migrate with nonDestructive true");
  }
  // Linkage identifiers are mandatory per action family: without them a
  // tombstone evades rotation orphan detection and migration manifest linkage.
  if ((action === "retention-expired" || action === "active-session-protected") && tombstone.rotationId === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["rotationId"], message: "retention tombstones must carry rotationId" });
  }
  if ((action === "migrated" || action === "quarantined") && tombstone.migrationId === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["migrationId"], message: "migration tombstones must carry migrationId" });
  }
  if (action === "migrated" && tombstone.replacementEventId === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["replacementEventId"], message: "migrated tombstones must reference the replacement event" });
  }
});

export type TelemetryTombstone = z.infer<typeof telemetryTombstoneSchema>;

export const telemetryMigrationManifestSchema = z.object({
  schema: z.literal(TELEMETRY_MIGRATION_SCHEMA),
  migrationId: z.string().min(1),
  status: z.enum(["started", "completed"]),
  createdAt: z.string().datetime(),
  completedAt: z.string().datetime().optional(),
  command: z.literal("telemetry.migrate"),
  nonDestructive: z.literal(true),
  sourceFiles: z.array(z.object({ file: z.string(), sha256: sha256Schema, lines: z.number().int().nonnegative() }).strict()),
  counts: z.object({
    scanned: z.number().int().nonnegative(),
    alreadyValid: z.number().int().nonnegative(),
    alreadyTombstoned: z.number().int().nonnegative(),
    migrated: z.number().int().nonnegative(),
    quarantined: z.number().int().nonnegative(),
    unmigratable: z.number().int().nonnegative(),
    malformedSkipped: z.number().int().nonnegative(),
  }).strict(),
  entries: z.array(z.object({
    source: z.object({ file: z.string(), line: z.number().int().positive(), sha256: sha256Schema, eventId: z.string().optional() }).strict(),
    action: z.enum(["migrated", "quarantined"]),
    reasonClass: z.enum(["legacy-pre-hardening-artifact-path", "legacy-unmigratable-schema"]),
    replacementEventId: z.string().optional(),
  }).strict()),
}).strict();

export type TelemetryMigrationManifest = z.infer<typeof telemetryMigrationManifestSchema>;

export interface TelemetryTombstoneReadResult {
  tombstones: TelemetryTombstone[];
  malformedLines: number;
  schemaInvalidLines: number;
  errors: string[];
  sourceFiles: Array<{ file: string; sha256: string; lines: number }>;
}

export interface TelemetryMigrationReadResult {
  manifests: TelemetryMigrationManifest[];
  malformedFiles: number;
  schemaInvalidFiles: number;
  errors: string[];
}

export interface TelemetryEvidenceReadResult {
  raw: TelemetryReadResult;
  migrated: TelemetryReadResult;
  tombstones: TelemetryTombstoneReadResult;
  migrations: TelemetryMigrationReadResult;
  events: TelemetryEvent[];
  legacy: {
    migrated: number;
    quarantined: number;
    unmigrated: number;
    malformed: number;
    tombstonedMalformed: number;
  };
  tombstoneBySource: Map<string, TelemetryTombstone>;
}

export function telemetrySourceKey(file: string, line: number, sha256: string): string {
  return `${file}:${line}:${sha256}`;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Read append-only tombstone JSONL. Unlike event files, tombstone file names are migration-scoped and need not be dates. */
export async function readTelemetryTombstones(io: WorkspaceIO, commonGitDir: string): Promise<TelemetryTombstoneReadResult> {
  const result: TelemetryTombstoneReadResult = { tombstones: [], malformedLines: 0, schemaInvalidLines: 0, errors: [], sourceFiles: [] };
  const dir = telemetryTombstonesDir(commonGitDir);
  let names: string[] = [];
  try {
    names = (await io.readdir(dir)).map((entry) => entry.name).filter((name) => name.endsWith(".jsonl")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.errors.push(`telemetry tombstones dir unreadable: ${error instanceof Error ? error.message : String(error)}`);
    return result;
  }
  for (const name of names) {
    let text: string;
    try {
      text = await io.readFile(path.join(dir, name));
    } catch (error) {
      result.errors.push(`${name}: unreadable telemetry tombstone file: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    result.sourceFiles.push({ file: name, sha256: sha256(text), lines: text.split("\n").filter((line) => line !== "").length });
    for (const line of text.split("\n")) {
      if (line === "") continue;
      try {
        const parsed = telemetryTombstoneSchema.safeParse(JSON.parse(line));
        if (parsed.success) result.tombstones.push(parsed.data);
        else result.schemaInvalidLines++;
      } catch {
        result.malformedLines++;
      }
    }
  }
  return result;
}

/** Read migration manifests. A started manifest is evidence of an interrupted migration, never silently treated as complete. */
export async function readTelemetryMigrationManifests(io: WorkspaceIO, commonGitDir: string): Promise<TelemetryMigrationReadResult> {
  const result: TelemetryMigrationReadResult = { manifests: [], malformedFiles: 0, schemaInvalidFiles: 0, errors: [] };
  const dir = telemetryMigrationsDir(commonGitDir);
  let names: string[] = [];
  try {
    names = (await io.readdir(dir)).map((entry) => entry.name).filter((name) => name.endsWith(".yaml")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.errors.push(`telemetry migrations dir unreadable: ${error instanceof Error ? error.message : String(error)}`);
    return result;
  }
  for (const name of names) {
    try {
      const parsedYaml = parseYaml(await io.readFile(path.join(dir, name))) as unknown;
      const parsed = telemetryMigrationManifestSchema.safeParse(parsedYaml);
      if (parsed.success) result.manifests.push(parsed.data);
      else result.schemaInvalidFiles++;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") result.errors.push(`${name}: unreadable migration manifest`);
      else result.malformedFiles++;
    }
  }
  return result;
}

/** Combine raw, migrated, tombstone, and migration-manifest evidence. Raw history remains untouched; canonical events are a read-time projection. */
export async function readTelemetryEvidence(io: WorkspaceIO, commonGitDir: string): Promise<TelemetryEvidenceReadResult> {
  const [raw, migrated, tombstones, migrations] = await Promise.all([
    readTelemetryEvents(io, commonGitDir),
    readTelemetryEventsFromDir(io, telemetryMigratedEventsDir(commonGitDir)),
    readTelemetryTombstones(io, commonGitDir),
    readTelemetryMigrationManifests(io, commonGitDir),
  ]);
  const tombstoneBySource = new Map<string, TelemetryTombstone>();
  for (const tombstone of tombstones.tombstones) {
    tombstoneBySource.set(telemetrySourceKey(tombstone.source.file, tombstone.source.line, tombstone.source.sha256), tombstone);
  }
  const eventsById = new Map<string, TelemetryEvent>();
  for (const event of raw.events) eventsById.set(event.eventId, event);
  for (const event of migrated.events) if (!eventsById.has(event.eventId)) eventsById.set(event.eventId, event);
  const legacy = { migrated: 0, quarantined: 0, unmigrated: 0, malformed: 0, tombstonedMalformed: 0 };
  for (const record of raw.records) {
    if (record.event !== undefined) continue;
    const tombstone = tombstoneBySource.get(telemetrySourceKey(record.file, record.line, record.sha256));
    if (record.malformed) {
      if (record.truncatedTail) continue;
      if (tombstone?.action === "quarantined") legacy.tombstonedMalformed++;
      else legacy.malformed++;
      continue;
    }
    if (tombstone?.action === "migrated") legacy.migrated++;
    else if (tombstone?.action === "quarantined") legacy.quarantined++;
    else legacy.unmigrated++;
  }
  return { raw, migrated, tombstones, migrations, events: [...eventsById.values()], legacy, tombstoneBySource };
}

function legacyArtifactMigration(parsed: unknown): unknown | undefined {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const event = structuredClone(parsed) as Record<string, unknown>;
  const artifacts = event["artifacts"];
  if (!Array.isArray(artifacts)) return undefined;
  for (const [index, artifact] of artifacts.entries()) {
    if (typeof artifact !== "object" || artifact === null || Array.isArray(artifact)) return undefined;
    const ref = artifact as Record<string, unknown>;
    const artifactPath = ref["path"];
    if (typeof artifactPath !== "string") return undefined;
    if (/^external-artifact\/[0-9a-f]{16}$/.test(artifactPath)) continue;
    const digest = ref["sha256"];
    if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) return undefined;
    artifacts[index] = { ...ref, path: `external-artifact/${digest.slice(0, 16)}` };
  }
  return event;
}

export interface TelemetryMigrationPlanEntry {
  record: TelemetryEventRecord;
  action: "migrated" | "quarantined";
  reasonClass: "legacy-pre-hardening-artifact-path" | "legacy-unmigratable-schema";
  replacementEvent?: TelemetryEvent;
}

export interface TelemetryMigrationResult {
  migrationId: string | null;
  dryRun: boolean;
  plan: TelemetryMigrationPlanEntry[];
  counts: TelemetryMigrationManifest["counts"];
  manifestPath?: string;
  warnings: string[];
}

function migrationIdFor(entries: readonly TelemetryMigrationPlanEntry[]): string {
  const keys = entries.map((entry) => telemetrySourceKey(entry.record.file, entry.record.line, entry.record.sha256)).sort().join("\n");
  return `migration-${sha256(keys).slice(0, 16)}`;
}

function tombstoneFor(entry: TelemetryMigrationPlanEntry, migrationId: string, at: string): TelemetryTombstone {
  const key = telemetrySourceKey(entry.record.file, entry.record.line, entry.record.sha256);
  const eventId = typeof (entry.record.parsed as Record<string, unknown> | undefined)?.["eventId"] === "string"
    ? (entry.record.parsed as Record<string, unknown>)["eventId"] as string
    : undefined;
  return {
    schema: TELEMETRY_TOMBSTONE_SCHEMA,
    tombstoneId: `tb-${sha256(key).slice(0, 16)}`,
    at,
    action: entry.action,
    reasonClass: entry.reasonClass,
    source: { file: entry.record.file, line: entry.record.line, sha256: entry.record.sha256, ...(eventId === undefined ? {} : { eventId }) },
    migrationId,
    ...(entry.replacementEvent === undefined ? {} : { replacementEventId: entry.replacementEvent.eventId }),
    provenance: { command: "telemetry.migrate", nonDestructive: true },
  };
}

/**
 * Plan and optionally apply non-destructive legacy migration. The raw JSONL files are never edited;
 * canonical copies land in migrated/events and each original line receives an exact file+line+digest tombstone.
 */
export async function migrateLegacyTelemetryEvidence(
  io: WorkspaceIO,
  commonGitDir: string,
  options: { dryRun?: boolean; quarantineUnmigratable?: boolean; now?: Date } = {},
): Promise<TelemetryMigrationResult> {
  const dryRun = options.dryRun === true;
  const evidence = await readTelemetryEvidence(io, commonGitDir);
  const startedMigrationIds = new Set(evidence.migrations.manifests.filter((manifest) => manifest.status === "started").map((manifest) => manifest.migrationId));
  const plan: TelemetryMigrationPlanEntry[] = [];
  let alreadyValid = 0;
  let alreadyTombstoned = 0;
  let unmigratable = 0;
  let malformedSkipped = 0;
  for (const record of evidence.raw.records) {
    if (record.event !== undefined) {
      alreadyValid++;
      continue;
    }
    if (record.malformed) {
      if (!record.truncatedTail) malformedSkipped++;
      continue;
    }
    const key = telemetrySourceKey(record.file, record.line, record.sha256);
    const existingTombstone = evidence.tombstoneBySource.get(key);
    if (existingTombstone !== undefined && (existingTombstone.migrationId === undefined || !startedMigrationIds.has(existingTombstone.migrationId))) {
      alreadyTombstoned++;
      continue;
    }
    const candidate = legacyArtifactMigration(record.parsed);
    const validated = candidate === undefined ? { event: undefined, issues: [] } : validateTelemetryEvent(candidate);
    if (validated.event !== undefined) {
      plan.push({ record, action: "migrated", reasonClass: "legacy-pre-hardening-artifact-path", replacementEvent: validated.event });
    } else if (options.quarantineUnmigratable === true) {
      plan.push({ record, action: "quarantined", reasonClass: "legacy-unmigratable-schema" });
    } else {
      unmigratable++;
    }
  }
  const counts: TelemetryMigrationManifest["counts"] = {
    scanned: evidence.raw.records.length,
    alreadyValid,
    alreadyTombstoned,
    migrated: plan.filter((entry) => entry.action === "migrated").length,
    quarantined: plan.filter((entry) => entry.action === "quarantined").length,
    unmigratable,
    malformedSkipped,
  };
  if (plan.length === 0) return { migrationId: null, dryRun, plan, counts, manifestPath: undefined, warnings: [] };
  const migrationId = migrationIdFor(plan);
  if (dryRun) return { migrationId, dryRun, plan, counts, manifestPath: undefined, warnings: [] };

  const now = (options.now ?? new Date()).toISOString();
  const manifest: TelemetryMigrationManifest = {
    schema: TELEMETRY_MIGRATION_SCHEMA,
    migrationId,
    status: "started",
    createdAt: now,
    command: "telemetry.migrate",
    nonDestructive: true,
    sourceFiles: evidence.raw.sourceFiles,
    counts,
    entries: plan.map((entry) => ({
      source: {
        file: entry.record.file,
        line: entry.record.line,
        sha256: entry.record.sha256,
        ...(typeof (entry.record.parsed as Record<string, unknown> | undefined)?.["eventId"] === "string"
          ? { eventId: (entry.record.parsed as Record<string, unknown>)["eventId"] as string }
          : {}),
      },
      action: entry.action,
      reasonClass: entry.reasonClass,
      ...(entry.replacementEvent === undefined ? {} : { replacementEventId: entry.replacementEvent.eventId }),
    })),
  };
  const migrationDir = telemetryMigrationsDir(commonGitDir);
  const manifestPath = path.join(migrationDir, `${migrationId}.yaml`);
  await io.mkdir(migrationDir);
  await io.writeFile(manifestPath, stringifyYaml(manifest));

  const migratedDir = telemetryMigratedEventsDir(commonGitDir);
  await io.mkdir(migratedDir);
  const existingMigratedIds = new Set(evidence.migrated.events.map((event) => event.eventId));
  const byDay = new Map<string, TelemetryEvent[]>();
  for (const entry of plan) {
    if (entry.replacementEvent === undefined || existingMigratedIds.has(entry.replacementEvent.eventId)) continue;
    const day = entry.replacementEvent.at.slice(0, 10);
    byDay.set(day, [...(byDay.get(day) ?? []), entry.replacementEvent]);
  }
  for (const [day, events] of byDay) {
    await io.appendFile(path.join(migratedDir, `${day}.jsonl`), events.map((event) => JSON.stringify(event)).join("\n") + "\n");
  }

  const tombstoneDir = telemetryTombstonesDir(commonGitDir);
  await io.mkdir(tombstoneDir);
  const existingMigrationTombstoneKeys = new Set(
    evidence.tombstones.tombstones
      .filter((tombstone) => tombstone.migrationId === migrationId)
      .map((tombstone) => telemetrySourceKey(tombstone.source.file, tombstone.source.line, tombstone.source.sha256)),
  );
  const tombstones = plan
    .map((entry) => tombstoneFor(entry, migrationId, now))
    .filter((tombstone) => !existingMigrationTombstoneKeys.has(telemetrySourceKey(tombstone.source.file, tombstone.source.line, tombstone.source.sha256)));
  if (tombstones.length > 0) {
    await io.appendFile(path.join(tombstoneDir, `${migrationId}.jsonl`), tombstones.map((tombstone) => JSON.stringify(tombstone)).join("\n") + "\n");
  }

  const completed: TelemetryMigrationManifest = { ...manifest, status: "completed", completedAt: new Date().toISOString() };
  await io.writeFile(manifestPath, stringifyYaml(completed));
  return { migrationId, dryRun, plan, counts, manifestPath, warnings: [] };
}
