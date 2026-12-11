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
import { rotateTelemetryEvidence, validateTelemetryRetentionManifests } from "./retention.ts";
import { telemetryEventsDir, telemetryTombstonesDir } from "./store.ts";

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

  test("completes a pre-rewrite crash deletion in recovery and preserves the reconstructed manifest and batch linkage", async () => {
    const common = fixture();
    const oldTool = event("tool", "2026-11-20T00:00:00.000Z", "88888888-8888-4888-8888-888888888888");
    const filePath = path.join(telemetryEventsDir(common), "2026-11-20.jsonl");
    await ambientIo.writeFile(filePath, `${JSON.stringify(oldTool)}\n`);
    const now = new Date("2026-12-11T00:00:00.000Z");
    const crashingIo: WorkspaceIO = {
      ...ambientIo,
      writeFile: async (target, content) => {
        if (target === filePath) throw new Error("injected rotation crash");
        await ambientIo.writeFile(target, content);
      },
    };
    await expect(rotateTelemetryEvidence(crashingIo, common, { now })).rejects.toThrow("injected rotation crash");
    // crash before rewrite: tombstone batch exists, source line still present, no manifest
    expect(readFileSync(filePath, "utf8")).toContain(oldTool.eventId);
    const rerun = await rotateTelemetryEvidence(ambientIo, common, { now });
    expect(rerun.errors).toEqual([]);
    // recovery completed the authorized deletion and certified it in a manifest
    expect(readFileSync(filePath, "utf8")).toBe("");
    const validation = await validateTelemetryRetentionManifests(ambientIo, common);
    expect(validation.errors).toEqual([]);
    const tombstones = await readTelemetryTombstones(ambientIo, common);
    const rotationId = tombstones.tombstones.find((tombstone) => tombstone.action === "retention-expired")?.rotationId;
    expect(rotationId).toBeDefined();
    const recovered = validation.manifests.find((manifest) => manifest.rotationId === rotationId);
    expect(recovered?.resumed).toBe(true);
    expect(recovered?.counts.tombstones).toBe(1);
    expect(recovered?.tombstoneFile).toBe(`${rotationId}.jsonl`);
    // a further same-day rotation must not overwrite or invalidate the recovered manifest
    const again = await rotateTelemetryEvidence(ambientIo, common, { now });
    expect(again.errors).toEqual([]);
    const after = await validateTelemetryRetentionManifests(ambientIo, common);
    expect(after.errors).toEqual([]);
    const stillThere = after.manifests.find((manifest) => manifest.rotationId === rotationId);
    expect(stillThere?.counts.tombstones).toBe(1);
    expect(stillThere?.tombstoneFile).toBe(`${rotationId}.jsonl`);
  });

  test("rejects nonpositive retention windows before any deletion", async () => {
    const common = fixture();
    const oldTool = event("tool", "2026-11-20T00:00:00.000Z", "99999999-9999-4999-8999-999999999999");
    const filePath = path.join(telemetryEventsDir(common), "2026-11-20.jsonl");
    await ambientIo.writeFile(filePath, `${JSON.stringify(oldTool)}\n`);
    const now = new Date("2026-12-11T00:00:00.000Z");
    await expect(rotateTelemetryEvidence(ambientIo, common, { now, highFrequencyDays: 0 })).rejects.toThrow("positive integers");
    await expect(rotateTelemetryEvidence(ambientIo, common, { now, lifecycleDays: -3 })).rejects.toThrow("positive integers");
    expect(readFileSync(filePath, "utf8")).toContain(oldTool.eventId);
    const tombstones = await readTelemetryTombstones(ambientIo, common);
    expect(tombstones.tombstones).toHaveLength(0);
  });

  test("recovery deletes only exact line digests, sparing a distinct record sharing an eventId", async () => {
    const common = fixture();
    const sharedId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const oldTool = event("tool", "2026-11-20T00:00:00.000Z", sharedId);
    const sibling = { ...oldTool, at: "2026-12-10T00:00:00.000Z", outcome: "failure" as const };
    const filePath = path.join(telemetryEventsDir(common), "2026-11-20.jsonl");
    await ambientIo.writeFile(filePath, `${JSON.stringify(oldTool)}\n${JSON.stringify(sibling)}\n`);
    const now = new Date("2026-12-11T00:00:00.000Z");
    // crash after the tombstone batch but before the rewrite leaves both lines present
    let crashed = false;
    const crashingIo: WorkspaceIO = {
      ...ambientIo,
      writeFile: async (target, content) => {
        if (target === filePath && !crashed) {
          crashed = true;
          throw new Error("injected rotation crash");
        }
        await ambientIo.writeFile(target, content);
      },
    };
    await expect(rotateTelemetryEvidence(crashingIo, common, { now })).rejects.toThrow("injected rotation crash");
    const rerun = await rotateTelemetryEvidence(ambientIo, common, { now });
    expect(rerun.errors).toEqual([]);
    // exactly one physical line carried the tombstoned digest; the distinct sibling survives
    const retained = readFileSync(filePath, "utf8");
    expect(retained).toContain(sharedId);
    expect(retained).toContain('"failure"');
    expect(retained).not.toContain('"success"');
  });

  test("resumes a crash-interrupted rotation and reconstructs protection-only file rows", async () => {
    const common = fixture();
    // Simulated crash: the rotation rewrote sources and wrote its tombstone
    // batch but died before writing the manifest. One tombstoned file carries
    // only an active-session protection, the other a real expiry.
    const rotationId = "rotation-2026-12-10-deadbeef0001";
    const protectedEvent = event("command", "2026-11-01T00:00:00.000Z", "66666666-6666-4666-8666-666666666666", "session-active");
    const tombstone = (action: string, file: string, line: number, eventId: string) => JSON.stringify({
      schema: "forge/telemetry-tombstone@1",
      tombstoneId: `tb-${eventId.slice(0, 16)}`,
      at: "2026-12-10T00:00:00.000Z",
      action,
      reasonClass: action === "retention-expired" ? "retention-policy" : "active-session",
      source: { file, line, sha256: "0".repeat(64), eventId },
      rotationId,
      provenance: action === "retention-expired" ? { command: "telemetry.rotate", nonDestructive: false } : { command: "telemetry.rotate", nonDestructive: true },
    });
    const batch = [
      tombstone("retention-expired", "2026-11-01.jsonl", 1, "77777777-7777-4777-8777-777777777777"),
      tombstone("active-session-protected", "2026-11-02.jsonl", 1, protectedEvent.eventId),
    ].join("\n") + "\n";
    await ambientIo.mkdir(telemetryTombstonesDir(common));
    await ambientIo.writeFile(path.join(telemetryTombstonesDir(common), `${rotationId}.jsonl`), batch);
    // post-rewrite source state: expiry removed, protected event retained
    await ambientIo.writeFile(path.join(telemetryEventsDir(common), "2026-11-02.jsonl"), `${JSON.stringify(protectedEvent)}\n`);
    const before = await validateTelemetryRetentionManifests(ambientIo, common);
    expect(before.errors.some((message) => message.includes(rotationId))).toBe(true);
    await rotateTelemetryEvidence(ambientIo, common, { now: new Date("2026-12-11T00:00:00.000Z"), activeSessionIds: new Set(["session-active"]) });
    const after = await validateTelemetryRetentionManifests(ambientIo, common);
    expect(after.errors).toEqual([]);
    const manifest = after.manifests.find((entry) => entry.rotationId === rotationId);
    expect(manifest).toBeDefined();
    expect(manifest?.resumed).toBe(true);
    const protectionOnly = manifest?.files.find((row) => row.file === "2026-11-02.jsonl");
    expect(protectionOnly?.protected).toBe(1);
    expect(protectionOnly?.expired).toBe(0);
  });

});
