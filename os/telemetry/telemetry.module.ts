/*
<MODULE_CONTRACT>
<purpose>RFC-0051 telemetry validation, non-destructive legacy migration, and curated metadata-only export commands over repo-local evidence.</purpose>
<non-goals><item>No raw-event export, network ingestion, or destructive retention.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0051: legacy migration semantics and strict evidence validation</item><item>RFC-0051: telemetry validate and curated export commands</item></CHANGE_SUMMARY>
*/

import { randomUUID } from "node:crypto";
import path from "node:path";
import { stringify as stringifyYaml } from "yaml";

import type { ForgeModule } from "../../src/forge-module.ts";
import type { ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../../src/types.ts";
import { telemetryExportBundleSchema, type TelemetryExportBundle } from "../../src/telemetry/export-bundle.ts";
import type { TelemetryEvent } from "../../src/telemetry/events.ts";
import { migrateLegacyTelemetryEvidence, readTelemetryEvidence, telemetrySourceKey, type TelemetryEvidenceReadResult } from "../../src/telemetry/migration.ts";
import { rotateTelemetryEvidence, validateTelemetryRetentionManifests } from "../../src/telemetry/retention.ts";
import { ingestTelemetryExportBundle } from "../../src/telemetry/ingestion.ts";
import { buildTelemetryCrossProductReport } from "../../src/telemetry/report.ts";
import { telemetrySessionIdForBranch } from "../../src/telemetry/git-context.ts";
import { appendTelemetryWithinBudget, readTelemetryProductName } from "../../src/telemetry/producer.ts";
import { currentTelemetryCorrelation } from "../../src/telemetry/capture.ts";
import { resolveTelemetryGitCommonDir, telemetryRetentionDir } from "../../src/telemetry/store.ts";
import { ambientIo } from "../../src/utils/io.ts";
import { readRegistry } from "../flow/registry.ts";
import { withFlowLock } from "../flow/locks.ts";
import { resolveProductTarget } from "../../src/business/targeting.ts";
import { businessDiscoverySync } from "../../src/business/runtime.ts";
import { loadBusinessRoster } from "../../src/business/manifest.ts";

function flag(input: ForgeCommandInput, name: string): string | undefined {
  const value = input.flags[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

async function productName(io: typeof ambientIo, cwd: string): Promise<string> {
  return readTelemetryProductName(io, cwd);
}

function countBy(events: readonly TelemetryEvent[], key: "kind" | "phase" | "outcome"): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const event of events) {
    const value = event[key] ?? "missing";
    counts[value] = (counts[value] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

function countMeasurements(events: readonly TelemetryEvent[], key: "fidelity" | "source" | "semantic"): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const event of events) {
    for (const usage of event.usage) {
      const value = usage[key];
      counts[value] = (counts[value] ?? 0) + 1;
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

function usageTotals(events: readonly TelemetryEvent[]): TelemetryExportBundle["usage"] {
  const totals = new Map<string, TelemetryExportBundle["usage"][number]>();
  for (const event of events) {
    for (const usage of event.usage) {
      const key = [usage.name, usage.semantic, usage.unit, usage.source, usage.fidelity].join("|");
      const existing = totals.get(key);
      totals.set(key, existing === undefined
        ? { name: usage.name, value: usage.value, semantic: usage.semantic, unit: usage.unit, source: usage.source, fidelity: usage.fidelity }
        : { ...existing, value: existing.value + usage.value });
    }
  }
  return [...totals.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function usageSum(events: readonly TelemetryEvent[], measurementName: string): number | null {
  let seen = false;
  let total = 0;
  for (const event of events) {
    for (const usage of event.usage) {
      if (usage.name !== measurementName) continue;
      seen = true;
      total += usage.value;
    }
  }
  return seen ? total : null;
}

function terminalWithoutStart(events: readonly TelemetryEvent[]): number {
  const key = (event: TelemetryEvent) => `${event.kind}|${event.traceId}|${event.invocationId}`;
  const started = new Set(events.filter((event) => event.phase === "started").map(key));
  return events.filter((event) => ["finished", "failed", "cancelled"].includes(event.phase) && !started.has(key(event))).length;
}


async function writeExportLifecycle(input: {
  io: typeof ambientIo;
  cwd: string;
  commonGitDir: string;
  product: string;
  invocationId: string;
  phase: "started" | "finished" | "failed";
  outcome?: "success" | "failure";
  durationMs?: number;
}): Promise<void> {
  const correlation = currentTelemetryCorrelation();
  const usage = input.durationMs === undefined ? [] : [
    { name: "durationMs", value: input.durationMs, semantic: "duration" as const, unit: "ms" as const, source: "forge-runtime" as const, fidelity: "derived" as const },
    ...(input.phase === "failed" ? [{ name: "exportRefusals", value: 1, semantic: "count" as const, unit: "count" as const, source: "forge-runtime" as const, fidelity: "derived" as const }] : []),
  ];
  await appendTelemetryWithinBudget(input.io, input.cwd, [{
    schema: "forge/telemetry-event@1",
    eventId: randomUUID(),
    kind: "export",
    phase: input.phase,
    at: new Date().toISOString(),
    product: input.product,
    traceId: correlation?.traceId ?? input.invocationId,
    invocationId: input.invocationId,
    ...(correlation?.invocationId === undefined ? {} : { parentInvocationId: correlation.invocationId }),
    ...(correlation?.sessionId === undefined ? {} : { sessionId: correlation.sessionId }),
    actor: { type: "forge", name: "telemetry-export" },
    ...(input.outcome === undefined ? {} : { outcome: input.outcome }),
    usage,
    artifacts: [],
    redaction: "metadata-only",
    payload: { commandName: "telemetry.export" },
  }], undefined, { commonGitDir: input.commonGitDir });
}

async function loadEvidence(context: ForgeRuntimeContext) {
  const io = context.io ?? ambientIo;
  const common = await resolveTelemetryGitCommonDir(io, context.workspaceRoot);
  if (common === undefined) return { io, error: "git common dir could not be resolved" } as const;
  return { io, common, evidence: await readTelemetryEvidence(io, common) } as const;
}

function duplicateValues(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) duplicates.add(value);
    seen.add(value);
  }
  return [...duplicates].sort();
}

function analyzeEvidence(evidence: TelemetryEvidenceReadResult): {
  errors: string[];
  warnings: string[];
  terminalWithoutStart: number;
  legacyDebt: number;
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const message of [
    ...evidence.raw.errors.map((message) => `raw events: ${message}`),
    ...evidence.migrated.errors.map((message) => `migrated events: ${message}`),
    ...evidence.tombstones.errors.map((message) => `tombstones: ${message}`),
    ...evidence.migrations.errors.map((message) => `migration manifests: ${message}`),
  ]) errors.push(message);

  if (evidence.legacy.unmigrated > 0) errors.push(`${evidence.legacy.unmigrated} schema-invalid raw event line(s) have no migration/quarantine tombstone`);
  if (evidence.legacy.malformed > 0) errors.push(`${evidence.legacy.malformed} malformed non-tail raw event line(s) have no explicit quarantine tombstone`);
  if (evidence.migrated.malformedLines > 0) errors.push(`${evidence.migrated.malformedLines} malformed migrated canonical event line(s)`);
  if (evidence.migrated.schemaInvalidLines > 0) errors.push(`${evidence.migrated.schemaInvalidLines} schema-invalid migrated canonical event line(s)`);
  if (evidence.tombstones.malformedLines > 0) errors.push(`${evidence.tombstones.malformedLines} malformed tombstone line(s)`);
  if (evidence.tombstones.schemaInvalidLines > 0) errors.push(`${evidence.tombstones.schemaInvalidLines} schema-invalid tombstone line(s)`);
  if (evidence.migrations.malformedFiles > 0) errors.push(`${evidence.migrations.malformedFiles} malformed migration manifest(s)`);
  if (evidence.migrations.schemaInvalidFiles > 0) errors.push(`${evidence.migrations.schemaInvalidFiles} schema-invalid migration manifest(s)`);

  const startedMigrations = evidence.migrations.manifests.filter((manifest) => manifest.status === "started");
  if (startedMigrations.length > 0) errors.push(`${startedMigrations.length} migration manifest(s) remain interrupted in started state: ${startedMigrations.map((manifest) => manifest.migrationId).join(", ")}`);
  const completedMigrationIds = new Set(evidence.migrations.manifests.filter((manifest) => manifest.status === "completed").map((manifest) => manifest.migrationId));
  const rawSourceKeys = new Set(evidence.raw.records.map((record) => telemetrySourceKey(record.file, record.line, record.sha256)));
  const tombstoneKeys = evidence.tombstones.tombstones.map((tombstone) => telemetrySourceKey(tombstone.source.file, tombstone.source.line, tombstone.source.sha256));
  for (const duplicate of duplicateValues(tombstoneKeys)) errors.push(`duplicate tombstone for exact source line digest ${duplicate}`);
  for (const tombstone of evidence.tombstones.tombstones) {
    if ((tombstone.action === "migrated" || tombstone.action === "quarantined") && !rawSourceKeys.has(telemetrySourceKey(tombstone.source.file, tombstone.source.line, tombstone.source.sha256))) {
      errors.push(`${tombstone.tombstoneId}: tombstone does not match any exact raw file+line+digest source`);
    }
    if (tombstone.migrationId !== undefined && !completedMigrationIds.has(tombstone.migrationId)) {
      errors.push(`${tombstone.tombstoneId}: migration ${tombstone.migrationId} has no completed provenance manifest`);
    }
    if (tombstone.action === "migrated" && tombstone.replacementEventId !== undefined && !evidence.migrated.events.some((event) => event.eventId === tombstone.replacementEventId)) {
      errors.push(`${tombstone.tombstoneId}: replacement event ${tombstone.replacementEventId} is absent from migrated canonical evidence`);
    }
  }

  const canonicalIds = [...evidence.raw.events, ...evidence.migrated.events].map((event) => event.eventId);
  for (const duplicate of duplicateValues(canonicalIds)) errors.push(`duplicate canonical telemetry event id ${duplicate} across raw/migrated partitions`);

  const orphanTerminal = terminalWithoutStart(evidence.events);
  if (orphanTerminal > 0) errors.push(`${orphanTerminal} terminal lifecycle event(s) have no correlated started event`);
  if (evidence.raw.truncatedTail || evidence.migrated.truncatedTail) warnings.push("crash-truncated final JSONL record ignored");
  const legacyDebt = evidence.legacy.migrated + evidence.legacy.quarantined + evidence.legacy.tombstonedMalformed;
  if (legacyDebt > 0) warnings.push(`${legacyDebt} legacy evidence line(s) are represented by explicit migration/quarantine tombstones`);
  return { errors, warnings, terminalWithoutStart: orphanTerminal, legacyDebt };
}

export async function runTelemetryValidate(_input: ForgeCommandInput, context: ForgeRuntimeContext): Promise<ForgeCommandResult> {
  const loaded = await loadEvidence(context);
  if ("error" in loaded) return { data: { status: "fail", error: loaded.error }, exitCode: 1, summary: "telemetry.validate: unresolvable store" };
  const { evidence } = loaded;
  const analysis = analyzeEvidence(evidence);
  const retention = await validateTelemetryRetentionManifests(loaded.io, loaded.common);
  analysis.errors.push(...retention.errors.map((message) => `retention: ${message}`));
  analysis.warnings.push(...retention.warnings.map((message) => `retention: ${message}`));
  const ok = analysis.errors.length === 0;
  const recordByLocation = new Map(evidence.raw.records.map((record) => [`${record.file}:${record.line}`, record]));
  const untombstonedRawIssues = evidence.raw.issues.filter((issue) => {
    const record = recordByLocation.get(`${issue.file}:${issue.line}`);
    return record !== undefined && !evidence.tombstoneBySource.has(telemetrySourceKey(record.file, record.line, record.sha256));
  });
  return {
    data: {
      command: "telemetry.validate",
      status: ok ? "ok" : "fail",
      events: evidence.events.length,
      rawEvents: evidence.raw.events.length,
      migratedEvents: evidence.migrated.events.length,
      malformedLines: evidence.raw.malformedLines,
      schemaInvalidLines: evidence.raw.schemaInvalidLines,
      schemaIssues: untombstonedRawIssues,
      truncatedTail: evidence.raw.truncatedTail || evidence.migrated.truncatedTail,
      terminalWithoutStart: analysis.terminalWithoutStart,
      legacy: evidence.legacy,
      legacyDebt: analysis.legacyDebt,
      migrations: evidence.migrations.manifests.map((manifest) => ({ migrationId: manifest.migrationId, status: manifest.status, entries: manifest.entries.length })),
      diagnostics: [
        ...analysis.errors.map((message) => ({ ruleId: "TELEMETRY-VALIDATE-01", severity: "error", message })),
        ...untombstonedRawIssues.map((issue) => ({ ruleId: "TELEMETRY-VALIDATE-01", severity: "error", message: `${issue.file}:${issue.line} ${issue.path}: ${issue.message}` })),
        ...analysis.warnings.map((message) => ({ ruleId: "TELEMETRY-VALIDATE-02", severity: "warning", message })),
        ...(analysis.terminalWithoutStart > 0 ? [{ ruleId: "TELEMETRY-VALIDATE-03", severity: "error", message: `${analysis.terminalWithoutStart} terminal lifecycle event(s) have no correlated started event` }] : []),
      ],
    },
    exitCode: ok ? 0 : 1,
    summary: `telemetry.validate: ${evidence.events.length} events, ${analysis.errors.length} current defect(s), ${analysis.legacyDebt} tombstoned legacy line(s)`,
  };
}

export async function runTelemetryMigrate(input: ForgeCommandInput, context: ForgeRuntimeContext): Promise<ForgeCommandResult> {
  const io = context.io ?? ambientIo;
  const common = await resolveTelemetryGitCommonDir(io, context.workspaceRoot);
  if (common === undefined) return { data: { status: "fail", error: "git common dir could not be resolved" }, exitCode: 1, summary: "telemetry.migrate: unresolvable store" };
  const dryRun = context.dryRun === true || input.flags["dry-run"] === true;
  const result = await migrateLegacyTelemetryEvidence(io, common, {
    dryRun,
    quarantineUnmigratable: input.flags["quarantine-unmigratable"] === true,
  });
  return {
    data: {
      command: "telemetry.migrate",
      status: "ok",
      dryRun,
      migrationId: result.migrationId,
      counts: result.counts,
      plan: result.plan.map((entry) => ({
        file: entry.record.file,
        line: entry.record.line,
        sha256: entry.record.sha256,
        action: entry.action,
        reasonClass: entry.reasonClass,
        replacementEventId: entry.replacementEvent?.eventId ?? null,
      })),
      manifestPath: result.manifestPath ?? null,
    },
    exitCode: 0,
    summary: `telemetry.migrate${dryRun ? " (dry-run)" : ""}: ${result.counts.migrated} migrated, ${result.counts.quarantined} quarantined, ${result.counts.unmigratable} unmigratable`,
    filesModified: result.manifestPath === undefined || dryRun ? [] : [result.manifestPath],
  };
}

export async function runTelemetryExport(input: ForgeCommandInput, context: ForgeRuntimeContext): Promise<ForgeCommandResult> {
  const loaded = await loadEvidence(context);
  if ("error" in loaded) return { data: { status: "fail", error: loaded.error }, exitCode: 1, summary: "telemetry.export: unresolvable store" };
  const { io, common, evidence } = loaded;
  const exportInvocationId = randomUUID();
  const exportStartedAt = Date.now();
  const product = await productName(io, context.workspaceRoot);
  await writeExportLifecycle({ io, cwd: context.workspaceRoot, commonGitDir: common, product, invocationId: exportInvocationId, phase: "started" });
  const analysis = analyzeEvidence(evidence);
  const retention = await validateTelemetryRetentionManifests(io, common);
  analysis.errors.push(...retention.errors.map((message) => `retention: ${message}`));
  if (analysis.errors.length > 0) {
    await writeExportLifecycle({ io, cwd: context.workspaceRoot, commonGitDir: common, product, invocationId: exportInvocationId, phase: "failed", outcome: "failure", durationMs: Date.now() - exportStartedAt });
    return { data: { status: "fail", error: "telemetry evidence failed strict validation; export refused", diagnostics: analysis.errors }, exitCode: 1, summary: "telemetry.export: refused" };
  }
  const events = [...evidence.events].sort((a, b) => a.at.localeCompare(b.at));
  const out = flag(input, "out") ?? path.join(common, "forge", "telemetry", "exports", "latest.yaml");
  const outPath = path.isAbsolute(out) ? out : path.resolve(context.workspaceRoot, out);
  const bundle: TelemetryExportBundle = {
    schema: "forge/telemetry-export@1",
    generatedAt: new Date().toISOString(),
    product,
    redaction: "metadata-only",
    window: { firstEventAt: events[0]?.at ?? null, lastEventAt: events.at(-1)?.at ?? null },
    coverage: {
      events: events.length,
      missing: events.length === 0,
      malformedLines: evidence.raw.malformedLines + evidence.migrated.malformedLines,
      schemaInvalidLines: evidence.raw.schemaInvalidLines + evidence.migrated.schemaInvalidLines,
      validationIssues: evidence.raw.issues.length + evidence.migrated.issues.length,
      truncatedTail: evidence.raw.truncatedTail || evidence.migrated.truncatedTail,
      storeErrors: evidence.raw.errors.length + evidence.migrated.errors.length + evidence.tombstones.errors.length + evidence.migrations.errors.length,
      terminalWithoutStart: analysis.terminalWithoutStart,
      legacyMigrated: evidence.legacy.migrated,
      legacyQuarantined: evidence.legacy.quarantined,
      legacyUnmigrated: evidence.legacy.unmigrated,
      legacyMalformed: evidence.legacy.malformed + evidence.legacy.tombstonedMalformed,
    },
    correlation: {
      eventsWithSessionId: events.filter((event) => event.sessionId !== undefined).length,
      eventsWithParentInvocationId: events.filter((event) => event.parentInvocationId !== undefined).length,
      commandEvents: events.filter((event) => event.kind === "command").length,
      commandEventsWithSessionId: events.filter((event) => event.kind === "command" && event.sessionId !== undefined).length,
      sessionScopedEvents: events.filter((event) => event.sessionId !== undefined).length,
      sessionCorrelationDefects: events.filter((event) => {
        if (event.sessionId === undefined) return false;
        if (event.traceId !== event.sessionId) return true;
        if (event.kind === "session" && event.phase === "started") return false;
        return event.parentInvocationId === undefined;
      }).length,
      exportRefusals: events.filter((event) => event.kind === "export" && event.phase === "failed").length,
    },
    totals: {
      byKind: countBy(events, "kind"),
      byPhase: countBy(events, "phase"),
      byOutcome: countBy(events, "outcome"),
      measurementFidelity: countMeasurements(events, "fidelity"),
      measurementSource: countMeasurements(events, "source"),
      measurementSemantic: countMeasurements(events, "semantic"),
    },
    usage: usageTotals(events),
    lossAccounting: {
      telemetryHealthEvents: events.filter((event) => event.kind === "telemetry-health").length,
      droppedTelemetryEvents: usageSum(events, "droppedTelemetryEvents"),
      invalidTelemetryEvents: usageSum(events, "invalidTelemetryEvents"),
    },
    source: {
      store: "<git-common-dir>/forge/telemetry/events",
      rawExported: false,
      files: [
        ...evidence.raw.sourceFiles.map((file) => ({ partition: "raw" as const, ...file })),
        ...evidence.migrated.sourceFiles.map((file) => ({ partition: "migrated" as const, ...file })),
      ],
      tombstones: evidence.tombstones.sourceFiles,
      migrations: evidence.migrations.manifests.map((manifest) => ({ migrationId: manifest.migrationId, status: manifest.status })).sort((a, b) => a.migrationId.localeCompare(b.migrationId)),
    },
    provenance: {
      exportCommand: "telemetry.export",
      eventSchema: "forge/telemetry-event@1",
      rawExported: false,
      migrationIds: evidence.migrations.manifests.map((manifest) => manifest.migrationId).sort(),
      tombstoneDigests: evidence.tombstones.sourceFiles.map((file) => file.sha256).sort(),
    },
  };
  const validated = telemetryExportBundleSchema.safeParse(bundle);
  if (!validated.success) {
    await writeExportLifecycle({ io, cwd: context.workspaceRoot, commonGitDir: common, product, invocationId: exportInvocationId, phase: "failed", outcome: "failure", durationMs: Date.now() - exportStartedAt });
    return { data: { status: "fail", error: `export schema validation failed: ${validated.error.issues[0]?.message ?? "invalid bundle"}` }, exitCode: 1, summary: "telemetry.export: schema invalid" };
  }
  try {
    await io.mkdir(path.dirname(outPath));
    await io.writeFile(outPath, stringifyYaml(validated.data));
  } catch (error) {
    await writeExportLifecycle({ io, cwd: context.workspaceRoot, commonGitDir: common, product, invocationId: exportInvocationId, phase: "failed", outcome: "failure", durationMs: Date.now() - exportStartedAt });
    throw error;
  }
  await writeExportLifecycle({ io, cwd: context.workspaceRoot, commonGitDir: common, product, invocationId: exportInvocationId, phase: "finished", outcome: "success", durationMs: Date.now() - exportStartedAt });
  return {
    data: { command: "telemetry.export", status: "ok", out: outPath, events: events.length, usageMeasurements: bundle.usage.length, rawExported: false },
    exitCode: 0,
    summary: `telemetry.export: ${events.length} events`,
    filesModified: [outPath],
  };
}


export async function runTelemetryRotate(input: ForgeCommandInput, context: ForgeRuntimeContext): Promise<ForgeCommandResult> {
  const io = context.io ?? ambientIo;
  const common = await resolveTelemetryGitCommonDir(io, context.workspaceRoot);
  if (common === undefined) return { data: { status: "fail", error: "git common dir could not be resolved" }, exitCode: 1, summary: "telemetry.rotate: unresolvable store" };
  let activeSessionIds = new Set<string>();
  try {
    const registry = await readRegistry(io, common);
    activeSessionIds = new Set(registry.branches.map((entry) => telemetrySessionIdForBranch(entry.name)).filter((id): id is string => id !== undefined));
  } catch (error) {
    const message = `active-session registry could not be read; rotation refuses rather than risking active telemetry: ${error instanceof Error ? error.message : String(error)}`;
    return {
      data: { command: "telemetry.rotate", status: "fail", error: message, diagnostics: [{ ruleId: "TELEMETRY-ROTATE-01", severity: "error", message }] },
      exitCode: 1,
      summary: "telemetry.rotate: active-session protection unavailable",
    };
  }
  const numberFlag = (name: string): number | undefined => {
    const value = input.flags[name];
    if (typeof value !== "string" || !/^\d+$/.test(value)) return undefined;
    return Number.parseInt(value, 10);
  };
  // Destructive-input validation happens before any rotation work: nonpositive
  // windows would expire the entire store, so they are refused here rather
  // than reaching tombstone or rewrite paths.
  for (const name of ["high-frequency-days", "lifecycle-days"] as const) {
    const parsed = numberFlag(name);
    if (input.flags[name] !== undefined && (parsed === undefined || parsed <= 0)) {
      const message = `telemetry.rotate: --${name} must be a positive integer`;
      return {
        data: { command: "telemetry.rotate", status: "fail", error: message, diagnostics: [{ ruleId: "TELEMETRY-ROTATE-02", severity: "error", message }] },
        exitCode: 1,
        summary: "telemetry.rotate: invalid retention window",
      };
    }
  }
  const dryRun = context.dryRun === true || input.flags["dry-run"] === true;
  const rotationInput = {
    dryRun,
    activeSessionIds,
    ...(numberFlag("high-frequency-days") === undefined ? {} : { highFrequencyDays: numberFlag("high-frequency-days") }),
    ...(numberFlag("lifecycle-days") === undefined ? {} : { lifecycleDays: numberFlag("lifecycle-days") }),
  };
  let result;
  try {
    if (dryRun) {
      result = await rotateTelemetryEvidence(io, common, rotationInput);
    } else {
      const retentionDir = telemetryRetentionDir(common);
      await io.mkdir(retentionDir);
      result = await withFlowLock(
        path.join(retentionDir, "rotate.lock"),
        { waitMs: 30_000, staleMs: 300_000, heartbeatMs: 5_000, extraContent: { command: "telemetry.rotate" } },
        async () => await rotateTelemetryEvidence(io, common, rotationInput),
        { readFile: async (file) => await io.readFile(file) },
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      data: { command: "telemetry.rotate", status: "fail", error: message, diagnostics: [{ ruleId: "TELEMETRY-ROTATE-01", severity: "error", message }] },
      exitCode: 1,
      summary: "telemetry.rotate: lock or filesystem failure",
    };
  }
  const ok = result.errors.length === 0;
  return {
    data: {
      command: "telemetry.rotate",
      status: ok ? "ok" : "fail",
      dryRun,
      rotationId: result.rotationId,
      counts: {
        filesScanned: result.filesScanned,
        linesScanned: result.linesScanned,
        expired: result.expired,
        retained: result.retained,
        activeSessionProtected: result.activeSessionProtected,
        invalidRetained: result.invalidRetained,
        tombstones: result.tombstones,
      },
      manifestPath: result.manifestPath ?? null,
      diagnostics: result.errors.map((message) => ({ ruleId: "TELEMETRY-ROTATE-01", severity: "error", message })),
    },
    exitCode: ok ? 0 : 1,
    summary: `telemetry.rotate${dryRun ? " (dry-run)" : ""}: ${result.expired} expired, ${result.retained} retained, ${result.activeSessionProtected} active-protected`,
    filesModified: result.manifestPath === undefined || dryRun ? [] : [result.manifestPath],
  };
}


export async function runTelemetryIngest(input: ForgeCommandInput, context: ForgeRuntimeContext): Promise<ForgeCommandResult> {
  const io = context.io ?? ambientIo;
  const target = await resolveProductTarget(context.workspaceRoot, input.flags["product"]);
  if (target.diagnostics.length > 0 || target.productRoot === null || target.businessRoot === null) {
    return { data: { command: "telemetry.ingest", status: "fail", diagnostics: target.diagnostics }, exitCode: 1, summary: "telemetry.ingest: targeting refused" };
  }
  const productCommon = await resolveTelemetryGitCommonDir(io, target.productRoot);
  const controlCommon = await resolveTelemetryGitCommonDir(io, target.businessRoot);
  if (productCommon === undefined || controlCommon === undefined) {
    return { data: { command: "telemetry.ingest", status: "fail", error: "product or control-plane git common dir could not be resolved" }, exitCode: 1, summary: "telemetry.ingest: unresolvable store" };
  }
  const bundleInput = flag(input, "bundle") ?? path.join(productCommon, "forge", "telemetry", "exports", "latest.yaml");
  const bundlePath = path.isAbsolute(bundleInput) ? bundleInput : path.resolve(target.productRoot, bundleInput);
  try {
    const result = await ingestTelemetryExportBundle(io, {
      bundlePath,
      controlCommonGitDir: controlCommon,
      product: target.product!.id,
    });
    return {
      data: {
        command: "telemetry.ingest",
        status: "ok",
        product: result.product,
        ingestionId: result.ingestionId,
        events: result.events,
        usageMeasurements: result.usageMeasurements,
        alreadyIngested: result.alreadyIngested,
        bundlePath: result.bundlePath,
        manifestPath: result.manifestPath,
      },
      exitCode: 0,
      summary: `telemetry.ingest: ${result.product} ${result.events} events${result.alreadyIngested ? " (already ingested)" : ""}`,
      filesModified: result.alreadyIngested ? [] : [result.bundlePath, result.manifestPath],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      data: { command: "telemetry.ingest", status: "fail", error: message, diagnostics: [{ ruleId: "TELEMETRY-INGEST-01", severity: "error", message }] },
      exitCode: 1,
      summary: "telemetry.ingest: refused",
    };
  }
}


export async function runTelemetryReport(input: ForgeCommandInput, context: ForgeRuntimeContext): Promise<ForgeCommandResult> {
  const io = context.io ?? ambientIo;
  const discovery = businessDiscoverySync(context.workspaceRoot);
  if (discovery.uncertain || discovery.root === null) {
    const message = discovery.uncertain
      ? "business discovery is uncertain; telemetry report refuses unproven control-plane topology"
      : "telemetry.report requires a business control-plane root";
    return { data: { command: "telemetry.report", status: "fail", error: message, diagnostics: [{ ruleId: "TELEMETRY-REPORT-01", severity: "error", message }] }, exitCode: 1, summary: "telemetry.report: topology refused" };
  }
  const common = await resolveTelemetryGitCommonDir(io, discovery.root);
  if (common === undefined) return { data: { command: "telemetry.report", status: "fail", error: "control-plane git common dir could not be resolved" }, exitCode: 1, summary: "telemetry.report: unresolvable store" };
  try {
    const roster = await loadBusinessRoster(discovery.root, io);
    const products = roster.products.filter((product) => product.status === "active").map((product) => product.id);
    const report = await buildTelemetryCrossProductReport(io, { controlCommonGitDir: common, products });
    const out = flag(input, "out");
    const filesModified: string[] = [];
    if (out !== undefined) {
      const outPath = path.isAbsolute(out) ? out : path.resolve(discovery.root, out);
      await io.mkdir(path.dirname(outPath));
      await io.writeFile(outPath, stringifyYaml(report));
      filesModified.push(outPath);
    }
    return {
      data: { command: "telemetry.report", status: "ok", report, ...(out === undefined ? {} : { out: filesModified[0] }) },
      exitCode: 0,
      summary: `telemetry.report: ${report.totals.ingestedProducts}/${report.totals.activeProducts} products ingested, ${report.totals.missingProducts} missing, fleet eligible=${report.fleet.adoptionEligible}`,
      filesModified,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { data: { command: "telemetry.report", status: "fail", error: message, diagnostics: [{ ruleId: "TELEMETRY-REPORT-01", severity: "error", message }] }, exitCode: 1, summary: "telemetry.report: failed" };
  }
}

export function createForgeTelemetryModule(): ForgeModule {
  return {
    name: "telemetry",
    version: "0.1.0",
    runtime: "autonomous",
    declarations: [],
    commands: [
      {
        name: "telemetry.validate",
        description: "Strictly validate repo-local forge/telemetry-event@1 evidence, migration provenance, tombstones, and lifecycle correlation.",
        scope: "workspace",
        mutatesState: false,
        execOnReadOnly: true,
        contract: "telemetry",
        rules: [
          { id: "TELEMETRY-VALIDATE-01", severity: "error" },
          { id: "TELEMETRY-VALIDATE-02", severity: "warning" },
          { id: "TELEMETRY-VALIDATE-03", severity: "error" },
        ],
        reads: [".git/forge/telemetry/**/*.jsonl", ".git/forge/telemetry/migrations/*.yaml"],
        execute: runTelemetryValidate,
      },
      {
        name: "telemetry.migrate",
        description: "Non-destructively classify legacy invalid raw telemetry, write canonical migrated copies, exact tombstones, and migration provenance.",
        scope: "workspace",
        mutatesState: true,
        contract: "telemetry",
        flags: {
          "dry-run": { kind: "boolean", description: "Print the migration plan without writing migrated events, tombstones, or a manifest." },
          "quarantine-unmigratable": { kind: "boolean", description: "Explicitly quarantine schema-invalid legacy lines that cannot be canonically migrated." },
        },
        rules: [
          { id: "TELEMETRY-MIGRATE-01", severity: "error" },
          { id: "TELEMETRY-MIGRATE-02", severity: "warning" },
        ],
        reads: [".git/forge/telemetry/**/*.jsonl", ".git/forge/telemetry/migrations/*.yaml"],
        writes: [".git/forge/telemetry/migrated/**", ".git/forge/telemetry/tombstones/**", ".git/forge/telemetry/migrations/**"],
        execute: runTelemetryMigrate,
      },



      {
        name: "telemetry.report",
        description: "Build a curated cross-product coverage, fidelity, export-window, and rollout quality-gate report from control-plane ingestion artifacts.",
        scope: "workspace",
        mutatesState: true,
        contract: "telemetry",
        flags: { out: { kind: "string", description: "Optional YAML report output path." } },
        rules: [{ id: "TELEMETRY-REPORT-01", severity: "error" }],
        reads: ["system/products.yaml", ".git/forge/telemetry/ingestion/**"],
        writes: ["docs/telemetry/**", ".git/forge/telemetry/reports/**"],
        execute: runTelemetryReport,
      },
      {
        name: "telemetry.ingest",
        description: "Ingest a product's curated schema-validated metadata-only telemetry export into the business control-plane store, idempotently and without raw events.",
        scope: "workspace",
        mutatesState: true,
        contract: "telemetry",
        flags: {
          product: { kind: "string", description: "Managed product id whose telemetry export is ingested." },
          bundle: { kind: "string", description: "Export bundle path; defaults to the product's latest telemetry export." },
        },
        rules: [{ id: "TELEMETRY-INGEST-01", severity: "error" }],
        reads: ["system/products.yaml", "products/*/.git/forge/telemetry/exports/**"],
        writes: [".git/forge/telemetry/ingestion/**"],
        execute: runTelemetryIngest,
      },
      {
        name: "telemetry.rotate",
        description: "Rotate expired telemetry evidence under deterministic retention tiers with exact deletion and active-session-protection tombstones.",
        scope: "workspace",
        mutatesState: true,
        contract: "telemetry",
        flags: {
          "dry-run": { kind: "boolean", description: "Report the rotation plan without rewriting event partitions or writing tombstones/manifests." },
          "high-frequency-days": { kind: "string", description: "Retention tier for model/tool/file/network/browser telemetry; default 7 days." },
          "lifecycle-days": { kind: "string", description: "Retention tier for lifecycle, usage, export, and health telemetry; default 180 days." },
        },
        rules: [{ id: "TELEMETRY-ROTATE-01", severity: "error" }],
        reads: [".git/forge/telemetry/**/*.jsonl", ".git/forge/registry.yaml"],
        writes: [".git/forge/telemetry/events/**", ".git/forge/telemetry/migrated/**", ".git/forge/telemetry/tombstones/**", ".git/forge/telemetry/retention/**"],
        execute: runTelemetryRotate,
      },
      {
        name: "telemetry.export",
        description: "Write a curated schema-validated metadata-only forge/telemetry-export@1 aggregate. Raw telemetry events are never exported.",
        scope: "workspace",
        mutatesState: true,
        contract: "telemetry",
        flags: { out: { kind: "string", description: "Export bundle output path; defaults to <git-common-dir>/forge/telemetry/exports/latest.yaml." } },
        reads: [".git/forge/telemetry/**/*.jsonl", ".git/forge/telemetry/migrations/*.yaml"],
        writes: [".git/forge/telemetry/exports/**", "docs/telemetry/**"],
        execute: runTelemetryExport,
      },
    ],
    pipelines: [],
  };
}
