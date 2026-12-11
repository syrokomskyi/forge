/*
<MODULE_CONTRACT>
<purpose>RFC-0050 automatic command lifecycle telemetry capture for CLI and in-process invocation boundaries.</purpose>
<non-goals><item>No raw argv, prompts, secrets, network data, or high-frequency tool/file capture.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0050: session-correlated command lifecycle capture</item><item>RFC-0050: automatic command lifecycle capture helper</item></CHANGE_SUMMARY>
*/

import { randomUUID } from "node:crypto";

import type { WorkspaceIO } from "../types.ts";
import type { TelemetryEvent } from "./events.ts";
import { resolveTelemetryGitContextWithinBudget } from "./git-context.ts";
import { appendTelemetryWithinBudget, readTelemetryProductName } from "./producer.ts";
import {
  currentTelemetryCaptureOverheadMs,
  currentTelemetryCorrelationState,
  effectiveTelemetryCaptureBudgetMs,
  runWithTelemetryCorrelation,
  type TelemetryCorrelationState,
} from "./correlation.ts";

export const FORGE_TELEMETRY_INVOCATION_ID_ENV = "FORGE_TELEMETRY_INVOCATION_ID";
export const FORGE_TELEMETRY_TRACE_ID_ENV = "FORGE_TELEMETRY_TRACE_ID";
export const FORGE_TELEMETRY_SESSION_ID_ENV = "FORGE_TELEMETRY_SESSION_ID";
export const TELEMETRY_COMMAND_CAPTURE_BUDGET_MS = 250;

/** Current in-process command correlation, safe for concurrent nested invocations. */
export function currentTelemetryCorrelation(): { invocationId: string; traceId: string; sessionId?: string } | undefined {
  const state = currentTelemetryCorrelationState();
  return state === undefined ? undefined : { invocationId: state.invocationId, traceId: state.traceId, ...(state.sessionId === undefined ? {} : { sessionId: state.sessionId }) };
}

function commandEvent(input: {
  invocationId: string;
  traceId: string;
  parentInvocationId?: string;
  sessionId?: string;
  product: string;
  phase: "started" | "finished" | "failed";
  at: Date;
  commandName: string;
  argvCount: number;
  dryRun?: boolean;
  outputFormat?: string;
  exitCode?: number;
  durationMs?: number;
  telemetryPreTerminalOverheadMs?: number;
  telemetryCaptureBudgetMs?: number;
  timedOut?: boolean;
}): TelemetryEvent {
  const durationMeasurement = (name: string, value: number): TelemetryEvent["usage"][number] => ({
    name,
    value,
    semantic: "duration",
    unit: "ms",
    source: "forge-runtime",
    fidelity: "derived",
  });
  const usage: TelemetryEvent["usage"] = input.durationMs === undefined ? [] : [
    durationMeasurement("durationMs", input.durationMs),
    ...(input.telemetryPreTerminalOverheadMs === undefined ? [] : [durationMeasurement("telemetryPreTerminalOverheadMs", input.telemetryPreTerminalOverheadMs)]),
    ...(input.telemetryCaptureBudgetMs === undefined ? [] : [durationMeasurement("telemetryCaptureBudgetMs", input.telemetryCaptureBudgetMs)]),
  ];
  return {
    schema: "forge/telemetry-event@1",
    eventId: randomUUID(),
    kind: "command",
    phase: input.phase,
    at: input.at.toISOString(),
    product: input.product,
    traceId: input.traceId,
    invocationId: input.invocationId,
    ...(input.parentInvocationId === undefined ? {} : { parentInvocationId: input.parentInvocationId }),
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    actor: { type: "forge", name: "forge-cli" },
    ...(input.phase === "started" ? {} : { outcome: input.timedOut === true ? "timeout" : input.exitCode === 0 ? "success" : "failure" }),
    usage,
    artifacts: [],
    redaction: "metadata-only",
    payload: {
      commandName: input.commandName,
      argvCount: input.argvCount,
      ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
      ...(input.outputFormat === undefined ? {} : { outputFormat: input.outputFormat }),
      ...(input.exitCode === undefined ? {} : { exitCode: input.exitCode }),
    },
  };
}

