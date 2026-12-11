/*
<MODULE_CONTRACT>
<purpose>RFC-0050 automatic command lifecycle telemetry capture for CLI and in-process invocation boundaries.</purpose>
<non-goals><item>No raw argv, prompts, secrets, network data, or high-frequency tool/file capture.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0050: automatic command lifecycle capture helper</item></CHANGE_SUMMARY>
*/

import { randomUUID } from "node:crypto";

import type { WorkspaceIO } from "../types.ts";
import type { TelemetryEvent } from "./events.ts";
import { appendTelemetryWithinBudget, readTelemetryProductName, resolveTelemetryTargetWithinBudget } from "./producer.ts";
import { currentTelemetryCaptureOverheadMs, currentTelemetryCorrelationState, runWithTelemetryCorrelation } from "./correlation.ts";

export const FORGE_TELEMETRY_INVOCATION_ID_ENV = "FORGE_TELEMETRY_INVOCATION_ID";
export const FORGE_TELEMETRY_TRACE_ID_ENV = "FORGE_TELEMETRY_TRACE_ID";
export const TELEMETRY_COMMAND_CAPTURE_BUDGET_MS = 250;

/** Current in-process command correlation, safe for concurrent nested invocations. */
export function currentTelemetryCorrelation(): { invocationId: string; traceId: string } | undefined {
  const state = currentTelemetryCorrelationState();
  return state === undefined ? undefined : { invocationId: state.invocationId, traceId: state.traceId };
}

function commandEvent(input: {
  invocationId: string;
  traceId: string;
  parentInvocationId?: string;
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
  const parentInvocationId = parentCorrelation?.invocationId ?? process.env[FORGE_TELEMETRY_INVOCATION_ID_ENV];
  const traceId = parentCorrelation?.traceId ?? process.env[FORGE_TELEMETRY_TRACE_ID_ENV] ?? invocationId;
  const captureBudget = parentCorrelation?.captureBudget ?? { consumedMs: 0, budgetMs: TELEMETRY_COMMAND_CAPTURE_BUDGET_MS };
  return runWithTelemetryCorrelation({ invocationId, traceId, captureBudget }, async () => {
    const telemetryTarget = await resolveTelemetryTargetWithinBudget(input.io, input.cwd);
    const telemetryOptions = telemetryTarget === undefined ? {} : { commonGitDir: telemetryTarget };
    const product = await readTelemetryProductName(input.io, input.cwd);
    const startedAt = new Date();
    const base = {
      invocationId,
      traceId,
      ...(parentInvocationId === undefined ? {} : { parentInvocationId }),
      product,
      commandName: input.commandName,
      argvCount: input.argvCount,
      ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
      ...(input.outputFormat === undefined ? {} : { outputFormat: input.outputFormat }),
    };
    const writeLifecycle = async (event: TelemetryEvent): Promise<void> => {
      const result = await appendTelemetryWithinBudget(input.io, input.cwd, [event], undefined, telemetryOptions);
      if (result.warning !== undefined) input.warn?.(`[telemetry] ${result.warning}`);
    };
    await writeLifecycle(commandEvent({ ...base, phase: "started", at: startedAt }));
    const executionStartedAt = Date.now();
    try {
      const result = await input.execute();
      const exitCode = typeof result === "object" && result !== null && "exitCode" in result && typeof (result as { exitCode?: unknown }).exitCode === "number"
        ? (result as { exitCode: number }).exitCode
        : 0;
      const timedOut = typeof result === "object" && result !== null && (result as { timedOut?: unknown }).timedOut === true;
      await writeLifecycle(commandEvent({ ...base, phase: exitCode === 0 ? "finished" : "failed", at: new Date(), exitCode, durationMs: Date.now() - executionStartedAt, telemetryPreTerminalOverheadMs: currentTelemetryCaptureOverheadMs() ?? 0, timedOut }));
      return result;
    } catch (error) {
      await writeLifecycle(commandEvent({ ...base, phase: "failed", at: new Date(), exitCode: 1, durationMs: Date.now() - executionStartedAt, telemetryPreTerminalOverheadMs: currentTelemetryCaptureOverheadMs() ?? 0 }));
      throw error;
    }
  });
}
