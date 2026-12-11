/*
<MODULE_CONTRACT>
<purpose>RFC-0052 telemetry ingestion tests.</purpose>
<non-goals><item>No business-roster targeting; command tests own that integration.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0052: cover schema-validated idempotent ingestion</item></CHANGE_SUMMARY>
*/

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { ambientIo } from "../utils/io.ts";
import type { TelemetryExportBundle } from "./export-bundle.ts";
import { ingestTelemetryExportBundle } from "./ingestion.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function bundle(product = "forge"): TelemetryExportBundle {
  return {
    schema: "forge/telemetry-export@1",
    generatedAt: "2026-12-11T00:00:00.000Z",
    product,
    redaction: "metadata-only",
    window: { firstEventAt: "2026-12-10T00:00:00.000Z", lastEventAt: "2026-12-10T00:01:00.000Z" },
    coverage: { events: 2, missing: false, malformedLines: 0, schemaInvalidLines: 0, validationIssues: 0, truncatedTail: false, storeErrors: 0, terminalWithoutStart: 0, legacyMigrated: 0, legacyQuarantined: 0, legacyUnmigrated: 0, legacyMalformed: 0 },
    totals: { byKind: { command: 2 }, byPhase: { started: 1, finished: 1 }, byOutcome: { success: 1, missing: 1 }, measurementFidelity: {}, measurementSource: {}, measurementSemantic: {} },
    usage: [],
    lossAccounting: { telemetryHealthEvents: 0, droppedTelemetryEvents: null, invalidTelemetryEvents: null },
    source: { store: "<git-common-dir>/forge/telemetry/events", rawExported: false, files: [{ partition: "raw", file: "2026-12-10.jsonl", sha256: "0".repeat(64), lines: 2 }], tombstones: [], migrations: [] },
    provenance: { exportCommand: "telemetry.export", eventSchema: "forge/telemetry-event@1", rawExported: false, migrationIds: [], tombstoneDigests: [] },
  };
}

describe("ingestTelemetryExportBundle", () => {
  test("ingests schema-valid metadata-only bundles idempotently", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "telemetry-ingest-"));
    dirs.push(root);
    const source = path.join(root, "bundle.yaml");
    writeFileSync(source, stringifyYaml(bundle()));
    const control = path.join(root, "control-git");
    const first = await ingestTelemetryExportBundle(ambientIo, { bundlePath: source, controlCommonGitDir: control, product: "forge", at: new Date("2026-12-11T01:00:00Z") });
    expect(first.alreadyIngested).toBe(false);
    const second = await ingestTelemetryExportBundle(ambientIo, { bundlePath: source, controlCommonGitDir: control, product: "forge" });
    expect(second.alreadyIngested).toBe(true);
    expect(second.ingestionId).toBe(first.ingestionId);
    const manifest = readFileSync(first.manifestPath, "utf8");
    expect(manifest).toContain("forge/telemetry-ingestion@1");
    expect(manifest).toContain("rawExported: false");
  });

  test("refuses product mismatch and malformed bundles", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "telemetry-ingest-refuse-"));
    dirs.push(root);
    const source = path.join(root, "bundle.yaml");
    writeFileSync(source, stringifyYaml(bundle("other")));
    await expect(ingestTelemetryExportBundle(ambientIo, { bundlePath: source, controlCommonGitDir: path.join(root, "control"), product: "forge" })).rejects.toThrow("does not match");
    writeFileSync(source, "not: a-bundle\n");
    await expect(ingestTelemetryExportBundle(ambientIo, { bundlePath: source, controlCommonGitDir: path.join(root, "control"), product: "forge" })).rejects.toThrow("schema validation");
  });
});