/** Run a command boundary with correlated start/terminal telemetry. Raw argv and command output are never captured. */
export async function captureCommandLifecycle<T>(input: {
  io: WorkspaceIO;
  cwd: string;
  commandName: string;
  argvCount: number;
  dryRun?: boolean;
  outputFormat?: string;
  execute: () => Promise<T>;
  warn?: (message: string) => void;
}): Promise<T> {
  const invocationId = randomUUID();
  const parentCorrelation = currentTelemetryCorrelationState();
  const envSessionId = process.env[FORGE_TELEMETRY_SESSION_ID_ENV];
  const inheritedSessionId = parentCorrelation?.sessionId ?? envSessionId;
  const parentInvocationId = parentCorrelation?.invocationId ?? process.env[FORGE_TELEMETRY_INVOCATION_ID_ENV];
  const captureBudget = parentCorrelation?.captureBudget ?? { consumedMs: 0, budgetMs: TELEMETRY_COMMAND_CAPTURE_BUDGET_MS, startedAt: Date.now(), adaptiveRatio: 0.01, adaptiveFloorMs: 50 };
  const state: TelemetryCorrelationState = {
    invocationId,
    traceId: parentCorrelation?.traceId ?? process.env[FORGE_TELEMETRY_TRACE_ID_ENV] ?? inheritedSessionId ?? invocationId,
    ...(inheritedSessionId === undefined ? {} : { sessionId: inheritedSessionId }),
    ...(parentCorrelation?.telemetryCommonGitDir === undefined ? {} : { telemetryCommonGitDir: parentCorrelation.telemetryCommonGitDir }),
    ...(parentCorrelation?.product === undefined ? {} : { product: parentCorrelation.product }),
    captureBudget,
  };
  return runWithTelemetryCorrelation(state, async () => {
    if (state.telemetryCommonGitDir === undefined) {
      const gitContext = await resolveTelemetryGitContextWithinBudget(input.io, input.cwd);
      if (gitContext?.commonGitDir !== undefined) state.telemetryCommonGitDir = gitContext.commonGitDir;
      if (state.sessionId === undefined && gitContext?.sessionId !== undefined) state.sessionId = gitContext.sessionId;
      if (parentCorrelation === undefined && process.env[FORGE_TELEMETRY_TRACE_ID_ENV] === undefined && state.traceId === invocationId && state.sessionId !== undefined) {
        state.traceId = state.sessionId;
      }
    }
    const telemetryTarget = state.telemetryCommonGitDir;
    const captureBudgetExhausted = captureBudget.consumedMs >= captureBudget.budgetMs;
    if (telemetryTarget === undefined && !captureBudgetExhausted) return await input.execute();
    const product = state.product ?? await readTelemetryProductName(input.io, input.cwd);
    state.product = product;
    const base = {
      invocationId,
      traceId: state.traceId,
      ...(parentInvocationId === undefined ? (state.sessionId === undefined ? {} : { parentInvocationId: state.sessionId }) : { parentInvocationId }),
      ...(state.sessionId === undefined ? {} : { sessionId: state.sessionId }),
      product,
      commandName: input.commandName,
      argvCount: input.argvCount,
      ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
      ...(input.outputFormat === undefined ? {} : { outputFormat: input.outputFormat }),
    };
    const writeLifecycle = async (event: TelemetryEvent): Promise<void> => {
      const result = await appendTelemetryWithinBudget(input.io, input.cwd, [event], undefined, { commonGitDir: telemetryTarget });
      if (result.warning !== undefined) input.warn?.(`[telemetry] ${result.warning}`);
    };
    // Terminal writes flush the budget-skip accounting accumulated during the
    // command: the skip moment itself cannot afford a health write, so the
    // count is carried in the shared budget state and emitted here as durable
    // telemetry-health metadata in the same append batch — flush-and-reset, so
    // nested boundaries each report the skips observed since the last flush
    // exactly once (RFC-0050 AC-5).
    const writeTerminalLifecycle = async (event: TelemetryEvent): Promise<void> => {
      const skipped = captureBudget.skippedCaptureEvents ?? 0;
      captureBudget.skippedCaptureEvents = 0;
      if (skipped === 0) return await writeLifecycle(event);
      const healthId = randomUUID();
      const health: TelemetryEvent = {
        schema: "forge/telemetry-event@1",
        eventId: healthId,
        kind: "telemetry-health",
        phase: "completed",
        at: new Date().toISOString(),
        product: event.product,
        traceId: event.traceId,
        invocationId: event.invocationId,
        ...(event.sessionId === undefined ? {} : { sessionId: event.sessionId }),
        actor: { type: "forge", name: "forge-telemetry-producer" },
        outcome: "success",
        usage: [{ name: "skippedTelemetryEvents", value: skipped, semantic: "count", unit: "count", source: "forge-runtime", fidelity: "derived" }],
        artifacts: [],
        redaction: "metadata-only",
        payload: { reasonClass: "capture-dropped" },
      };
      const result = await appendTelemetryWithinBudget(input.io, input.cwd, [event, health], undefined, { commonGitDir: telemetryTarget });
      if (result.warning !== undefined) input.warn?.(`[telemetry] ${result.warning}`);
    };
    await writeLifecycle(commandEvent({ ...base, phase: "started", at: new Date() }));
    const executionStartedAt = Date.now();
    // Attribute the shared capture overhead once, at the root command boundary;
    // nested invocations share the same consumedMs counter and must not
    // double-count it in exported measurements.
    const rootOverheadMs = (): number | undefined => parentCorrelation === undefined ? currentTelemetryCaptureOverheadMs() ?? 0 : undefined;
    try {
      const result = await input.execute();
      const exitCode = typeof result === "object" && result !== null && "exitCode" in result && typeof (result as { exitCode?: unknown }).exitCode === "number"
        ? (result as { exitCode: number }).exitCode
        : 0;
      const timedOut = typeof result === "object" && result !== null && (result as { timedOut?: unknown }).timedOut === true;
      await writeTerminalLifecycle(commandEvent({ ...base, phase: exitCode === 0 ? "finished" : "failed", at: new Date(), exitCode, durationMs: Date.now() - executionStartedAt, telemetryPreTerminalOverheadMs: rootOverheadMs(), telemetryCaptureBudgetMs: effectiveTelemetryCaptureBudgetMs(captureBudget), timedOut }));
      return result;
    } catch (error) {
      await writeTerminalLifecycle(commandEvent({ ...base, phase: "failed", at: new Date(), exitCode: 1, durationMs: Date.now() - executionStartedAt, telemetryPreTerminalOverheadMs: rootOverheadMs(), telemetryCaptureBudgetMs: effectiveTelemetryCaptureBudgetMs(captureBudget) }));
      throw error;
    }
  });
}
