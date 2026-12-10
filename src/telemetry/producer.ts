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
import { appendTelemetryEvents, type TelemetryWriteResult } from "./store.ts";

export const TELEMETRY_WRITE_BUDGET_MS = 1_000;

export async function readTelemetryProductName(io: WorkspaceIO, cwd: string): Promise<string> {
  try {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("product name resolution timeout")), 200);
      timer.unref?.();
    });
    const text = await Promise.race([io.readFile(path.join(cwd, "forge.yaml")), timeout]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
    const parsed = parseYaml(text) as Record<string, unknown>;
    const project = typeof parsed["project"] === "object" && parsed["project"] !== null ? parsed["project"] as Record<string, unknown> : undefined;
    const name = typeof project?.["name"] === "string" ? project["name"] as string : "unknown";
    return /^[a-z0-9][a-z0-9-]{0,80}$/.test(name) ? name : "unknown";
  } catch {
    return "unknown";
  }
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


async function appendHealthWithinBudget(io: WorkspaceIO, cwd: string, health: TelemetryEvent, budgetMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, budgetMs);
    timer.unref?.();
  });
  await Promise.race([
    appendTelemetryEvents(io, cwd, [health], { selfAccountOnFailure: false }).then(() => undefined).catch(() => undefined),
    timeout,
  ]);
  if (timer !== undefined) clearTimeout(timer);
}

/**
 * Bounded producer append. The caller owns append-failure/timeout accounting
 * while the store suppresses its own failure self-accounting, preventing duplicate
 * telemetry-health records for one failure. Health accounting is bounded, one-shot, and best-effort.
 */
export async function appendTelemetryWithinBudget(
  io: WorkspaceIO,
  cwd: string,
  events: readonly TelemetryEvent[],
  budgetMs = TELEMETRY_WRITE_BUDGET_MS,
): Promise<TelemetryWriteResult> {
  if (events.length === 0) return { written: 0 };
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<TelemetryWriteResult>((resolve) => {
    timer = setTimeout(() => resolve({ written: 0, warning: `telemetry write exceeded ${budgetMs}ms budget` }), budgetMs);
    timer.unref?.();
  });
  const write = appendTelemetryEvents(io, cwd, events, { selfAccountOnFailure: false });
  const result = await Promise.race([write, timeout]);
  if (timer !== undefined) clearTimeout(timer);
  if (result.warning?.includes("exceeded")) {
    await appendHealthWithinBudget(io, cwd, writeHealthEvent(events, "write-timeout", "unknown"), budgetMs);
    return { written: 0, warning: `${result.warning}; outcome uncertain; one-shot telemetry-health accounting attempted` };
  }
  if (result.warning?.startsWith("telemetry append failed:")) {
    await appendHealthWithinBudget(io, cwd, writeHealthEvent(events, "append-failure", "failure"), budgetMs);
    return { ...result, warning: `${result.warning}; caller-owned telemetry-health accounting attempted` };
  }
  return result;
}
