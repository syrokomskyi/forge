/*
<MODULE_CONTRACT>
<purpose>RFC-0053 curated cross-product telemetry coverage, fidelity, export-window, and quality-gate reporting over control-plane ingestion artifacts.</purpose>
<non-goals><item>No raw telemetry access, no fleet enablement, and no zero-activity inference for missing products.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0053: cross-product telemetry quality-gate reporting</item></CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

import type { WorkspaceIO } from "../types.ts";
import { telemetryExportBundleSchema, telemetryExportBundleSemanticIssues, type TelemetryExportBundle } from "./export-bundle.ts";
import { telemetryIngestionDir } from "./store.ts";

export const TELEMETRY_REPORT_SCHEMA = "forge/telemetry-report@1";

const ingestionManifestSchema = z.object({
  schema: z.literal("forge/telemetry-ingestion@1"),
  ingestionId: z.string().min(1),
  ingestedAt: z.string().datetime(),
  product: z.string().min(1),
  bundleSha256: z.string().regex(/^[0-9a-f]{64}$/),
});

export type TelemetryQualityGateStatus = "pass" | "warn" | "fail" | "unknown";
export interface TelemetryQualityGate {
  status: TelemetryQualityGateStatus;
  value: number | null;
  detail: string;
}

export interface TelemetryProductReport {
  product: string;
  status: "ingested" | "missing" | "invalid";
  ingestionId: string | null;
  ingestedAt: string | null;
  events: number | null;
  usageMeasurements: number | null;
  coverage: TelemetryExportBundle["coverage"] | null;
  window: TelemetryExportBundle["window"] | null;
  measurementFidelity: Record<string, number> | null;
  measurementSource: Record<string, number> | null;
  familyCoverage: Record<string, number> | null;
  gates: Record<string, TelemetryQualityGate>;
  adoptionEligible: boolean;
  diagnostics: string[];
}

export interface TelemetryCrossProductReport {
  schema: typeof TELEMETRY_REPORT_SCHEMA;
  generatedAt: string;
  products: TelemetryProductReport[];
  totals: {
    activeProducts: number;
    ingestedProducts: number;
    missingProducts: number;
    invalidProducts: number;
  };
  fleet: {
    adoptionEligible: boolean;
    blockingProducts: string[];
    missingCoverageProducts: string[];
  };
}

function gate(status: TelemetryQualityGateStatus, value: number | null, detail: string): TelemetryQualityGate {
  return { status, value, detail };
}

function usageValue(bundle: TelemetryExportBundle, name: string): number | null {
  const measurement = bundle.usage.find((usage) => usage.name === name);
  return measurement?.value ?? null;
}

/** Evaluate rollout gates without converting absent measurements into zero. */
export function evaluateTelemetryQualityGates(bundle: TelemetryExportBundle): Record<string, TelemetryQualityGate> {
  const accountedLegacyDebt = bundle.coverage.schemaInvalidLines + bundle.coverage.validationIssues;
  const legacyUnmigrated = bundle.coverage.legacyUnmigrated;
  const terminalWithoutStart = bundle.coverage.terminalWithoutStart;
  const validityKnowable = legacyUnmigrated !== undefined && terminalWithoutStart !== undefined;
  const validityPass = validityKnowable && bundle.coverage.malformedLines === 0
    && bundle.coverage.storeErrors === 0
    && legacyUnmigrated === 0
    && terminalWithoutStart === 0;
  const dropped = bundle.lossAccounting?.droppedTelemetryEvents ?? null;
  const invalid = bundle.lossAccounting?.invalidTelemetryEvents ?? null;
  const duration = usageValue(bundle, "durationMs");
  const overhead = usageValue(bundle, "telemetryPreTerminalOverheadMs");
  const overheadRatio = duration !== null && duration > 0 && overhead !== null ? overhead / duration : null;
  const correlation = bundle.correlation;
  const missingCorrelationRate = correlation?.sessionScopedEvents !== undefined && correlation.sessionScopedEvents > 0 && correlation.sessionCorrelationDefects !== undefined
    ? correlation.sessionCorrelationDefects / correlation.sessionScopedEvents
    : null;
  const requiredFamilies = ["session", "skill", "command", "external-agent"];
  const presentFamilies = requiredFamilies.filter((kind) => (bundle.totals.byKind[kind] ?? 0) > 0);
  const familyRatio = presentFamilies.length / requiredFamilies.length;
  return {
    validity: gate(
      !validityKnowable ? "unknown" : validityPass ? (accountedLegacyDebt > 0 ? "warn" : "pass") : "fail",
      accountedLegacyDebt,
      validityPass
        ? accountedLegacyDebt > 0 ? "strict export passed; legacy invalid lines are fully accounted" : "strict export passed"
        : "strict validity gate failed",
    ),
    writeFailures: gate(
      dropped === null || invalid === null ? "unknown" : dropped + invalid === 0 ? "pass" : "fail",
      dropped === null || invalid === null ? null : dropped + invalid,
      dropped === null || invalid === null ? "write-loss measurements are missing" : "explicit write-loss accounting",
    ),
    overhead: gate(
      overheadRatio === null ? "unknown" : overheadRatio <= 0.01 ? "pass" : "fail",
      overheadRatio,
      overheadRatio === null ? "duration or telemetry overhead measurements are missing" : "aggregate pre-terminal telemetry overhead / durationMs",
    ),
    correlation: gate(
      missingCorrelationRate === null ? "unknown" : missingCorrelationRate <= 0.1 ? "pass" : missingCorrelationRate <= 0.25 ? "warn" : "fail",
      missingCorrelationRate,
      missingCorrelationRate === null ? "correlation coverage is unavailable in this export" : "session-scoped events with trace/parent correlation defects / session-scoped events",
    ),
    orphans: gate(
      terminalWithoutStart === undefined ? "unknown" : terminalWithoutStart === 0 ? "pass" : "fail",
      terminalWithoutStart ?? null,
      terminalWithoutStart === undefined ? "lifecycle-pair coverage measurement is absent from this export" : "terminal lifecycle events without correlated started events",
    ),
    exportRefusals: gate(
      correlation?.exportRefusals === undefined ? "unknown" : correlation.exportRefusals === 0 ? "pass" : "fail",
      correlation?.exportRefusals ?? null,
      "explicit failed export lifecycle events visible in the exported window",
    ),
    coverage: gate(
      !bundle.coverage.missing && bundle.coverage.events > 0 ? "pass" : "fail",
      bundle.coverage.events,
      "curated export coverage exists; missing products are reported outside this gate",
    ),
    familyCoverage: gate(
      familyRatio === 1 ? "pass" : familyRatio > 0 ? "warn" : "fail",
      familyRatio,
      `covered lifecycle families: ${presentFamilies.join(", ") || "none"}; required: ${requiredFamilies.join(", ")}`,
    ),
    usageReconciliation: gate(
      bundle.usage.length === 0 ? "unknown" : "warn",
      bundle.usage.length,
      bundle.usage.length === 0
        ? "no usage measurements are present"
        : "typed usage is exported with source/fidelity, but no independent provider reconciliation source is ingested yet",
    ),
  };
}

