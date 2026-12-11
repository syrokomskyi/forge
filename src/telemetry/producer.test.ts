/*
<MODULE_CONTRACT>
<purpose>RFC-0050 bounded telemetry producer accounting tests.</purpose>
<non-goals><item>No filesystem durability or command lifecycle semantics.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0050: pin single-owner append-failure accounting</item></CHANGE_SUMMARY>
*/

import { randomUUID } from "node:crypto";
import { describe, expect, test } from "vitest";

import type { WorkspaceIO } from "../types.ts";
import type { TelemetryEvent } from "./events.ts";
import { appendTelemetryWithinBudget, readTelemetryProductName } from "./producer.ts";

function event(): TelemetryEvent {
  const id = randomUUID();
  return {
    schema: "forge/telemetry-event@1",
    eventId: id,
    kind: "command",
    phase: "started",
    at: new Date().toISOString(),
    product: "forge",
    traceId: id,
    invocationId: id,
    actor: { type: "forge", name: "forge-cli" },
    usage: [],
    artifacts: [],
    redaction: "metadata-only",
    payload: { commandName: "example.command", argvCount: 0 },
  };
}

describe("appendTelemetryWithinBudget", () => {
  test("invalid display-style project names fall back to unknown instead of poisoning event schema", async () => {
    const io = { stat: async () => ({ isFile: true, isDirectory: false, mtimeMs: 0, size: 32 }), readFile: async () => "project:\n  name: My Project\n" } as unknown as WorkspaceIO;
    expect(await readTelemetryProductName(io, "/tmp/repo")).toBe("unknown");
  });


  test("oversize product config falls back before reading or YAML parsing", async () => {
    let reads = 0;
    const io = {
      stat: async () => ({ isFile: true, isDirectory: false, mtimeMs: 0, size: 71 * 1024 }),
      readFile: async () => {
        reads++;
        return "project:\n  name: forge\n";
      },
    } as unknown as WorkspaceIO;
    expect(await readTelemetryProductName(io, "/tmp/repo")).toBe("unknown");
    expect(reads).toBe(0);
  });

  test("caller-owned append-failure accounting writes one health attempt without duplicate store self-accounting", async () => {
    let appendCalls = 0;
    const io = {
      stat: async () => ({}),
      exec: async () => ({ exitCode: 0, stdout: "/tmp/repo/.git\n", stderr: "" }),
      mkdir: async () => undefined,
      appendFile: async () => {
        appendCalls++;
        throw new Error("append denied");
      },
    } as unknown as WorkspaceIO;
    const result = await appendTelemetryWithinBudget(io, "/tmp/repo", [event()], 100);
    expect(result.warning).toContain("caller-owned telemetry-health accounting attempted");
    expect(appendCalls).toBe(2);
  });
  test("write and health accounting share one total budget", async () => {
    const io = {
      stat: async () => ({}),
      exec: async () => ({ exitCode: 0, stdout: "/tmp/repo/.git\n", stderr: "" }),
      mkdir: async () => undefined,
      appendFile: async () => new Promise(() => undefined),
    } as unknown as WorkspaceIO;
    const started = Date.now();
    const result = await appendTelemetryWithinBudget(io, "/tmp/repo", [event()], 100);
    const elapsed = Date.now() - started;
    expect(result.warning).toContain("outcome uncertain");
    expect(elapsed).toBeGreaterThanOrEqual(75);
    expect(elapsed).toBeLessThan(150);
  });

});
