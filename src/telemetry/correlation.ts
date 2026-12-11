/*
<MODULE_CONTRACT>
<purpose>RFC-0050 async-local telemetry correlation and shared capture-overhead accounting for nested command/producer boundaries.</purpose>
<non-goals><item>No event schema, storage, or capture policy decisions.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0050: shared command-scoped telemetry capture budget context</item></CHANGE_SUMMARY>
*/

import { AsyncLocalStorage } from "node:async_hooks";

export interface TelemetryCaptureBudget {
  consumedMs: number;
  budgetMs: number;
  startedAt?: number;
  adaptiveRatio?: number;
  adaptiveFloorMs?: number;
}

export function effectiveTelemetryCaptureBudgetMs(budget: TelemetryCaptureBudget, now = Date.now()): number {
  if (budget.startedAt === undefined || budget.adaptiveRatio === undefined) return budget.budgetMs;
  const floor = budget.adaptiveFloorMs ?? 25;
  const adaptive = Math.max(floor, Math.floor(Math.max(0, now - budget.startedAt) * budget.adaptiveRatio));
  return Math.min(budget.budgetMs, adaptive);
}

export interface TelemetryCorrelationState {
  invocationId: string;
  traceId: string;
  sessionId?: string;
  telemetryCommonGitDir?: string;
  product?: string;
  captureBudget?: TelemetryCaptureBudget;
}

const correlationStorage = new AsyncLocalStorage<TelemetryCorrelationState>();

export function currentTelemetryCorrelationState(): TelemetryCorrelationState | undefined {
  return correlationStorage.getStore();
}

export function runWithTelemetryCorrelation<T>(state: TelemetryCorrelationState, execute: () => Promise<T>): Promise<T> {
  return correlationStorage.run(state, execute);
}

/**
 * Consume the command-scoped capture budget when present. Outside a command
 * boundary the operation receives fallbackBudgetMs and no shared accounting is
 * applied. Time is counted only while telemetry work is awaited, never while the
 * observed command itself runs.
 */
export async function consumeTelemetryCaptureBudget<T>(
  fallbackBudgetMs: number,
  operation: (budgetMs: number) => Promise<T>,
): Promise<T | undefined> {
  const shared = currentTelemetryCorrelationState()?.captureBudget;
  if (shared === undefined) return operation(fallbackBudgetMs);
  const remaining = effectiveTelemetryCaptureBudgetMs(shared) - shared.consumedMs;
  if (remaining <= 0) return undefined;
  // Reserve the maximum budgeted time before starting. Concurrent consumers can
  // therefore divide the remaining budget instead of each observing the same
  // unspent remainder. Completed operations release the unused reservation.
  const reservedMs = Math.min(fallbackBudgetMs, remaining);
  shared.consumedMs += reservedMs;
  const started = Date.now();
  try {
    return await operation(reservedMs);
  } finally {
    const elapsedMs = Date.now() - started;
    shared.consumedMs -= Math.max(0, reservedMs - elapsedMs);
  }
}

export function currentTelemetryCaptureOverheadMs(): number | undefined {
  return currentTelemetryCorrelationState()?.captureBudget?.consumedMs;
}
