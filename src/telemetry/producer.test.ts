/*
<MODULE_CONTRACT>
<purpose>RFC-0050 bounded telemetry producer accounting tests.</purpose>
<non-goals><item>No filesystem durability or command lifecycle semantics.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0050: pin single-owner append-failure accounting</item></CHANGE_SUMMARY>
*/

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

import type { WorkspaceIO } from "../types.ts";
import { ambientIo } from "../utils/io.ts";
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
  const encoder = new TextEncoder();
  function prefixIo(content: string | Uint8Array, observed: { maxBytes?: number; prefixReads: number }): WorkspaceIO {
    const bytes = typeof content === "string" ? encoder.encode(content) : content;
    return {
      readFileBytesPrefix: async (_path: string, maxBytes: number) => {
        observed.prefixReads++;
        observed.maxBytes = maxBytes;
        return bytes.slice(0, maxBytes);
      },
    } as unknown as WorkspaceIO;
  }

  test("invalid display-style project names fall back to unknown instead of poisoning event schema", async () => {
    const observed = { prefixReads: 0 } as { prefixReads: number; maxBytes?: number };
    const io = prefixIo("project:\n  name: My Project\n", observed);
    expect(await readTelemetryProductName(io, "/tmp/repo")).toBe("unknown");
    expect(observed.prefixReads).toBe(1);
  });

  test("valid product names are read through the bounded-prefix capability", async () => {
    const observed = { prefixReads: 0 } as { prefixReads: number; maxBytes?: number };
    const io = prefixIo("project:\n  name: forge\n", observed);
    expect(await readTelemetryProductName(io, "/tmp/repo")).toBe("forge");
    expect(observed.maxBytes).toBe(64 * 1024 + 1);
  });

  test("oversize product config is rejected from the bounded prefix without an unbounded read", async () => {
    const observed = { prefixReads: 0 } as { prefixReads: number; maxBytes?: number };
    const oversized = new Uint8Array(70 * 1024).fill(97);
    const io = prefixIo(oversized, observed);
    expect(await readTelemetryProductName(io, "/tmp/repo")).toBe("unknown");
    expect(observed.prefixReads).toBe(1);
    expect(observed.maxBytes).toBe(64 * 1024 + 1);
  });

  test("missing bounded-prefix capability fails closed to unknown", async () => {
    const io = { readFile: async () => "project:\n  name: forge\n" } as unknown as WorkspaceIO;
    expect(await readTelemetryProductName(io, "/tmp/repo")).toBe("unknown");
  });

  test("ambient bounded-prefix reader fills short reads but never exceeds the cap", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "telemetry-prefix-read-"));
    try {
      const file = path.join(dir, "forge.yaml");
      writeFileSync(file, new Uint8Array(70 * 1024).fill(97));
      const bytes = await ambientIo.readFileBytesPrefix?.(file, 64 * 1024 + 1);
      expect(bytes?.byteLength).toBe(64 * 1024 + 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("malformed utf8 product config fails closed to unknown", async () => {
    const observed = { prefixReads: 0 } as { prefixReads: number; maxBytes?: number };
    const io = prefixIo(new Uint8Array([0xff, 0xfe, 0xfd]), observed);
    expect(await readTelemetryProductName(io, "/tmp/repo")).toBe("unknown");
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
