/*
<MODULE_CONTRACT>
<purpose>RFC-0051 telemetry validation/export command tests.</purpose>
<non-goals><item>No broad capture-policy coverage; producer instrumentation tests own that seam.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0051: cover strict telemetry validation and curated export</item></CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, appendFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";

import type { ForgeRuntimeContext } from "../../src/types.ts";
import { ambientIo } from "../../src/utils/io.ts";
import type { TelemetryEvent } from "../../src/telemetry/events.ts";
import { appendTelemetryEvents, telemetryEventsDir, telemetryMigratedEventsDir, telemetryMigrationsDir, telemetryTombstonesDir } from "../../src/telemetry/store.ts";
import { runTelemetryExport, runTelemetryMigrate, runTelemetryValidate } from "./telemetry.module.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(): string {
  const root = mkdtempSync(path.join(tmpdir(), "telemetry-command-"));
  dirs.push(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  writeFileSync(path.join(root, "forge.yaml"), "schema: forge/config@1\nproject:\n  name: forge\n");
  return root;
}

function context(root: string): ForgeRuntimeContext {
  return {
    workspaceRoot: root,
    logger: { info() {}, success() {}, warn() {}, error() {}, section() {} },
    dryRun: false,
    outputFormat: "json",
    io: ambientIo,
  };
}

function event(phase: "started" | "finished" | "completed", invocationId = "dispatch-1"): TelemetryEvent {
  return {
    schema: "forge/telemetry-event@1",
    eventId: randomUUID(),
    kind: "external-agent",
    phase,
    at: new Date().toISOString(),
    product: "forge",
    traceId: invocationId,
    invocationId,
    actor: { type: "external-agent", name: "opencode" },
    ...(phase !== "started" ? { outcome: "success" } : {}),
    usage: phase !== "started" ? [{ name: "reasoningTokens", value: 5, semantic: "reasoning", unit: "token", source: "opencode-stdout", fidelity: "client-reported" }] : [],
    artifacts: [],
    redaction: "metadata-only",
  };
}

describe("telemetry.validate/migrate/export", () => {
  test("validate accepts schema-valid events and export writes a curated metadata-only aggregate", async () => {
    const root = fixture();
    await appendTelemetryEvents(ambientIo, root, [event("started"), event("finished")]);
    const valid = await runTelemetryValidate({ argv: [], flags: {} }, context(root));
    expect(valid.exitCode).toBe(0);
    const exported = await runTelemetryExport({ argv: [], flags: {} }, context(root));
    expect(exported.exitCode).toBe(0);
    const out = (exported.data as { out: string }).out;
    expect(existsSync(out)).toBe(true);
    const bundle = parseYaml(readFileSync(out, "utf8")) as Record<string, unknown>;
    expect(bundle["schema"]).toBe("forge/telemetry-export@1");
    expect(bundle["rawEvents"]).toBeUndefined();
    expect(bundle["events"]).toBeUndefined();
    expect((bundle["source"] as Record<string, unknown>)["rawExported"]).toBe(false);
    expect((bundle["coverage"] as Record<string, unknown>)["events"]).toBe(2);
    expect(JSON.stringify(bundle)).toContain("reasoningTokens");
  });

  test("append failure is fail-open and self-accounted as telemetry-health metadata", async () => {
    const root = fixture();
    const future = event("completed");
    future.at = "2099-01-01T00:00:00.000Z";
    const common = path.join(root, ".git");
    mkdirSync(path.join(telemetryEventsDir(common), "2099-01-01.jsonl"), { recursive: true });
    const result = await appendTelemetryEvents(ambientIo, root, [future]);
    expect(result.written).toBe(0);
    expect(result.warning).toContain("self-accounted");
    const todayFile = path.join(telemetryEventsDir(common), `${new Date().toISOString().slice(0, 10)}.jsonl`);
    const health = readFileSync(todayFile, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(health.some((entry) => entry["kind"] === "telemetry-health" && (entry["payload"] as Record<string, unknown>)["reasonClass"] === "append-failure")).toBe(true);
  });



  test("central writer drops schema-invalid events without persisting unsafe payloads", async () => {
    const root = fixture();
    const unsafe = event("started", "unsafe");
    (unsafe.payload as Record<string, unknown>) = { model: "unsafe model with spaces and secrets" };
    const result = await appendTelemetryEvents(ambientIo, root, [unsafe]);
    expect(result.warning).toContain("schema-invalid");
    const valid = await runTelemetryValidate({ argv: [], flags: {} }, context(root));
    expect(valid.exitCode).toBe(0);
    const exported = await runTelemetryExport({ argv: [], flags: {} }, context(root));
    expect(exported.exitCode).toBe(0);
    const out = (exported.data as { out: string }).out;
    expect(readFileSync(out, "utf8")).toContain("invalidTelemetryEvents");
  });

  test("newline-terminated invalid final JSON is malformed rather than a crash tail", async () => {
    const root = fixture();
    const dir = telemetryEventsDir(path.join(root, ".git"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${new Date().toISOString().slice(0, 10)}.jsonl`), "not-json\n", "utf8");
    const valid = await runTelemetryValidate({ argv: [], flags: {} }, context(root));
    expect(valid.exitCode).toBe(1);
    expect((valid.data as { malformedLines: number }).malformedLines).toBe(1);
    expect((valid.data as { truncatedTail: boolean }).truncatedTail).toBe(false);
  });


  test("validation separates malformed JSON lines from schema-invalid records", async () => {
    const root = fixture();
    const dir = telemetryEventsDir(path.join(root, ".git"));
    mkdirSync(dir, { recursive: true });
    const invalid = event("started");
    invalid.artifacts = [{ role: "stdout", path: "/tmp/raw-path" }];
    const file = path.join(dir, `${new Date().toISOString().slice(0, 10)}.jsonl`);
    writeFileSync(file, `${JSON.stringify(invalid)}\nnot-json\n`, "utf8");
    const valid = await runTelemetryValidate({ argv: [], flags: {} }, context(root));
    expect(valid.exitCode).toBe(1);
    expect((valid.data as { malformedLines: number }).malformedLines).toBe(1);
    expect((valid.data as { schemaInvalidLines: number }).schemaInvalidLines).toBe(1);
    expect(valid.summary).toContain("2 current defect(s)");
  });

  test("terminal lifecycle events without correlated starts fail validation and export", async () => {
    const root = fixture();
    await appendTelemetryEvents(ambientIo, root, [event("finished", "orphan")]);
    const valid = await runTelemetryValidate({ argv: [], flags: {} }, context(root));
    expect(valid.exitCode).toBe(1);
    expect((valid.data as { terminalWithoutStart: number }).terminalWithoutStart).toBe(1);
    const exported = await runTelemetryExport({ argv: [], flags: {} }, context(root));
    expect(exported.exitCode).toBe(1);
  });

  test("validate rejects malformed non-tail records and export refuses them", async () => {
    const root = fixture();
    await appendTelemetryEvents(ambientIo, root, [event("started")]);
    const dir = telemetryEventsDir(path.join(root, ".git"));
    const file = path.join(dir, `${new Date().toISOString().slice(0, 10)}.jsonl`);
    appendFileSync(file, "{\"schema\":\"forge/telemetry-event@1\"\n", "utf8");
    appendFileSync(file, "not-json\n", "utf8");
    mkdirSync(dir, { recursive: true });
    const valid = await runTelemetryValidate({ argv: [], flags: {} }, context(root));
    expect(valid.exitCode).toBe(1);
    const exported = await runTelemetryExport({ argv: [], flags: {} }, context(root));
    expect(exported.exitCode).toBe(1);
    expect((exported.data as { error: string }).error).toContain("refused");
  });

  test("legacy pre-hardening artifact paths migrate non-destructively into validated canonical evidence", async () => {
    const root = fixture();
    const common = path.join(root, ".git");
    const rawDir = telemetryEventsDir(common);
    mkdirSync(rawDir, { recursive: true });
    const legacy = event("started", "legacy-dispatch");
    const artifactSha256 = "a".repeat(64);
    legacy.artifacts = [{ role: "stdout", path: "/tmp/telemetry-pilot-legacy.md", sha256: artifactSha256, bytes: 42 }];
    const day = legacy.at.slice(0, 10);
    const rawPath = path.join(rawDir, `${day}.jsonl`);
    const rawLine = JSON.stringify(legacy);
    writeFileSync(rawPath, `${rawLine}\n`, "utf8");

    const initial = await runTelemetryValidate({ argv: [], flags: {} }, context(root));
    expect(initial.exitCode).toBe(1);
    expect((initial.data as { schemaInvalidLines: number }).schemaInvalidLines).toBe(1);

    const dryRun = await runTelemetryMigrate({ argv: [], flags: { "dry-run": true } }, context(root));
    expect(dryRun.exitCode).toBe(0);
    expect((dryRun.data as { counts: { migrated: number } }).counts.migrated).toBe(1);
    expect(existsSync(telemetryTombstonesDir(common))).toBe(false);

    const applied = await runTelemetryMigrate({ argv: [], flags: {} }, context(root));
    expect(applied.exitCode).toBe(0);
    expect((applied.data as { counts: { migrated: number } }).counts.migrated).toBe(1);
    expect(readFileSync(rawPath, "utf8")).toBe(`${rawLine}\n`);

    const migratedDay = path.join(telemetryMigratedEventsDir(common), `${day}.jsonl`);
    const migrated = JSON.parse(readFileSync(migratedDay, "utf8").trim()) as TelemetryEvent;
    expect(migrated.eventId).toBe(legacy.eventId);
    expect(migrated.artifacts[0]?.path).toBe(`external-artifact/${artifactSha256.slice(0, 16)}`);

    const tombstoneFiles = readdirSync(telemetryTombstonesDir(common)).filter((name) => name.endsWith(".jsonl"));
    expect(tombstoneFiles).toHaveLength(1);
    const tombstone = JSON.parse(readFileSync(path.join(telemetryTombstonesDir(common), tombstoneFiles[0]!), "utf8").trim()) as Record<string, unknown>;
    expect(tombstone["action"]).toBe("migrated");
    expect((tombstone["source"] as Record<string, unknown>)["file"]).toBe(`${day}.jsonl`);
    expect((tombstone["source"] as Record<string, unknown>)["line"]).toBe(1);

    const manifestFiles = readdirSync(telemetryMigrationsDir(common)).filter((name) => name.endsWith(".yaml"));
    expect(manifestFiles).toHaveLength(1);
    const manifest = parseYaml(readFileSync(path.join(telemetryMigrationsDir(common), manifestFiles[0]!), "utf8")) as Record<string, unknown>;
    expect(manifest["status"]).toBe("completed");
    expect(manifest["nonDestructive"]).toBe(true);

    const valid = await runTelemetryValidate({ argv: [], flags: {} }, context(root));
    expect(valid.exitCode).toBe(0);
    expect((valid.data as { legacy: { migrated: number; unmigrated: number } }).legacy).toMatchObject({ migrated: 1, unmigrated: 0 });

    const exported = await runTelemetryExport({ argv: [], flags: {} }, context(root));
    expect(exported.exitCode).toBe(0);
    const out = (exported.data as { out: string }).out;
    const bundleText = readFileSync(out, "utf8");
    const bundle = parseYaml(bundleText) as Record<string, unknown>;
    expect((bundle["coverage"] as Record<string, unknown>)["legacyMigrated"]).toBe(1);
    expect((bundle["coverage"] as Record<string, unknown>)["events"]).toBe(1);
    expect((bundle["provenance"] as Record<string, unknown>)["migrationIds"]).toHaveLength(1);
    expect(bundleText).not.toContain("/tmp/telemetry-pilot-legacy.md");
    expect(bundle["events"]).toBeUndefined();

    const second = await runTelemetryMigrate({ argv: [], flags: {} }, context(root));
    expect((second.data as { counts: { migrated: number; alreadyTombstoned: number } }).counts).toMatchObject({ migrated: 0, alreadyTombstoned: 1 });

    const manifestPath = path.join(telemetryMigrationsDir(common), manifestFiles[0]!);
    const interrupted = readFileSync(manifestPath, "utf8").replace("status: completed", "status: started").replace(/^completedAt:.*\n/m, "");
    writeFileSync(manifestPath, interrupted, "utf8");
    const recovered = await runTelemetryMigrate({ argv: [], flags: {} }, context(root));
    expect(recovered.exitCode).toBe(0);
    expect(parseYaml(readFileSync(manifestPath, "utf8")) as Record<string, unknown>).toMatchObject({ status: "completed" });
    const tombstoneLines = readFileSync(path.join(telemetryTombstonesDir(common), tombstoneFiles[0]!), "utf8").trim().split("\n");
    expect(tombstoneLines).toHaveLength(1);
  });
});
