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

export type TelemetryExportBundle = z.infer<typeof telemetryExportBundleSchema>;
