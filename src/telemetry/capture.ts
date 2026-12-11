/*
<MODULE_CONTRACT>
<purpose>RFC-0050 automatic command lifecycle telemetry capture for CLI and in-process invocation boundaries.</purpose>
<non-goals><item>No raw argv, prompts, secrets, network data, or high-frequency tool/file capture.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0050: automatic command lifecycle capture helper</item></CHANGE_SUMMARY>
*/

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

import type { WorkspaceIO } from "../types.ts";
import type { TelemetryEvent } from "./events.ts";
import { appendTelemetryWithinBudget, readTelemetryProductName } from "./producer.ts";

export const FORGE_TELEMETRY_INVOCATION_ID_ENV = "FORGE_TELEMETRY_INVOCATION_ID";
export const FORGE_TELEMETRY_TRACE_ID_ENV = "FORGE_TELEMETRY_TRACE_ID";
export const TELEMETRY_COMMAND_CAPTURE_BUDGET_MS = 250;

const correlationStorage = new AsyncLocalStorage<{ invocationId: string; traceId: string }>();

/** Current in-process command correlation, safe for concurrent nested invocations. */
export function currentTelemetryCorrelation(): { invocationId: string; traceId: string } | undefined {
  return correlationStorage.getStore();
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
}): Promise<T> {
  const invocationId = randomUUID();
  const parentCorrelation = correlationStorage.getStore();
  const parentInvocationId = parentCorrelation?.invocationId ?? process.env[FORGE_TELEMETRY_INVOCATION_ID_ENV];
  const traceId = parentCorrelation?.traceId ?? process.env[FORGE_TELEMETRY_TRACE_ID_ENV] ?? invocationId;
  return correlationStorage.run({ invocationId, traceId }, async () => {
    let telemetryOverheadMs = 0;
    const captureBudgeted = async <T>(operation: (budgetMs: number) => Promise<T>): Promise<T | undefined> => {
      const remaining = TELEMETRY_COMMAND_CAPTURE_BUDGET_MS - telemetryOverheadMs;
      if (remaining <= 0) return undefined;
      const started = Date.now();
      try {
        return await operation(remaining);
      } finally {
        telemetryOverheadMs += Date.now() - started;
      }
    };
    const product = await captureBudgeted((budgetMs) => readTelemetryProductName(input.io, input.cwd, budgetMs)) ?? "unknown";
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
    await captureBudgeted((budgetMs) => appendTelemetryWithinBudget(input.io, input.cwd, [commandEvent({ ...base, phase: "started", at: startedAt })], budgetMs));
    try {
      const result = await input.execute();
      const exitCode = typeof result === "object" && result !== null && "exitCode" in result && typeof (result as { exitCode?: unknown }).exitCode === "number"
        ? (result as { exitCode: number }).exitCode
        : 0;
      const timedOut = typeof result === "object" && result !== null && (result as { timedOut?: unknown }).timedOut === true;
      await captureBudgeted((budgetMs) => appendTelemetryWithinBudget(input.io, input.cwd, [commandEvent({ ...base, phase: exitCode === 0 ? "finished" : "failed", at: new Date(), exitCode, durationMs: Date.now() - startedAt.getTime(), telemetryPreTerminalOverheadMs: telemetryOverheadMs, timedOut })], budgetMs));
      return result;
    } catch (error) {
      await captureBudgeted((budgetMs) => appendTelemetryWithinBudget(input.io, input.cwd, [commandEvent({ ...base, phase: "failed", at: new Date(), exitCode: 1, durationMs: Date.now() - startedAt.getTime(), telemetryPreTerminalOverheadMs: telemetryOverheadMs })], budgetMs));
      throw error;
    }
  });
}
