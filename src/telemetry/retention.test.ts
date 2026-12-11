/*
<MODULE_CONTRACT>
<purpose>RFC-0051 tiered telemetry retention and rotation tests.</purpose>
<non-goals><item>No real-store mutation; all fixtures are temporary.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0051: cover retention tiers, dry-run, active sessions, and tombstones</item></CHANGE_SUMMARY>
*/

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { ambientIo } from "../utils/io.ts";
import type { WorkspaceIO } from "../types.ts";
import type { TelemetryEvent } from "./events.ts";
import { readTelemetryTombstones } from "./migration.ts";
import { rotateTelemetryEvidence } from "./retention.ts";
import { telemetryEventsDir } from "./store.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(): string {
  const common = mkdtempSync(path.join(tmpdir(), "telemetry-retention-"));
  dirs.push(common);
  return common;
}

function event(kind: TelemetryEvent["kind"], at: string, eventId: string, sessionId?: string): TelemetryEvent {
  return {
    schema: "forge/telemetry-event@1",
    eventId,
    kind,
    phase: "finished",
    at,
    product: "forge",
    traceId: eventId,
    invocationId: eventId,
    ...(sessionId === undefined ? {} : { sessionId }),
    actor: { type: "forge", name: "test" },
    outcome: "success",
    usage: [],
    artifacts: [],
    redaction: "metadata-only",
  };
}

describe("rotateTelemetryEvidence", () => {
  test("expires high-frequency lines before lifecycle lines and records exact tombstones", async () => {
    const common = fixture();
    const oldTool = event("tool", "2026-11-20T00:00:00.000Z", "11111111-1111-4111-8111-111111111111");
    const oldCommand = event("command", "2026-11-20T00:00:00.000Z", "22222222-2222-4222-8222-222222222222");
    const recentTool = event("tool", "2026-12-10T00:00:00.000Z", "33333333-3333-4333-8333-333333333333");
    await ambientIo.writeFile(path.join(telemetryEventsDir(common), "2026-11-20.jsonl"), `${JSON.stringify(oldTool)}\n${JSON.stringify(oldCommand)}\n`);
    await ambientIo.writeFile(path.join(telemetryEventsDir(common), "2026-12-10.jsonl"), `${JSON.stringify(recentTool)}\n`);
    const now = new Date("2026-12-11T00:00:00.000Z");
    const dry = await rotateTelemetryEvidence(ambientIo, common, { now, dryRun: true });
    expect(dry.expired).toBe(1);
    expect(readFileSync(path.join(telemetryEventsDir(common), "2026-11-20.jsonl"), "utf8")).toContain(oldTool.eventId);
    const rotated = await rotateTelemetryEvidence(ambientIo, common, { now });
    expect(rotated.expired).toBe(1);
    const retained = readFileSync(path.join(telemetryEventsDir(common), "2026-11-20.jsonl"), "utf8");
    expect(retained).not.toContain(oldTool.eventId);
    expect(retained).toContain(oldCommand.eventId);
    expect(readFileSync(path.join(telemetryEventsDir(common), "2026-12-10.jsonl"), "utf8")).toContain(recentTool.eventId);
    const tombstones = await readTelemetryTombstones(ambientIo, common);
    const expired = tombstones.tombstones.find((tombstone) => tombstone.action === "retention-expired");
    expect(expired?.source.eventId).toBe(oldTool.eventId);
    expect(expired?.provenance.command).toBe("telemetry.rotate");
    expect(rotated.manifestPath).toBeDefined();
  });


  test("writes exact tombstones before deletion and reruns without duplicate tombstones after a crash", async () => {
    const common = fixture();
    const oldTool = event("tool", "2026-11-20T00:00:00.000Z", "55555555-5555-4555-8555-555555555555");
    const filePath = path.join(telemetryEventsDir(common), "2026-11-20.jsonl");
    await ambientIo.writeFile(filePath, `${JSON.stringify(oldTool)}
`);
    const now = new Date("2026-12-11T00:00:00.000Z");
    const crashingIo: WorkspaceIO = {
      ...ambientIo,
      writeFile: async (target, content) => {
        if (target === filePath) throw new Error("injected rotation crash");
        await ambientIo.writeFile(target, content);
      },
    };
    await expect(rotateTelemetryEvidence(crashingIo, common, { now })).rejects.toThrow("injected rotation crash");
    expect(readFileSync(filePath, "utf8")).toContain(oldTool.eventId);
    const afterCrash = await readTelemetryTombstones(ambientIo, common);
    expect(afterCrash.tombstones.filter((tombstone) => tombstone.action === "retention-expired")).toHaveLength(1);
    expect(afterCrash.tombstones[0]?.rotationId).toMatch(/^rotation-2026-12-11-[0-9a-f]{12}$/);
    expect(afterCrash.tombstones[0]?.provenance.nonDestructive).toBe(false);

    const rerun = await rotateTelemetryEvidence(ambientIo, common, { now });
    expect(rerun.errors).toEqual([]);
    expect(readFileSync(filePath, "utf8")).toBe("");
    const afterRerun = await readTelemetryTombstones(ambientIo, common);
    expect(afterRerun.tombstones.filter((tombstone) => tombstone.action === "retention-expired")).toHaveLength(1);
    expect(afterRerun.schemaInvalidLines).toBe(0);
  });

  test("retains malformed evidence and protects active session lines with protection tombstones", async () => {
    const common = fixture();
    const active = event("command", "2025-01-01T00:00:00.000Z", "44444444-4444-4444-8444-444444444444", "auto:session-260101-01-active");
    await ambientIo.writeFile(path.join(telemetryEventsDir(common), "2025-01-01.jsonl"), `${JSON.stringify(active)}\nnot-json\n`);
    const result = await rotateTelemetryEvidence(ambientIo, common, {
      now: new Date("2026-12-11T00:00:00.000Z"),
      activeSessionIds: new Set(["auto:session-260101-01-active"]),
    });
    expect(result.expired).toBe(0);
    expect(result.activeSessionProtected).toBe(1);
    expect(result.invalidRetained).toBe(1);
    const retained = readFileSync(path.join(telemetryEventsDir(common), "2025-01-01.jsonl"), "utf8");
    expect(retained).toContain(active.eventId);
    expect(retained).toContain("not-json");
    const tombstones = await readTelemetryTombstones(ambientIo, common);
    expect(tombstones.tombstones.some((tombstone) => tombstone.action === "active-session-protected" && tombstone.source.eventId === active.eventId)).toBe(true);
  });
});
