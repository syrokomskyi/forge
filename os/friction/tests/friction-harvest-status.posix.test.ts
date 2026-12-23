/*
<MODULE_CONTRACT>
<purpose>POSIX coverage-projection evidence for RFC-0091 — real telemetry/journal inputs, deterministic coverage matching, fail-open verdicts, and metadata-only output.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0091: harvest status evidence tests</item></CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import type { ForgeRuntimeContext } from "../../../src/types.ts";
import type { TelemetryEvent } from "../../../src/telemetry/events.ts";
import { appendTelemetryEvents } from "../../../src/telemetry/store.ts";
import { runHarvestStatus, uncoverTriggers } from "../handlers/harvest-status.ts";
import { appendJotJournalLine } from "../journal.ts";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "harvest-status-test-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

function ctx(): ForgeRuntimeContext {
  return {
    workspaceRoot: root,
    dryRun: false,
    outputFormat: "json",
    io: ambientIo,
    logger: { section: () => {}, info: () => {}, warn: () => {}, error: () => {}, success: () => {} },
  };
}

function commandEvent(input: { invocationId: string; commandName: string; at: string; outcome?: "success" | "failure"; dryRun?: boolean; sessionId?: string }): TelemetryEvent {
  return {
    schema: "forge/telemetry-event@1",
    eventId: randomUUID(),
    kind: "command",
    phase: "finished",
    at: input.at,
    product: "forge",
    traceId: input.invocationId,
    invocationId: input.invocationId,
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    actor: { type: "forge", name: "forge-cli" },
    outcome: input.outcome ?? "success",
    usage: [],
    artifacts: [],
    redaction: "metadata-only",
    payload: { commandName: input.commandName, argvCount: 0, exitCode: input.outcome === "failure" ? 1 : 0, ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }) },
  };
}

async function status() {
  return runHarvestStatus({ argv: [], flags: { since: "2026-12-23", until: "2026-12-24" } }, ctx());
}

describe("friction.harvest.status", () => {
  test("missing telemetry degrades to no-activity with a declared reason and exits 0", async () => {
    const result = await status();
    expect(result.exitCode).toBe(0);
    expect(result.data?.verdict).toBe("no-activity");
    expect(result.data?.degradation?.reason).toBe("telemetry-unavailable");
  });

  test("successful non-dry-run boundary completions become uncovered triggers with verdict gaps", async () => {
    await appendTelemetryEvents(ambientIo, root, [
      commandEvent({ invocationId: "trigger-1", commandName: "flow.integrate", at: "2026-12-23T10:00:00.000Z" }),
      commandEvent({ invocationId: "ignored-failed", commandName: "flow.close", at: "2026-12-23T10:01:00.000Z", outcome: "failure" }),
      commandEvent({ invocationId: "ignored-dry", commandName: "flow.integrate", at: "2026-12-23T10:02:00.000Z", dryRun: true }),
    ]);
    const result = await status();
    expect(result.exitCode).toBe(0);
    expect(result.data?.verdict).toBe("gaps");
    expect(result.data?.triggerEvents).toBe(1);
    expect(result.data?.uncoveredTriggers).toEqual([{ invocationId: "trigger-1", commandName: "flow.integrate", at: "2026-12-23T10:00:00.000Z" }]);
  });

  test("an exact receipt invocation id covers the trigger and matching never emits jot narrative", async () => {
    await appendTelemetryEvents(ambientIo, root, [commandEvent({ invocationId: "trigger-1", commandName: "flow.integrate", at: "2026-12-23T10:00:00.000Z" })]);
    await appendJotJournalLine(root, {
      schema: "forge/jot-journal@1", kind: "jot", jotId: "J-abc123", at: "2026-12-23T10:00:30.000Z", writer: "direct-main", pain: "SECRET NARRATIVE", ref: "secret-ref", wave: "secret-wave",
    }, ambientIo);
    await appendJotJournalLine(root, {
      schema: "forge/jot-journal@1", kind: "triage", at: "2026-12-23T10:05:00.000Z", writer: "direct-main", boundary: "flow.integrate", triggerInvocationId: "trigger-1", jotsProcessed: 1, jotIds: ["J-abc123"], outcomes: [{ type: "friction", id: "F-0001" }],
    }, ambientIo);
    const result = await status();
    expect(result.exitCode).toBe(0);
    expect(result.data?.verdict).toBe("covered");
    expect(result.data?.triggerEvents).toBe(1);
    expect(result.data?.triageLines).toBe(1);
    expect(result.data?.uncoveredTriggers).toEqual([]);
    expect(result.data?.openJots).toBe(0);
    expect(JSON.stringify(result.data)).not.toContain("SECRET NARRATIVE");
    expect(JSON.stringify(result.data)).not.toContain("secret-ref");
    expect(JSON.stringify(result.data)).not.toContain("secret-wave");
  });

  test("an open unprocessed jot makes coverage gaps even when triggers are receipt-covered", async () => {
    await appendTelemetryEvents(ambientIo, root, [commandEvent({ invocationId: "trigger-1", commandName: "flow.integrate", at: "2026-12-23T10:00:00.000Z" })]);
    await appendJotJournalLine(root, {
      schema: "forge/jot-journal@1", kind: "triage", at: "2026-12-23T10:05:00.000Z", writer: "direct-main", boundary: "flow.integrate", triggerInvocationId: "trigger-1", jotsProcessed: 0, jotIds: [], outcomes: [],
    }, ambientIo);
    await appendJotJournalLine(root, {
      schema: "forge/jot-journal@1", kind: "jot", jotId: "J-open01", at: "2026-12-23T10:06:00.000Z", writer: "direct-main", pain: "still open",
    }, ambientIo);
    const result = await status();
    expect(result.data?.verdict).toBe("gaps");
    expect(result.data?.openJots).toBe(1);
  });

  test("deterministic fallback matches the earliest same-boundary trigger before receipt time", () => {
    const t = (invocationId: string, ms: number) => ({ invocationId, commandName: "flow.integrate", at: new Date(ms).toISOString(), ms });
    const receipt = { schema: "forge/jot-journal@1" as const, kind: "triage" as const, at: new Date(3000).toISOString(), writer: "direct-main", boundary: "flow.integrate" as const, jotsProcessed: 0, jotIds: [], outcomes: [] };
    const uncovered = uncoverTriggers([t("late", 2500), t("early", 1000), t("after", 3500)], [receipt]);
    expect(uncovered.map((trigger) => trigger.invocationId)).toEqual(["late", "after"]);
  });

  test("deterministic fallback compares RFC-3339 times numerically across fractional representations", () => {
    const trigger = { invocationId: "trigger", commandName: "flow.integrate", at: "2026-12-23T10:00:00.000Z", ms: Date.parse("2026-12-23T10:00:00.000Z") };
    const receipt = { schema: "forge/jot-journal@1" as const, kind: "triage" as const, at: "2026-12-23T10:00:00.001Z", writer: "direct-main", boundary: "flow.integrate" as const, jotsProcessed: 0, jotIds: [], outcomes: [] };
    expect(uncoverTriggers([trigger], [receipt])).toEqual([]);
  });

  test("a wave receipt carrying an exact trigger id still cannot cover a machine command trigger", () => {
    const trigger = { invocationId: "trigger-wave", commandName: "flow.integrate", at: "2026-12-23T10:00:00.000Z", ms: Date.parse("2026-12-23T10:00:00.000Z") };
    const receipt = { schema: "forge/jot-journal@1" as const, kind: "triage" as const, at: "2026-12-23T10:05:00.000Z", writer: "direct-main", boundary: "wave" as const, triggerInvocationId: "trigger-wave", jotsProcessed: 0, jotIds: [], outcomes: [] };
    expect(uncoverTriggers([trigger], [receipt]).map((entry) => entry.invocationId)).toEqual(["trigger-wave"]);
  });
});
