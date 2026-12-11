/*
<MODULE_CONTRACT>
<purpose>RFC-0051/RFC-0053 canonical curated telemetry export bundle schema shared by product export and control-plane ingestion.</purpose>
<non-goals><item>No raw event export, transport, federation routing, or control-plane aggregation behavior.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0051: curated export schema with migration provenance and explicit legacy-evidence accounting</item></CHANGE_SUMMARY>
*/

import { z } from "zod";

export const TELEMETRY_EXPORT_SCHEMA = "forge/telemetry-export@1";

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
const countMapSchema = z.record(z.string(), z.number().int().nonnegative());

export const telemetryExportBundleSchema = z.object({
  schema: z.literal(TELEMETRY_EXPORT_SCHEMA),
  generatedAt: z.string().datetime(),
  product: z.string().min(1),
  redaction: z.literal("metadata-only"),
  window: z.object({
    firstEventAt: z.string().datetime().nullable(),
    lastEventAt: z.string().datetime().nullable(),
  }).strict(),
  coverage: z.object({
    events: z.number().int().nonnegative(),
    missing: z.boolean(),
    malformedLines: z.number().int().nonnegative(),
    schemaInvalidLines: z.number().int().nonnegative(),
    validationIssues: z.number().int().nonnegative(),
    truncatedTail: z.boolean(),
    storeErrors: z.number().int().nonnegative(),
    terminalWithoutStart: z.number().int().nonnegative(),
    legacyMigrated: z.number().int().nonnegative(),
    legacyQuarantined: z.number().int().nonnegative(),
    legacyUnmigrated: z.number().int().nonnegative(),
    legacyMalformed: z.number().int().nonnegative(),
  }).strict(),
  totals: z.object({
    byKind: countMapSchema,
    byPhase: countMapSchema,
    byOutcome: countMapSchema,
    measurementFidelity: countMapSchema,
    measurementSource: countMapSchema,
    measurementSemantic: countMapSchema,
  }).strict(),
  usage: z.array(z.object({
    name: z.string().min(1),
    value: z.number().finite(),
    semantic: z.string().min(1),
    unit: z.string().min(1),
    source: z.string().min(1),
    fidelity: z.string().min(1),
  }).strict()),
  correlation: z.object({
    eventsWithSessionId: z.number().int().nonnegative(),
    eventsWithParentInvocationId: z.number().int().nonnegative(),
    commandEvents: z.number().int().nonnegative(),
    commandEventsWithSessionId: z.number().int().nonnegative(),
    sessionScopedEvents: z.number().int().nonnegative(),
    sessionCorrelationDefects: z.number().int().nonnegative(),
    exportRefusals: z.number().int().nonnegative(),
  }).strict().optional(),
  lossAccounting: z.object({
    telemetryHealthEvents: z.number().int().nonnegative(),
    droppedTelemetryEvents: z.number().int().nonnegative().nullable(),
    invalidTelemetryEvents: z.number().int().nonnegative().nullable(),
  }).strict(),
  source: z.object({
    store: z.literal("<git-common-dir>/forge/telemetry/events"),
    rawExported: z.literal(false),
    files: z.array(z.object({
      partition: z.enum(["raw", "migrated"]),
      file: z.string(),
      sha256: sha256Schema,
      lines: z.number().int().nonnegative(),
    }).strict()),
    tombstones: z.array(z.object({ file: z.string(), sha256: sha256Schema, lines: z.number().int().nonnegative() }).strict()),
    migrations: z.array(z.object({ migrationId: z.string(), status: z.enum(["started", "completed"]) }).strict()),
  }).strict(),
  provenance: z.object({
    exportCommand: z.literal("telemetry.export"),
    eventSchema: z.literal("forge/telemetry-event@1"),
    rawExported: z.literal(false),
    migrationIds: z.array(z.string()),
    tombstoneDigests: z.array(sha256Schema),
  }).strict(),
}).strict();


/** Semantic consistency checks beyond wire-schema shape; ingestion uses these to reject unproven or internally inconsistent curated evidence. */
export function telemetryExportBundleSemanticIssues(bundle: TelemetryExportBundle): string[] {
  const issues: string[] = [];
  const first = bundle.window.firstEventAt === null ? null : Date.parse(bundle.window.firstEventAt);
  const last = bundle.window.lastEventAt === null ? null : Date.parse(bundle.window.lastEventAt);
  if ((bundle.window.firstEventAt === null) !== (bundle.window.lastEventAt === null)) issues.push("export window must have both firstEventAt and lastEventAt or neither");
  if (first !== null && last !== null && first > last) issues.push("export window firstEventAt is after lastEventAt");
  if (last !== null && Date.parse(bundle.generatedAt) < last) issues.push("export generatedAt is before the last event in its declared window");
  if (bundle.coverage.missing && bundle.coverage.events > 0) issues.push("coverage.missing is true while event count is nonzero");
  if (!bundle.coverage.missing && bundle.coverage.events === 0) issues.push("coverage.missing is false while event count is zero");
  const byKindTotal = Object.values(bundle.totals.byKind).reduce((sum, value) => sum + value, 0);
  if (byKindTotal !== bundle.coverage.events) issues.push(`coverage.events ${bundle.coverage.events} does not match totals.byKind sum ${byKindTotal}`);
  const byPhaseTotal = Object.values(bundle.totals.byPhase).reduce((sum, value) => sum + value, 0);
  if (byPhaseTotal !== bundle.coverage.events) issues.push(`coverage.events ${bundle.coverage.events} does not match totals.byPhase sum ${byPhaseTotal}`);
  const startedMigrations = bundle.source.migrations.filter((migration) => migration.status !== "completed");
  if (startedMigrations.length > 0) issues.push(`export contains non-completed migration provenance: ${startedMigrations.map((migration) => migration.migrationId).join(", ")}`);
  const sourceMigrationIds = bundle.source.migrations.map((migration) => migration.migrationId).sort();
  const provenanceMigrationIds = [...bundle.provenance.migrationIds].sort();
  if (JSON.stringify(sourceMigrationIds) !== JSON.stringify(provenanceMigrationIds)) issues.push("source migration ids do not match provenance migrationIds");
  const sourceTombstoneDigests = bundle.source.tombstones.map((file) => file.sha256).sort();
  const provenanceTombstoneDigests = [...bundle.provenance.tombstoneDigests].sort();
  if (JSON.stringify(sourceTombstoneDigests) !== JSON.stringify(provenanceTombstoneDigests)) issues.push("source tombstone digests do not match provenance tombstoneDigests");
  const sourceLines = bundle.source.files.reduce((sum, file) => sum + file.lines, 0);
  if (sourceLines < bundle.coverage.events) issues.push(`source partition line count ${sourceLines} is below logical event count ${bundle.coverage.events}`);
  return issues;
}

export type TelemetryExportBundle = z.infer<typeof telemetryExportBundleSchema>;
