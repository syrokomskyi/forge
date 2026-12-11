/*
<MODULE_CONTRACT>
<purpose>RFC-0050 class-specific controls and health accounting for high-frequency telemetry.</purpose>
<non-goals><item>No raw tool/file/network/browser/model content and no automatic enablement of unowned producers.</item></non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS><item>Sampling is deterministic by trace/class/invocation digest so distributed capture decisions are replayable without raw content.</item></KEY_DECISIONS>
<CHANGE_SUMMARY><item>RFC-0050: class-specific high-frequency telemetry controls</item></CHANGE_SUMMARY>
*/

import { createHash, randomUUID } from "node:crypto";

import type { WorkspaceIO } from "../types.ts";
import type { TelemetryEvent } from "./events.ts";
import { appendTelemetryWithinBudget, readTelemetryProductName } from "./producer.ts";

export type TelemetryHighFrequencyKind = "tool" | "file" | "network" | "browser" | "model";
export type TelemetryHighFrequencyMode = "off" | "sample" | "aggregate" | "individual";

export interface TelemetryHighFrequencyControl {
  mode: TelemetryHighFrequencyMode;
  sampleRatio?: number;
  maxEventsPerTrace: number;
}

export const DEFAULT_HIGH_FREQUENCY_CONTROLS: Readonly<Record<TelemetryHighFrequencyKind, TelemetryHighFrequencyControl>> = Object.freeze({
  tool: { mode: "aggregate", maxEventsPerTrace: 100 },
  file: { mode: "aggregate", maxEventsPerTrace: 100 },
  network: { mode: "sample", sampleRatio: 0.1, maxEventsPerTrace: 50 },
  browser: { mode: "sample", sampleRatio: 0.05, maxEventsPerTrace: 20 },
  model: { mode: "individual", maxEventsPerTrace: 20 },
});

export type HighFrequencyDecision = "individual" | "aggregate" | "drop";

interface ClassState {
  individual: number;
  aggregated: number;
  sampledOut: number;
  dropped: number;
}

function shaRatio(text: string): number {
  const digest = createHash("sha256").update(text).digest();
  return digest.readUInt32BE(0) / 0xffffffff;
}

/** Stateful deterministic admission controller scoped to one trace; safe for concurrent use because mutation is synchronous. */
export class TelemetryHighFrequencyController {
  private readonly states = new Map<TelemetryHighFrequencyKind, ClassState>();

  constructor(
    private readonly traceId: string,
    private readonly controls: Readonly<Record<TelemetryHighFrequencyKind, TelemetryHighFrequencyControl>> = DEFAULT_HIGH_FREQUENCY_CONTROLS,
  ) {}

  admit(kind: TelemetryHighFrequencyKind, invocationId: string): HighFrequencyDecision {
    const control = this.controls[kind];
    const state = this.state(kind);
    if (control.mode === "off") {
      state.dropped += 1;
      return "drop";
    }
    if (control.mode === "aggregate") {
      state.aggregated += 1;
      return "aggregate";
    }
    if (state.individual >= control.maxEventsPerTrace) {
      state.dropped += 1;
      return "drop";
    }
    if (control.mode === "sample") {
      const ratio = Math.max(0, Math.min(1, control.sampleRatio ?? 0));
      if (shaRatio(`${this.traceId}:${kind}:${invocationId}`) >= ratio) {
        state.sampledOut += 1;
        return "drop";
      }
    }
    state.individual += 1;
    return "individual";
  }

  counts(kind: TelemetryHighFrequencyKind): Readonly<ClassState> {
    return { ...this.state(kind) };
  }

  /** Operational-loss metadata for every non-zero control outcome. Raw high-frequency payloads are never represented. */
  healthEvents(product: string, at = new Date()): TelemetryEvent[] {
    const events: TelemetryEvent[] = [];
    for (const kind of Object.keys(this.controls) as TelemetryHighFrequencyKind[]) {
      const state = this.state(kind);
      const control = this.controls[kind];
      if (state.aggregated === 0 && state.sampledOut === 0 && state.dropped === 0) continue;
      const usage = [
        ...(state.aggregated === 0 ? [] : [{ name: "aggregatedTelemetryEvents", value: state.aggregated, semantic: "count" as const, unit: "count" as const, source: "forge-runtime" as const, fidelity: "derived" as const }]),
        ...(state.sampledOut === 0 ? [] : [{ name: "sampledTelemetryEvents", value: state.sampledOut, semantic: "count" as const, unit: "count" as const, source: "forge-runtime" as const, fidelity: "derived" as const }]),
        ...(state.dropped === 0 ? [] : [{ name: "droppedTelemetryEvents", value: state.dropped, semantic: "count" as const, unit: "count" as const, source: "forge-runtime" as const, fidelity: "derived" as const }]),
      ];
      const reasonClass = state.aggregated > 0 ? "capture-aggregated" : state.sampledOut > 0 ? "capture-sampled" : "capture-dropped";
      events.push({
        schema: "forge/telemetry-event@1",
        eventId: randomUUID(),
        kind: "telemetry-health",
        phase: "failed",
        at: at.toISOString(),
        product,
        traceId: this.traceId,
        invocationId: randomUUID(),
        actor: { type: "forge", name: "forge-telemetry" },
        outcome: "failure",
        usage,
        artifacts: [],
        redaction: "metadata-only",
        payload: { eventKind: kind === "model" ? "model-request" : kind, controlMode: control.mode, reasonClass },
      });
    }
    return events;
  }

  private state(kind: TelemetryHighFrequencyKind): ClassState {
    const existing = this.states.get(kind);
    if (existing !== undefined) return existing;
    const created = { individual: 0, aggregated: 0, sampledOut: 0, dropped: 0 };
    this.states.set(kind, created);
    return created;
  }
}

export async function flushHighFrequencyTelemetryHealth(input: {
  io: WorkspaceIO;
  cwd: string;
  controller: TelemetryHighFrequencyController;
  budgetMs?: number;
  commonGitDir?: string;
}): Promise<{ written: number; warning?: string }> {
  const product = await readTelemetryProductName(input.io, input.cwd);
  const events = input.controller.healthEvents(product);
  if (events.length === 0) return { written: 0 };
  return await appendTelemetryWithinBudget(input.io, input.cwd, events, input.budgetMs, input.commonGitDir === undefined ? {} : { commonGitDir: input.commonGitDir });
}
