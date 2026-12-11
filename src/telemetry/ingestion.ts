/*
<MODULE_CONTRACT>
<purpose>RFC-0052 deterministic control-plane ingestion of curated metadata-only telemetry export bundles.</purpose>
<non-goals><item>No raw telemetry ingestion, network transport, or cross-product aggregation.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0052: local control-plane telemetry ingestion</item></CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import type { WorkspaceIO } from "../types.ts";
import { telemetryExportBundleSchema, telemetryExportBundleSemanticIssues } from "./export-bundle.ts";
import { telemetryIngestionDir } from "./store.ts";

export interface TelemetryIngestionResult {
  ingestionId: string;
  bundlePath: string;
  manifestPath: string;
  product: string;
  events: number;
  usageMeasurements: number;
  alreadyIngested: boolean;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Ingest one validated export bundle into the control plane by content digest; repeated ingestion of identical bytes is idempotent. */
export async function ingestTelemetryExportBundle(
  io: WorkspaceIO,
  input: { bundlePath: string; controlCommonGitDir: string; product: string; at?: Date },
): Promise<TelemetryIngestionResult> {
  const text = await io.readFile(input.bundlePath);
  const parsedYaml = parseYaml(text) as unknown;
  const parsed = telemetryExportBundleSchema.safeParse(parsedYaml);
  if (!parsed.success) throw new Error(`telemetry export bundle failed schema validation: ${parsed.error.issues[0]?.message ?? "invalid bundle"}`);
  if (parsed.data.product !== input.product) throw new Error(`telemetry export bundle product ${parsed.data.product} does not match requested product ${input.product}`);
  if ((parsed.data.provenance?.rawExported as boolean | undefined) === true) throw new Error("raw telemetry export ingestion is forbidden");
  const semanticIssues = telemetryExportBundleSemanticIssues(parsed.data);
  if (semanticIssues.length > 0) throw new Error(`telemetry export bundle failed semantic validation: ${semanticIssues.join("; ")}`);
  const digest = sha256(text);
  const ingestionId = `ingestion-${digest.slice(0, 16)}`;
  const dir = path.join(telemetryIngestionDir(input.controlCommonGitDir), input.product);
  const bundlePath = path.join(dir, `${ingestionId}.bundle.yaml`);
  const manifestPath = path.join(dir, `${ingestionId}.manifest.yaml`);
  const alreadyIngested = await io.exists(manifestPath);
  if (!alreadyIngested) {
    await io.writeFile(bundlePath, text);
    await io.writeFile(manifestPath, stringifyYaml({
      schema: "forge/telemetry-ingestion@1",
      ingestionId,
      ingestedAt: (input.at ?? new Date()).toISOString(),
      product: input.product,
      // The caller's filesystem path is deliberately omitted: only the content
      // digest identifies the bundle, so no machine-local path leaves the repo.
      bundleSha256: digest,
      redaction: parsed.data.redaction,
      rawExported: false,
      coverage: parsed.data.coverage,
      window: parsed.data.window,
      measurementFidelity: parsed.data.totals.measurementFidelity ?? {},
      measurementSource: parsed.data.totals.measurementSource ?? {},
      sourceDigests: parsed.data.source.files.map((file) => file.sha256).sort(),
      migrationIds: parsed.data.provenance?.migrationIds ?? [],
      tombstoneDigests: parsed.data.provenance?.tombstoneDigests ?? [],
      counts: { events: parsed.data.coverage.events, usageMeasurements: parsed.data.usage.length },
    }));
  }
  return {
    ingestionId,
    bundlePath,
    manifestPath,
    product: input.product,
    events: parsed.data.coverage.events,
    usageMeasurements: parsed.data.usage.length,
    alreadyIngested,
  };
}
