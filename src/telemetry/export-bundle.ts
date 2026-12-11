/*
<MODULE_CONTRACT>
<purpose>RFC-0051/RFC-0053 canonical curated telemetry export bundle schema shared by product export and control-plane ingestion.</purpose>
<non-goals><item>No raw event export, transport, federation routing, or control-plane aggregation behavior.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0051: curated export schema with migration provenance and explicit legacy-evidence accounting</item></CHANGE_SUMMARY>
*/

import { z } from "zod";

import {
  TELEMETRY_EVENT_KINDS,
  TELEMETRY_OUTCOMES,
  TELEMETRY_PHASES,
  TELEMETRY_USAGE_FIDELITIES,
  TELEMETRY_USAGE_SEMANTICS,
  TELEMETRY_USAGE_SOURCES,
  TELEMETRY_USAGE_UNITS,
} from "./events.ts";

export const TELEMETRY_EXPORT_SCHEMA = "forge/telemetry-export@1";

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
// Count-map keys are metadata vocabularies, not free strings: an unbounded key
// channel would let a bundle smuggle raw content or filesystem paths into the
// control plane. Keys are bounded content-free identifiers by construction.
const countMapKeySchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,80}$/);
const countMapSchema = z.record(countMapKeySchema, z.number().int().nonnegative());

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
    // Additive post-pilot coverage fields stay optional so previously valid
    // forge/telemetry-export@1 bundles remain schema-valid (additive evolution).
    terminalWithoutStart: z.number().int().nonnegative().optional(),
    legacyMigrated: z.number().int().nonnegative().optional(),
    legacyQuarantined: z.number().int().nonnegative().optional(),
    legacyUnmigrated: z.number().int().nonnegative().optional(),
    legacyMalformed: z.number().int().nonnegative().optional(),
  }).strict(),
  totals: z.object({
    byKind: countMapSchema,
    byPhase: countMapSchema,
    byOutcome: countMapSchema,
    measurementFidelity: countMapSchema.optional(),
    measurementSource: countMapSchema.optional(),
    measurementSemantic: countMapSchema.optional(),
  }).strict(),
  usage: z.array(z.object({
    name: z.string().regex(/^[a-z][A-Za-z0-9]{0,80}$/),
    value: z.number().finite(),
    semantic: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
    unit: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
    source: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,80}$/),
    fidelity: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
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
  }).strict().optional(),
  source: z.object({
    store: z.literal("<git-common-dir>/forge/telemetry/events"),
    rawExported: z.literal(false),
    files: z.array(z.object({
      partition: z.enum(["raw", "migrated"]).optional(),
      file: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/),
      sha256: sha256Schema,
      lines: z.number().int().nonnegative(),
    }).strict()),
    tombstones: z.array(z.object({ file: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/), sha256: sha256Schema, lines: z.number().int().nonnegative() }).strict()).optional(),
    migrations: z.array(z.object({ migrationId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,120}$/), status: z.enum(["started", "completed"]) }).strict()).optional(),
  }).strict(),
  provenance: z.object({
    exportCommand: z.literal("telemetry.export"),
    eventSchema: z.literal("forge/telemetry-event@1"),
    rawExported: z.literal(false),
    migrationIds: z.array(z.string()),
    tombstoneDigests: z.array(sha256Schema),
  }).strict().optional(),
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
  // Every covered event buckets into exactly one outcome value — its declared
  // outcome or the "missing" sentinel — so the outcome totals must reconcile
  // with coverage just like kind and phase totals.
  const byOutcomeTotal = Object.values(bundle.totals.byOutcome).reduce((sum, value) => sum + value, 0);
  if (byOutcomeTotal !== bundle.coverage.events) issues.push(`coverage.events ${bundle.coverage.events} does not match totals.byOutcome sum ${byOutcomeTotal}`);
  const migrations = bundle.source.migrations ?? [];
  const startedMigrations = migrations.filter((migration) => migration.status !== "completed");
  if (startedMigrations.length > 0) issues.push(`export contains non-completed migration provenance: ${startedMigrations.map((migration) => migration.migrationId).join(", ")}`);
  if (bundle.provenance !== undefined) {
    const sourceMigrationIds = migrations.map((migration) => migration.migrationId).sort();
    const provenanceMigrationIds = [...bundle.provenance.migrationIds].sort();
    if (JSON.stringify(sourceMigrationIds) !== JSON.stringify(provenanceMigrationIds)) issues.push("source migration ids do not match provenance migrationIds");
    const sourceTombstoneDigests = (bundle.source.tombstones ?? []).map((file) => file.sha256).sort();
    const provenanceTombstoneDigests = [...bundle.provenance.tombstoneDigests].sort();
    if (JSON.stringify(sourceTombstoneDigests) !== JSON.stringify(provenanceTombstoneDigests)) issues.push("source tombstone digests do not match provenance tombstoneDigests");
  }
  // Count-map keys and usage dimensions are closed metadata vocabularies, not
  // bounded free strings: a regex-valid key can still smuggle content or
  // secrets into the control plane, so every aggregate key and usage dimension
  // must resolve to the declared event/usage vocabularies.
  const keySets: Array<[string, Record<string, number> | undefined, readonly string[]]> = [
    ["totals.byKind", bundle.totals.byKind, TELEMETRY_EVENT_KINDS],
    ["totals.byPhase", bundle.totals.byPhase, TELEMETRY_PHASES],
    ["totals.byOutcome", bundle.totals.byOutcome, TELEMETRY_OUTCOMES],
    ["totals.measurementFidelity", bundle.totals.measurementFidelity, TELEMETRY_USAGE_FIDELITIES],
    ["totals.measurementSource", bundle.totals.measurementSource, TELEMETRY_USAGE_SOURCES],
    ["totals.measurementSemantic", bundle.totals.measurementSemantic, TELEMETRY_USAGE_SEMANTICS],
  ];
  for (const [label, map, vocabulary] of keySets) {
    if (map === undefined) continue;
    // "missing" is the declared aggregation sentinel for absent dimension
    // values — part of the closed vocabulary, never a zero-normalization.
    const allowed = new Set([...vocabulary, "missing"]);
    for (const key of Object.keys(map)) {
      if (!allowed.has(key)) issues.push(`${label} key ${JSON.stringify(key)} is outside the closed vocabulary`);
    }
  }
  const usageVocabularies: Array<[string, readonly string[]]> = [
    ["semantic", TELEMETRY_USAGE_SEMANTICS],
    ["unit", TELEMETRY_USAGE_UNITS],
    ["source", TELEMETRY_USAGE_SOURCES],
    ["fidelity", TELEMETRY_USAGE_FIDELITIES],
  ];
  for (const [index, measurement] of bundle.usage.entries()) {
    for (const [dimension, vocabulary] of usageVocabularies) {
      const value = measurement[dimension as keyof typeof measurement] as string;
      if (!(vocabulary as readonly string[]).includes(value)) issues.push(`usage.${index}.${dimension} ${JSON.stringify(value)} is outside the closed vocabulary`);
    }
  }
  const sourceLines = bundle.source.files.reduce((sum, file) => sum + file.lines, 0);
  if (sourceLines < bundle.coverage.events) issues.push(`source partition line count ${sourceLines} is below logical event count ${bundle.coverage.events}`);
  return issues;
}

export type TelemetryExportBundle = z.infer<typeof telemetryExportBundleSchema>;
