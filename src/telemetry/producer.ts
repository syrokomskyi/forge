/*
<MODULE_CONTRACT>
<purpose>RFC-0050 shared fail-open telemetry producer helpers: product resolution, bounded append, and single-owner write-loss accounting.</purpose>
<non-goals><item>No command semantics, capture policy decisions, or raw content.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0050: shared bounded telemetry producer helper</item></CHANGE_SUMMARY>
*/

import { randomUUID } from "node:crypto";
import path from "node:path";
import { parse as parseYaml } from "yaml";

import type { WorkspaceIO } from "../types.ts";
import type { TelemetryEvent } from "./events.ts";
import { consumeTelemetryCaptureBudget, currentTelemetryCorrelationState } from "./correlation.ts";
import { resolveTelemetryGitContextWithinBudget } from "./git-context.ts";
import { appendTelemetryEvents, type TelemetryWriteResult } from "./store.ts";

export const TELEMETRY_WRITE_BUDGET_MS = 100;
export const TELEMETRY_PRODUCT_CONFIG_MAX_BYTES = 64 * 1024;

async function readTelemetryProductNameUncounted(io: WorkspaceIO, cwd: string, budgetMs: number): Promise<string> {
  try {
    if (budgetMs <= 0) return "unknown";
    const startedAt = Date.now();
    const totalBudgetMs = Math.min(100, budgetMs);
    const remainingBudget = () => Math.max(0, totalBudgetMs - (Date.now() - startedAt));
    const withTimeout = async <T>(operation: Promise<T>): Promise<T> => {
      const ms = remainingBudget();
      if (ms <= 0) throw new Error("product name resolution timeout");
      void operation.catch(() => undefined);
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("product name resolution timeout")), ms);
        timer.unref?.();
      });
      try {
        return await Promise.race([operation, timeout]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
    if (typeof io.readFileBytesPrefix !== "function") return "unknown";
    const configPath = path.join(cwd, "forge.yaml");
    const bytes = await withTimeout(io.readFileBytesPrefix(configPath, TELEMETRY_PRODUCT_CONFIG_MAX_BYTES + 1));
    if (bytes.byteLength > TELEMETRY_PRODUCT_CONFIG_MAX_BYTES) return "unknown";
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed = parseYaml(text) as Record<string, unknown>;
    const project = typeof parsed["project"] === "object" && parsed["project"] !== null ? parsed["project"] as Record<string, unknown> : undefined;
    const name = typeof project?.["name"] === "string" ? project["name"] as string : "unknown";
    return /^[a-z0-9][a-z0-9-]{0,80}$/.test(name) ? name : "unknown";
  } catch {
    return "unknown";
  }
}

/** Resolve the telemetry git target once within the shared capture budget. Callers may reuse it after self-teardown removed the workspace. */
export async function resolveTelemetryTargetWithinBudget(io: WorkspaceIO, cwd: string, budgetMs = 100): Promise<string | undefined> {
  return (await resolveTelemetryGitContextWithinBudget(io, cwd, budgetMs))?.commonGitDir;
}

/** Resolve the product identifier fail-open, consuming the shared command capture budget when one exists. */
export async function readTelemetryProductName(io: WorkspaceIO, cwd: string, budgetMs = 100): Promise<string> {
  const inherited = currentTelemetryCorrelationState()?.product;
  if (inherited !== undefined) return inherited;
  return await consumeTelemetryCaptureBudget(budgetMs, (budget) => readTelemetryProductNameUncounted(io, cwd, budget), { exempt: true }) ?? "unknown";
}

function writeHealthEvent(events: readonly TelemetryEvent[], reasonClass: "append-failure" | "write-timeout", outcome: "failure" | "unknown"): TelemetryEvent {
  const healthId = randomUUID();
  return {
    schema: "forge/telemetry-event@1",
    eventId: healthId,
    kind: "telemetry-health",
    phase: "completed",
    at: new Date().toISOString(),
    product: events[0]?.product ?? "unknown",
    traceId: healthId,
    invocationId: healthId,
    actor: { type: "forge", name: "forge-telemetry-producer" },
    outcome,
    usage: [{ name: reasonClass === "write-timeout" ? "uncertainTelemetryEvents" : "droppedTelemetryEvents", value: events.length, semantic: "count", unit: "count", source: "forge-runtime", fidelity: "derived" }],
    artifacts: [],
    redaction: "metadata-only",
    payload: {
      reasonClass,
      ...(reasonClass === "write-timeout" ? { writeOutcome: "timeout-uncertain" } : {}),
      originalInvocationIds: events.map((event) => event.invocationId),
    },
  };
}