function adoptionEligible(gates: Record<string, TelemetryQualityGate>): boolean {
  if (gates.evidenceIntegrity !== undefined && gates.evidenceIntegrity.status !== "pass") return false;
  return gates.validity?.status === "pass"
    && gates.writeFailures?.status === "pass"
    && gates.overhead?.status === "pass"
    && gates.correlation?.status === "pass"
    && gates.orphans?.status === "pass"
    && gates.exportRefusals?.status === "pass"
    && gates.coverage?.status === "pass"
    && gates.familyCoverage?.status === "pass"
    && gates.usageReconciliation?.status === "pass";
}

function missingProduct(product: string): TelemetryProductReport {
  return {
    product,
    status: "missing",
    ingestionId: null,
    ingestedAt: null,
    events: null,
    usageMeasurements: null,
    coverage: null,
    window: null,
    measurementFidelity: null,
    measurementSource: null,
    familyCoverage: null,
    gates: {
      coverage: gate("fail", null, "no curated telemetry export has been ingested; coverage is missing, not zero activity"),
    },
    adoptionEligible: false,
    diagnostics: ["missing telemetry coverage"],
  };
}

/** Build the curated cross-product report from ingestion artifacts only. Missing products remain explicit missing coverage. */
export async function buildTelemetryCrossProductReport(
  io: WorkspaceIO,
  input: {
    controlCommonGitDir: string;
    products: readonly string[];
    at?: Date;
  },
): Promise<TelemetryCrossProductReport> {
  const products: TelemetryProductReport[] = [];
  for (const product of [...input.products].sort()) {
    const dir = path.join(telemetryIngestionDir(input.controlCommonGitDir), product);
    let names: string[] = [];
    try {
      names = (await io.readdir(dir)).map((entry) => entry.name).filter((name) => name.endsWith(".manifest.yaml")).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        products.push(missingProduct(product));
      } else {
        const unavailable = missingProduct(product);
        unavailable.status = "invalid";
        unavailable.diagnostics = [`ingestion directory unreadable: ${error instanceof Error ? error.message : String(error)}`];
        unavailable.gates["coverage"] = gate("unknown", null, "ingestion evidence is unavailable; coverage cannot be evaluated");
        products.push(unavailable);
      }
      continue;
    }
    if (names.length === 0) {
      products.push(missingProduct(product));
      continue;
    }
    const manifests: Array<{ file: string; ingestionId: string; ingestedAt: string; bundleSha256: string }> = [];
    const diagnostics: string[] = [];
    for (const name of names) {
      try {
        const parsed = ingestionManifestSchema.safeParse(parseYaml(await io.readFile(path.join(dir, name))));
        if (parsed.success && parsed.data.product === product) {
          manifests.push({ file: name, ingestionId: parsed.data.ingestionId, ingestedAt: parsed.data.ingestedAt, bundleSha256: parsed.data.bundleSha256 });
        } else {
          diagnostics.push(`${name}: invalid or product-mismatched ingestion manifest`);
        }
      } catch (error) {
        diagnostics.push(`${name}: unreadable ingestion manifest: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const latest = manifests.sort((a, b) => b.ingestedAt.localeCompare(a.ingestedAt))[0];
    if (latest === undefined) {
      if (names.length > 0) {
        // Manifest files exist but none is readable/valid: this is invalid
        // evidence, never missing coverage.
        const invalid = missingProduct(product);
        invalid.status = "invalid";
        invalid.diagnostics = [...diagnostics];
        invalid.gates["coverage"] = gate("unknown", null, "ingestion manifests are present but unreadable or invalid; coverage cannot be evaluated");
        products.push(invalid);
      } else {
        const missing = missingProduct(product);
        missing.diagnostics.push(...diagnostics);
        products.push(missing);
      }
      continue;
    }
    const bundlePath = path.join(dir, latest.file.replace(/\.manifest\.yaml$/, ".bundle.yaml"));
    try {
      const bundleText = await io.readFile(bundlePath);
      const bundleDigest = createHash("sha256").update(bundleText).digest("hex");
      if (bundleDigest !== latest.bundleSha256) {
        throw new Error("bundle digest does not match the ingestion manifest; stored evidence may have been replaced");
      }
      if (latest.ingestionId !== `ingestion-${bundleDigest.slice(0, 16)}`) {
        throw new Error("ingestion id does not match the digest-derived ingestion identity");
      }
      const parsedBundle = telemetryExportBundleSchema.safeParse(parseYaml(bundleText));
      if (!parsedBundle.success) throw new Error(`bundle schema invalid: ${parsedBundle.error.issues[0]?.message ?? "invalid"}`);
      if (parsedBundle.data.product !== product) {
        throw new Error(`bundle product ${parsedBundle.data.product} does not match the ingestion product ${product}; stored evidence may be misattributed`);
      }
      const semanticIssues = telemetryExportBundleSemanticIssues(parsedBundle.data);
      if (semanticIssues.length > 0) throw new Error(`bundle semantics invalid: ${semanticIssues.join("; ")}`);
      const gates = evaluateTelemetryQualityGates(parsedBundle.data);
      // Invalid or unreadable sibling ingestion evidence is an integrity
      // signal: analytics are still computed from the valid latest bundle, but
      // adoption must never proceed on partially corrupt evidence.
      gates["evidenceIntegrity"] = gate(
        diagnostics.length === 0 ? "pass" : "fail",
        diagnostics.length,
        diagnostics.length === 0 ? "all ingestion manifests are valid" : "invalid or unreadable sibling ingestion manifests present",
      );
      products.push({
        product,
        status: "ingested",
        ingestionId: latest.ingestionId,
        ingestedAt: latest.ingestedAt,
        events: parsedBundle.data.coverage.events,
        usageMeasurements: parsedBundle.data.usage.length,
        coverage: parsedBundle.data.coverage,
        window: parsedBundle.data.window,
        measurementFidelity: parsedBundle.data.totals.measurementFidelity ?? null,
        measurementSource: parsedBundle.data.totals.measurementSource ?? null,
        familyCoverage: parsedBundle.data.totals.byKind,
        gates,
        adoptionEligible: adoptionEligible(gates),
        diagnostics,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      products.push({
        product,
        status: "invalid",
        ingestionId: latest.ingestionId,
        ingestedAt: latest.ingestedAt,
        events: null,
        usageMeasurements: null,
        coverage: null,
        window: null,
        measurementFidelity: null,
        measurementSource: null,
        familyCoverage: null,
        gates: { validity: gate("fail", null, message) },
        adoptionEligible: false,
        diagnostics: [...diagnostics, message],
      });
    }
  }
  const blockingProducts = products.filter((product) => !product.adoptionEligible).map((product) => product.product);
  return {
    schema: TELEMETRY_REPORT_SCHEMA,
    generatedAt: (input.at ?? new Date()).toISOString(),
    products,
    totals: {
      activeProducts: products.length,
      ingestedProducts: products.filter((product) => product.status === "ingested").length,
      missingProducts: products.filter((product) => product.status === "missing").length,
      invalidProducts: products.filter((product) => product.status === "invalid").length,
    },
    fleet: {
      adoptionEligible: products.length > 0 && blockingProducts.length === 0,
      blockingProducts,
      missingCoverageProducts: products.filter((product) => product.status === "missing").map((product) => product.product),
    },
  };
}
