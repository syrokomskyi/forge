/*
<MODULE_CONTRACT>
<purpose>RFC-0051 telemetry validation and curated export commands over the repo-local event store.</purpose>
<non-goals><item>No raw-event export, network ingestion, or destructive retention.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0051: telemetry validate and curated export commands</item></CHANGE_SUMMARY>
*/

import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";

import type { ForgeModule } from "../../src/forge-module.ts";
import type { ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../../src/types.ts";
import { ambientIo } from "../../src/utils/io.ts";
import type { TelemetryEvent } from "../../src/telemetry/events.ts";
import { readTelemetryEvents, resolveTelemetryGitCommonDir } from "../../src/telemetry/store.ts";

function flag(input: ForgeCommandInput, name: string): string | undefined {
  const value = input.flags[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

async function productName(io: typeof ambientIo, cwd: string): Promise<string> {
  try {
    const parsed = parseYaml(await io.readFile(path.join(cwd, "forge.yaml"))) as Record<string, unknown>;
    const project = typeof parsed["project"] === "object" && parsed["project"] !== null ? parsed["project"] as Record<string, unknown> : undefined;
    return typeof project?.["name"] === "string" ? project["name"] as string : "unknown";
  } catch {
    return "unknown";
  }
}

function countBy(events: readonly TelemetryEvent[], key: "kind" | "phase" | "outcome"): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const event of events) {
    const value = event[key] ?? "missing";
    counts[value] = (counts[value] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

function usageTotals(events: readonly TelemetryEvent[]): Array<Record<string, unknown>> {
  const totals = new Map<string, Record<string, unknown>>();
  for (const event of events) {
    for (const usage of event.usage) {
      const key = [usage.name, usage.semantic, usage.unit, usage.source, usage.fidelity].join("|");
      const existing = totals.get(key);
      totals.set(key, existing === undefined
        ? { name: usage.name, value: usage.value, semantic: usage.semantic, unit: usage.unit, source: usage.source, fidelity: usage.fidelity }
        : { ...existing, value: (existing["value"] as number) + usage.value });
    }
  }
  return [...totals.values()].sort((a, b) => String(a["name"]).localeCompare(String(b["name"])));
}


const telemetryExportSchema = z.object({
  schema: z.literal("forge/telemetry-export@1"),
  generatedAt: z.string().datetime(),
  product: z.string().min(1),
  redaction: z.literal("metadata-only"),
  window: z.object({ firstEventAt: z.string().nullable(), lastEventAt: z.string().nullable() }).strict(),
  coverage: z.object({
    events: z.number().int().nonnegative(),
    malformedLines: z.number().int().nonnegative(),
    validationIssues: z.number().int().nonnegative(),
    truncatedTail: z.boolean(),
    missing: z.boolean(),
    storeErrors: z.number().int().nonnegative(),
  }).strict(),
  totals: z.object({ byKind: z.record(z.string(), z.number()), byPhase: z.record(z.string(), z.number()), byOutcome: z.record(z.string(), z.number()) }).strict(),
  usage: z.array(z.object({ name: z.string(), value: z.number(), semantic: z.string(), unit: z.string(), source: z.string(), fidelity: z.string() }).strict()),
  source: z.object({
    store: z.literal("<git-common-dir>/forge/telemetry/events"),
    rawExported: z.literal(false),
    files: z.array(z.object({ file: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/), lines: z.number().int().nonnegative() }).strict()),
  }).strict(),
}).strict();

async function loadStore(context: ForgeRuntimeContext) {
  const io = context.io ?? ambientIo;
  const common = await resolveTelemetryGitCommonDir(io, context.workspaceRoot);
  if (common === undefined) return { io, error: "git common dir could not be resolved" } as const;
  return { io, common, read: await readTelemetryEvents(io, common) } as const;
}

export async function runTelemetryValidate(input: ForgeCommandInput, context: ForgeRuntimeContext): Promise<ForgeCommandResult> {
  const loaded = await loadStore(context);
  if ("error" in loaded) return { data: { status: "fail", error: loaded.error }, exitCode: 1, summary: "telemetry.validate: unresolvable store" };
  const { read } = loaded;
  const key = (event: TelemetryEvent) => `${event.kind}|${event.traceId}|${event.invocationId}`;
  const started = new Set(read.events.filter((event) => event.phase === "started").map(key));
  const terminalWithoutStart = read.events.filter((event) => ["finished", "failed", "cancelled"].includes(event.phase) && !started.has(key(event))).length;
  const malformed = read.malformedLines + read.issues.length + read.errors.length;
  const ok = malformed === 0 && terminalWithoutStart === 0;
  return {
    data: {
      command: "telemetry.validate",
      status: ok ? "ok" : "fail",
      events: read.events.length,
      malformedLines: read.malformedLines,
      schemaIssues: read.issues,
      truncatedTail: read.truncatedTail,
      terminalWithoutStart,
      diagnostics: [
        ...read.errors.map((message) => ({ ruleId: "TELEMETRY-VALIDATE-01", severity: "error", message })),
        ...read.issues.map((issue) => ({ ruleId: "TELEMETRY-VALIDATE-01", severity: "error", message: `${issue.file}:${issue.line} ${issue.path}: ${issue.message}` })),
        ...(read.truncatedTail ? [{ ruleId: "TELEMETRY-VALIDATE-02", severity: "warning", message: "crash-truncated final JSONL record ignored" }] : []),
        ...(terminalWithoutStart > 0 ? [{ ruleId: "TELEMETRY-VALIDATE-03", severity: "error", message: `${terminalWithoutStart} terminal lifecycle event(s) have no correlated started event` }] : []),
      ],
    },
    exitCode: ok ? 0 : 1,
    summary: `telemetry.validate: ${read.events.length} events, ${malformed} malformed`,
  };
}

export async function runTelemetryExport(input: ForgeCommandInput, context: ForgeRuntimeContext): Promise<ForgeCommandResult> {
  const loaded = await loadStore(context);
  if ("error" in loaded) return { data: { status: "fail", error: loaded.error }, exitCode: 1, summary: "telemetry.export: unresolvable store" };
  const { io, common, read } = loaded;
  const key = (event: TelemetryEvent) => `${event.kind}|${event.traceId}|${event.invocationId}`;
  const started = new Set(read.events.filter((event) => event.phase === "started").map(key));
  const terminalWithoutStart = read.events.filter((event) => ["finished", "failed", "cancelled"].includes(event.phase) && !started.has(key(event))).length;
  if (read.malformedLines > 0 || read.issues.length > 0 || read.errors.length > 0 || terminalWithoutStart > 0) {
    return { data: { status: "fail", error: "raw telemetry failed strict validation; export refused" }, exitCode: 1, summary: "telemetry.export: refused" };
  }
  const events = [...read.events].sort((a, b) => a.at.localeCompare(b.at));
  const out = flag(input, "out") ?? path.join(common, "forge", "telemetry", "exports", "latest.yaml");
  const outPath = path.isAbsolute(out) ? out : path.resolve(context.workspaceRoot, out);
  const product = await productName(io, context.workspaceRoot);
  const bundle = {
    schema: "forge/telemetry-export@1",
    generatedAt: new Date().toISOString(),
    product,
    redaction: "metadata-only",
    window: { firstEventAt: events[0]?.at ?? null, lastEventAt: events.at(-1)?.at ?? null },
    coverage: {
      events: events.length,
      malformedLines: read.malformedLines,
      validationIssues: read.issues.length,
      truncatedTail: read.truncatedTail,
      missing: events.length === 0,
      storeErrors: read.errors.length,
    },
    totals: { byKind: countBy(events, "kind"), byPhase: countBy(events, "phase"), byOutcome: countBy(events, "outcome") },
    usage: usageTotals(events),
    source: { store: "<git-common-dir>/forge/telemetry/events", rawExported: false, files: read.sourceFiles },
  };
  const validated = telemetryExportSchema.safeParse(bundle);
  if (!validated.success) return { data: { status: "fail", error: `export schema validation failed: ${validated.error.issues[0]?.message ?? "invalid bundle"}` }, exitCode: 1, summary: "telemetry.export: schema invalid" };
  await io.mkdir(path.dirname(outPath));
  await io.writeFile(outPath, stringifyYaml(validated.data));
  return {
    data: { command: "telemetry.export", status: "ok", out: outPath, events: events.length, usageMeasurements: bundle.usage.length, rawExported: false },
    exitCode: 0,
    summary: `telemetry.export: ${events.length} events`,
    filesModified: [outPath],
  };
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
        description: "Strictly validate repo-local forge/telemetry-event@1 JSONL evidence and report correlation/schema defects.",
        scope: "workspace",
        mutatesState: false,
        execOnReadOnly: true,
        contract: "telemetry",
        rules: [
          { id: "TELEMETRY-VALIDATE-01", severity: "error" },
          { id: "TELEMETRY-VALIDATE-02", severity: "warning" },
          { id: "TELEMETRY-VALIDATE-03", severity: "error" },
        ],
        reads: [".git/forge/telemetry/events/**/*.jsonl"],
        execute: runTelemetryValidate,
      },
      {
        name: "telemetry.export",
        description: "Write a curated metadata-only forge/telemetry-export@1 aggregate. Raw telemetry events are never exported.",
        scope: "workspace",
        mutatesState: true,
        contract: "telemetry",
        flags: { out: { kind: "string", description: "Export bundle output path; defaults to <git-common-dir>/forge/telemetry/exports/latest.yaml." } },
        reads: [".git/forge/telemetry/events/**/*.jsonl"],
        writes: [".git/forge/telemetry/exports/**", "docs/telemetry/**"],
        execute: runTelemetryExport,
      },
    ],
    pipelines: [],
  };
}
