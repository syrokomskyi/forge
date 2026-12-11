/*
<MODULE_CONTRACT>
<purpose>RFC-0053 cross-product telemetry report and rollout quality-gate tests.</purpose>
<non-goals><item>No real business roster or raw telemetry access.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0053: cover missing coverage, quality gates, and curated report shape</item></CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { ambientIo } from "../utils/io.ts";
import type { TelemetryExportBundle } from "./export-bundle.ts";
import { ingestTelemetryExportBundle } from "./ingestion.ts";
import { buildTelemetryCrossProductReport, evaluateTelemetryQualityGates } from "./report.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function digest(seed: string): string {
  return seed.padEnd(64, "0").slice(0, 64).replace(/[^0-9a-f]/g, "0");
}

function bundle(product = "alpha"): TelemetryExportBundle {
  return {
    schema: "forge/telemetry-export@1",
    generatedAt: "2026-12-11T00:02:00.000Z",
    product,
    redaction: "metadata-only",
    window: { firstEventAt: "2026-12-10T00:00:00.000Z", lastEventAt: "2026-12-10T00:01:00.000Z" },
    coverage: { events: 4, missing: false, malformedLines: 0, schemaInvalidLines: 0, validationIssues: 0, truncatedTail: false, storeErrors: 0, terminalWithoutStart: 0, legacyMigrated: 0, legacyQuarantined: 0, legacyUnmigrated: 0, legacyMalformed: 0 },
    totals: {
      byKind: { session: 1, skill: 1, command: 1, "external-agent": 1 },
      byPhase: { started: 2, finished: 2 },
      byOutcome: { success: 2, missing: 2 },
      measurementFidelity: { derived: 2 },
      measurementSource: { "forge-runtime": 2 },
      measurementSemantic: { duration: 2 },
    },
    usage: [
      { name: "durationMs", value: 10_000, semantic: "duration", unit: "ms", source: "forge-runtime", fidelity: "derived" },
      { name: "telemetryPreTerminalOverheadMs", value: 50, semantic: "duration", unit: "ms", source: "forge-runtime", fidelity: "derived" },
    ],
    correlation: { eventsWithSessionId: 4, eventsWithParentInvocationId: 4, commandEvents: 1, commandEventsWithSessionId: 1, sessionScopedEvents: 4, sessionCorrelationDefects: 0, exportRefusals: 0 },
    lossAccounting: { telemetryHealthEvents: 0, droppedTelemetryEvents: 0, invalidTelemetryEvents: 0 },
    source: { store: "<git-common-dir>/forge/telemetry/events", rawExported: false, files: [{ partition: "raw", file: "2026-12-10.jsonl", sha256: digest("a"), lines: 4 }], tombstones: [], migrations: [] },
    provenance: { exportCommand: "telemetry.export", eventSchema: "forge/telemetry-event@1", rawExported: false, migrationIds: [], tombstoneDigests: [] },
  };
}

describe("telemetry cross-product report", () => {
  test("reports ingested windows/fidelity/gates and keeps missing products as missing coverage", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "telemetry-report-"));
    dirs.push(root);
    const source = path.join(root, "alpha.yaml");
    writeFileSync(source, stringifyYaml(bundle("alpha")));
    const control = path.join(root, "control-git");
    await ingestTelemetryExportBundle(ambientIo, { bundlePath: source, controlCommonGitDir: control, product: "alpha", at: new Date("2026-12-11T01:00:00Z") });
    const report = await buildTelemetryCrossProductReport(ambientIo, { controlCommonGitDir: control, products: ["alpha", "beta"], at: new Date("2026-12-11T02:00:00Z") });
    expect(report.schema).toBe("forge/telemetry-report@1");
    expect(report.totals).toEqual({ activeProducts: 2, ingestedProducts: 1, missingProducts: 1, invalidProducts: 0 });
    const alpha = report.products.find((product) => product.product === "alpha");
    expect(alpha?.events).toBe(4);
    expect(alpha?.window?.firstEventAt).toBe("2026-12-10T00:00:00.000Z");
    expect(alpha?.measurementFidelity).toEqual({ derived: 2 });
    expect(alpha?.gates.overhead.status).toBe("pass");
    expect(alpha?.gates.validity.status).toBe("pass");
    expect(alpha?.gates.usageReconciliation.status).toBe("warn");
    const beta = report.products.find((product) => product.product === "beta");
    expect(beta?.status).toBe("missing");
    expect(beta?.events).toBeNull();
    expect(beta?.coverage).toBeNull();
    expect(report.fleet.adoptionEligible).toBe(false);
    expect(report.fleet.missingCoverageProducts).toEqual(["beta"]);
  });

  test("marks invalid ingested bundles without converting them into zero activity", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "telemetry-report-invalid-"));
    dirs.push(root);
    const control = path.join(root, "control-git");
    const dir = path.join(control, "forge", "telemetry", "ingestion", "alpha");
    await ambientIo.mkdir(dir);
    const bundleText = "not: a-bundle\n";
    const bundleSha256 = createHash("sha256").update(bundleText).digest("hex");
    const ingestionId = `ingestion-${bundleSha256.slice(0, 16)}`;
    await ambientIo.writeFile(path.join(dir, `${ingestionId}.manifest.yaml`), stringifyYaml({ schema: "forge/telemetry-ingestion@1", ingestionId, ingestedAt: "2026-12-11T00:00:00Z", product: "alpha", bundleSha256 }));
    await ambientIo.writeFile(path.join(dir, `${ingestionId}.bundle.yaml`), bundleText);
    const report = await buildTelemetryCrossProductReport(ambientIo, { controlCommonGitDir: control, products: ["alpha"] });
    expect(report.products[0]?.status).toBe("invalid");
    expect(report.products[0]?.events).toBeNull();
    expect(report.products[0]?.gates.validity.status).toBe("fail");
  });
});

describe("evaluateTelemetryQualityGates", () => {
  test("does not normalize absent loss or overhead measurements to zero", () => {
    const input = bundle();
    input.lossAccounting!.droppedTelemetryEvents = null;
    input.usage = input.usage.filter((usage) => usage.name !== "telemetryPreTerminalOverheadMs");
    const gates = evaluateTelemetryQualityGates(input);
    expect(gates.writeFailures.status).toBe("unknown");
    expect(gates.writeFailures.value).toBeNull();
    expect(gates.overhead.status).toBe("unknown");
    expect(gates.overhead.value).toBeNull();
  });
});