async function appendHealthWithinBudget(io: WorkspaceIO, cwd: string, health: TelemetryEvent, budgetMs: number, options: { commonGitDir?: string } = {}): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, budgetMs);
    timer.unref?.();
  });
  await Promise.race([
    appendTelemetryEvents(io, cwd, [health], { selfAccountOnFailure: false, ...(options.commonGitDir === undefined ? {} : { commonGitDir: options.commonGitDir }) }).then(() => undefined).catch(() => undefined),
    timeout,
  ]);
  if (timer !== undefined) clearTimeout(timer);
}

/**
 * Latency-bounded producer append. The budget bounds how long the caller awaits telemetry I/O;
 * already-started filesystem work cannot be force-cancelled and may settle later. The caller owns append-failure/timeout accounting
 * while the store suppresses its own failure self-accounting, preventing duplicate
 * telemetry-health records for one failure. Health accounting shares the same total append budget, is one-shot, and is best-effort.
 */
async function appendTelemetryWithinBudgetUncounted(
  io: WorkspaceIO,
  cwd: string,
  events: readonly TelemetryEvent[],
  budgetMs = TELEMETRY_WRITE_BUDGET_MS,
  options: { commonGitDir?: string } = {},
): Promise<TelemetryWriteResult> {
  if (events.length === 0) return { written: 0 };
  let timer: NodeJS.Timeout | undefined;
  const startedAt = Date.now();
  const writeBudgetMs = Math.max(1, Math.floor(budgetMs * 0.8));
  const remainingBudget = () => Math.max(0, budgetMs - (Date.now() - startedAt));
  const timeout = new Promise<TelemetryWriteResult>((resolve) => {
    timer = setTimeout(() => resolve({ written: 0, warning: `telemetry write exceeded ${writeBudgetMs}ms write budget within ${budgetMs}ms total budget` }), writeBudgetMs);
    timer.unref?.();
  });
  const write = appendTelemetryEvents(io, cwd, events, { selfAccountOnFailure: false, ...(options.commonGitDir === undefined ? {} : { commonGitDir: options.commonGitDir }) }).catch((error: unknown) => ({ written: 0, warning: `telemetry append failed: ${error instanceof Error ? error.message : String(error)}` }));
  const result = await Promise.race([write, timeout]);
  if (timer !== undefined) clearTimeout(timer);
  if (result.warning?.includes("exceeded")) {
    if (remainingBudget() > 0) await appendHealthWithinBudget(io, cwd, writeHealthEvent(events, "write-timeout", "unknown"), remainingBudget(), options);
    return { written: 0, warning: `${result.warning}; outcome uncertain; one-shot telemetry-health accounting attempted` };
  }
  if (result.warning?.startsWith("telemetry append failed:")) {
    if (remainingBudget() > 0) await appendHealthWithinBudget(io, cwd, writeHealthEvent(events, "append-failure", "failure"), remainingBudget(), options);
    return { ...result, warning: `${result.warning}; caller-owned telemetry-health accounting attempted` };
  }
  return result;
}

/** Append telemetry through the shared command capture budget when one exists. Budget exhaustion is fail-open and never throws into the observed operation. */
export async function appendTelemetryWithinBudget(
  io: WorkspaceIO,
  cwd: string,
  events: readonly TelemetryEvent[],
  budgetMs = TELEMETRY_WRITE_BUDGET_MS,
  options: { commonGitDir?: string } = {},
): Promise<TelemetryWriteResult> {
  const inheritedTarget = currentTelemetryCorrelationState()?.telemetryCommonGitDir;
  const effectiveOptions = inheritedTarget === undefined || options.commonGitDir !== undefined ? options : { ...options, commonGitDir: inheritedTarget };
  // Lifecycle and self-accounting events are always captured (RFC-0050): the
  // adaptive budget shapes only high-frequency tool/file/network/browser/model
  // capture. Exempt writes are still measured into the shared overhead total.
  const highFrequencyKinds = new Set(["model-request", "tool", "file", "network", "browser"]);
  const exempt = events.every((event) => !highFrequencyKinds.has(event.kind));
  const result = await consumeTelemetryCaptureBudget(budgetMs, (budget) => appendTelemetryWithinBudgetUncounted(io, cwd, events, budget, effectiveOptions), { exempt });
  if (result === undefined) {
    // The skip moment cannot afford its own health write — that is exactly why
    // the budget is exhausted — so the dropped events are counted into the
    // shared budget state and flushed as durable telemetry-health metadata at
    // the command terminal boundary, where a write happens anyway (RFC-0050 AC-5).
    const shared = currentTelemetryCorrelationState()?.captureBudget;
    if (shared !== undefined) shared.skippedCaptureEvents = (shared.skippedCaptureEvents ?? 0) + events.length;
    return { written: 0, warning: "telemetry capture overhead budget exhausted; event write skipped" };
  }
  return result;
}
