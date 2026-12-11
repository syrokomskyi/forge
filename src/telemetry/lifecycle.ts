/*
<MODULE_CONTRACT>
<purpose>RFC-0050 session lifecycle telemetry emission for Forge flow-session boundaries.</purpose>
<non-goals><item>No retention, analytics, command capture, or raw content.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0050: deterministic flow-session lifecycle telemetry events</item></CHANGE_SUMMARY>
*/

import { randomUUID } from "node:crypto";

import type { WorkspaceIO } from "../types.ts";
import { currentTelemetryCorrelation, FORGE_TELEMETRY_INVOCATION_ID_ENV } from "./capture.ts";
import type { TelemetryEvent } from "./events.ts";
import { telemetrySessionIdForBranch } from "./git-context.ts";
import { appendTelemetryWithinBudget, readTelemetryProductName } from "./producer.ts";
import { readTelemetryEvents } from "./store.ts";
import type { TelemetryWriteResult } from "./store.ts";

function durationMeasurement(value: number): TelemetryEvent["usage"][number] {
  return { name: "durationMs", value, semantic: "duration", unit: "ms", source: "forge-runtime", fidelity: "derived" };
}

/** Emit one fail-open session lifecycle event. The stable invocation/trace identity is derived from the branch so open and close processes correlate. */
export async function emitFlowSessionLifecycle(input: {
  io: WorkspaceIO;
  cwd: string;
  commonGitDir: string;
  branch: string;
  branchKind: "session" | "task" | "fix";
  phase: "started" | "finished" | "cancelled";
  outcome?: "success" | "failure" | "cancelled";
  commandName: "flow.open" | "flow.integrate" | "flow.backmerge" | "flow.discard";
  at?: Date;
  openedAt?: string;
  backfillSource?: "flow-registry";
}): Promise<TelemetryWriteResult> {
  if (input.branchKind !== "session") return { written: 0 };
  const sessionId = telemetrySessionIdForBranch(input.branch);
  if (sessionId === undefined) return { written: 0, warning: `telemetry session id unavailable for branch ${input.branch}` };
  const at = input.at ?? new Date();
  const openedMs = input.openedAt === undefined ? undefined : Date.parse(input.openedAt);
  const durationMs = openedMs !== undefined && Number.isFinite(openedMs) ? Math.max(0, at.getTime() - openedMs) : undefined;
  const parentInvocationId = currentTelemetryCorrelation()?.invocationId ?? process.env[FORGE_TELEMETRY_INVOCATION_ID_ENV];
  const product = await readTelemetryProductName(input.io, input.cwd);
  const event: TelemetryEvent = {
    schema: "forge/telemetry-event@1",
    eventId: randomUUID(),
    kind: "session",
    phase: input.phase,
    at: at.toISOString(),
    product,
    traceId: sessionId,
    invocationId: sessionId,
    ...(input.backfillSource !== undefined || parentInvocationId === undefined ? {} : { parentInvocationId }),
    sessionId,
    actor: { type: "forge", name: "forge-flow" },
    ...(input.outcome === undefined ? {} : { outcome: input.outcome }),
    usage: durationMs === undefined || input.phase === "started" ? [] : [durationMeasurement(durationMs)],
    artifacts: [],
    redaction: "metadata-only",
    payload: { commandName: input.commandName, ...(input.backfillSource === undefined ? {} : { backfillSource: input.backfillSource }) },
  };
  return await appendTelemetryWithinBudget(input.io, input.cwd, [event], undefined, { commonGitDir: input.commonGitDir });
}

/** Emit the terminal boundary (finished/cancelled) at most once per session — cleanup retries after mid-cleanup failures must converge to exactly-once lifecycle evidence. */
export async function emitFlowSessionTerminalOnce(input: {
  io: WorkspaceIO;
  cwd: string;
  commonGitDir: string;
  branch: string;
  branchKind: "session" | "task" | "fix";
  phase: "finished" | "cancelled";
  outcome?: "success" | "failure" | "cancelled";
  commandName: "flow.open" | "flow.integrate" | "flow.backmerge" | "flow.discard";
  at?: Date;
  openedAt?: string;
}): Promise<TelemetryWriteResult> {
  if (input.branchKind !== "session") return { written: 0 };
  const sessionId = telemetrySessionIdForBranch(input.branch);
  if (sessionId === undefined) return { written: 0 };
  const existing = await readTelemetryEvents(input.io, input.commonGitDir);
  if (existing.events.some((event) => event.kind === "session" && event.invocationId === sessionId && (event.phase === "finished" || event.phase === "cancelled"))) return { written: 0 };
  return await emitFlowSessionLifecycle({
    io: input.io,
    cwd: input.cwd,
    commonGitDir: input.commonGitDir,
    branch: input.branch,
    branchKind: input.branchKind,
    phase: input.phase,
    ...(input.outcome === undefined ? {} : { outcome: input.outcome }),
    commandName: input.commandName,
    ...(input.at === undefined ? {} : { at: input.at }),
    ...(input.openedAt === undefined ? {} : { openedAt: input.openedAt }),
  });
}

/** Emit the missing started boundary for a session opened before lifecycle capture existed, using the flow registry as explicit backfill evidence. */
export async function backfillFlowSessionStart(input: {
  io: WorkspaceIO;
  cwd: string;
  commonGitDir: string;
  branch: string;
  branchKind: "session" | "task" | "fix";
  openedAt: string;
}): Promise<TelemetryWriteResult> {
  if (input.branchKind !== "session") return { written: 0 };
  const sessionId = telemetrySessionIdForBranch(input.branch);
  if (sessionId === undefined) return { written: 0 };
  const existing = await readTelemetryEvents(input.io, input.commonGitDir);
  if (existing.events.some((event) => event.kind === "session" && event.invocationId === sessionId && event.phase === "started")) return { written: 0 };
  return await emitFlowSessionLifecycle({
    io: input.io,
    cwd: input.cwd,
    commonGitDir: input.commonGitDir,
    branch: input.branch,
    branchKind: input.branchKind,
    phase: "started",
    commandName: "flow.open",
    at: new Date(input.openedAt),
    backfillSource: "flow-registry",
  });
}
