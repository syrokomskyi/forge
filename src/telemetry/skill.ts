/*
<MODULE_CONTRACT>
<purpose>RFC-0050 shared skill lifecycle telemetry helper: correlated start/terminal events for Forge-owned skill invocation boundaries.</purpose>
<non-goals><item>No transcript mining, raw prompt/response capture, or per-skill bespoke telemetry logic.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0050: shared skill lifecycle capture helper</item></CHANGE_SUMMARY>
*/

import { randomUUID } from "node:crypto";

import type { WorkspaceIO } from "../types.ts";
import {
  FORGE_TELEMETRY_INVOCATION_ID_ENV,
  FORGE_TELEMETRY_TRACE_ID_ENV,
  TELEMETRY_COMMAND_CAPTURE_BUDGET_MS,
} from "./capture.ts";
import { currentTelemetryCaptureOverheadMs, currentTelemetryCorrelationState, runWithTelemetryCorrelation } from "./correlation.ts";
import type { TelemetryEvent } from "./events.ts";
import { resolveTelemetryGitContextWithinBudget } from "./git-context.ts";
import { appendTelemetryWithinBudget, readTelemetryProductName } from "./producer.ts";

function durationMeasurement(name: string, value: number): TelemetryEvent["usage"][number] {
  return { name, value, semantic: "duration", unit: "ms", source: "forge-runtime", fidelity: "derived" };
}

function skillEvent(input: {
  invocationId: string;
  traceId: string;
  parentInvocationId?: string;
  sessionId?: string;
  product: string;
  skillName: string;
  phase: "started" | "finished" | "failed";
  at: Date;
  outcome?: TelemetryEvent["outcome"];
  durationMs?: number;
  telemetryPreTerminalOverheadMs?: number;
}): TelemetryEvent {
  const usage: TelemetryEvent["usage"] = input.durationMs === undefined ? [] : [
    durationMeasurement("durationMs", input.durationMs),
    ...(input.telemetryPreTerminalOverheadMs === undefined ? [] : [durationMeasurement("telemetryPreTerminalOverheadMs", input.telemetryPreTerminalOverheadMs)]),
  ];
  return {
    schema: "forge/telemetry-event@1",
    eventId: randomUUID(),
    kind: "skill",
    phase: input.phase,
    at: input.at.toISOString(),
    product: input.product,
    traceId: input.traceId,
    invocationId: input.invocationId,
    ...(input.parentInvocationId === undefined ? {} : { parentInvocationId: input.parentInvocationId }),
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    actor: { type: "skill", name: input.skillName },
    ...(input.outcome === undefined ? {} : { outcome: input.outcome }),
    usage,
    artifacts: [],
    redaction: "metadata-only",
  };
}

/**
 * Run a Forge-owned skill invocation with correlated start/terminal telemetry. This is the shared protocol:
 * skill identity is metadata, correlation comes from the active command/session context, and implementations pass only execute().
 */
export async function captureSkillLifecycle<T>(input: {
  io: WorkspaceIO;
  cwd: string;
  skillName: string;
  execute: () => Promise<T>;
  warn?: (message: string) => void;
}): Promise<T> {
  const parent = currentTelemetryCorrelationState();
  const invocationId = randomUUID();
  const captureBudget = parent?.captureBudget ?? { consumedMs: 0, budgetMs: TELEMETRY_COMMAND_CAPTURE_BUDGET_MS };
  const state = {
    invocationId,
    traceId: parent?.traceId ?? process.env[FORGE_TELEMETRY_TRACE_ID_ENV] ?? parent?.sessionId ?? invocationId,
    ...(parent?.sessionId === undefined ? {} : { sessionId: parent.sessionId }),
    ...(parent?.telemetryCommonGitDir === undefined ? {} : { telemetryCommonGitDir: parent.telemetryCommonGitDir }),
    ...(parent?.product === undefined ? {} : { product: parent.product }),
    captureBudget,
  };
  return await runWithTelemetryCorrelation(state, async () => {
    const gitContext = state.telemetryCommonGitDir === undefined ? await resolveTelemetryGitContextWithinBudget(input.io, input.cwd) : undefined;
    if (gitContext?.commonGitDir !== undefined) state.telemetryCommonGitDir = gitContext.commonGitDir;
    if (state.sessionId === undefined && gitContext?.sessionId !== undefined) state.sessionId = gitContext.sessionId;
    if (parent === undefined && process.env[FORGE_TELEMETRY_TRACE_ID_ENV] === undefined && state.traceId === invocationId && state.sessionId !== undefined) state.traceId = state.sessionId;
    const commonGitDir = state.telemetryCommonGitDir;
    if (commonGitDir === undefined) return await input.execute();
    const product = state.product ?? await readTelemetryProductName(input.io, input.cwd);
    state.product = product;
    const parentInvocationId = parent?.invocationId ?? process.env[FORGE_TELEMETRY_INVOCATION_ID_ENV] ?? state.sessionId;
    const base = {
      invocationId,
      traceId: state.traceId,
      ...(parentInvocationId === undefined ? {} : { parentInvocationId }),
      ...(state.sessionId === undefined ? {} : { sessionId: state.sessionId }),
      product,
      skillName: input.skillName,
    };
    const writeLifecycle = async (event: TelemetryEvent): Promise<void> => {
      const result = await appendTelemetryWithinBudget(input.io, input.cwd, [event], undefined, { commonGitDir });
      if (result.warning !== undefined) input.warn?.(`[telemetry] ${result.warning}`);
    };
    await writeLifecycle(skillEvent({ ...base, phase: "started", at: new Date() }));
    const started = Date.now();
    try {
      const result = await input.execute();
      const exitCode = typeof result === "object" && result !== null && "exitCode" in result && typeof (result as { exitCode?: unknown }).exitCode === "number"
        ? (result as { exitCode: number }).exitCode
        : 0;
      await writeLifecycle(skillEvent({
        ...base,
        phase: exitCode === 0 ? "finished" : "failed",
        at: new Date(),
        outcome: exitCode === 0 ? "success" : "failure",
        durationMs: Date.now() - started,
        telemetryPreTerminalOverheadMs: currentTelemetryCaptureOverheadMs() ?? 0,
      }));
      return result;
    } catch (error) {
      await writeLifecycle(skillEvent({
        ...base,
        phase: "failed",
        at: new Date(),
        outcome: "failure",
        durationMs: Date.now() - started,
        telemetryPreTerminalOverheadMs: currentTelemetryCaptureOverheadMs() ?? 0,
      }));
      throw error;
    }
  });
}
