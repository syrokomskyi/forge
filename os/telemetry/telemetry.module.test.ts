/*
<MODULE_CONTRACT>
<purpose>RFC-0051 telemetry validation/export command tests.</purpose>
<non-goals><item>No broad capture-policy coverage; producer instrumentation tests own that seam.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0051: cover strict telemetry validation and curated export</item></CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, appendFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";

import type { ForgeRuntimeContext } from "../../src/types.ts";
import { ambientIo } from "../../src/utils/io.ts";
import type { TelemetryEvent } from "../../src/telemetry/events.ts";
import { appendTelemetryEvents, telemetryEventsDir } from "../../src/telemetry/store.ts";
import { runTelemetryExport, runTelemetryValidate } from "./telemetry.module.ts";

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

describe("telemetry.validate/export", () => {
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
    expect(valid.summary).toContain("2 malformed");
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
});
