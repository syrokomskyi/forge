/*
<MODULE_CONTRACT>
<purpose>RFC-0052 OpenCode JSONL usage extraction preserving session identity and client-reported measurement fidelity.</purpose>
<non-goals><item>No provider-export reconciliation, pricing inference, or hidden token normalization.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0052: typed OpenCode stdout usage extraction</item></CHANGE_SUMMARY>
*/

import type { TelemetryUsageMeasurement } from "./events.ts";

export interface OpenCodeUsageExtraction {
  externalSessionId?: string;
  stepFinishCount: number;
  usage: TelemetryUsageMeasurement[];
  issues: string[];
}

function add(usage: TelemetryUsageMeasurement[], name: string, semantic: TelemetryUsageMeasurement["semantic"], unit: TelemetryUsageMeasurement["unit"], value: number, present: boolean): void {
  if (!present || !Number.isFinite(value)) return;
  usage.push({ name, value, semantic, unit, source: "opencode-stdout", fidelity: "client-reported" });
}

/** Parses OpenCode `run --format json` stdout. Token totals are summed across step-finish records; absent fields stay absent. */
export function extractOpenCodeUsage(stdout: string): OpenCodeUsageExtraction {
  let externalSessionId: string | undefined;
  let stepFinishCount = 0;
  const totals = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const issues: string[] = [];
  const present = { input: false, output: false, reasoning: false, cacheRead: false, cacheWrite: false, cost: false };
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof record !== "object" || record === null) continue;
    const object = record as Record<string, unknown>;
    if (typeof object["sessionID"] === "string" && externalSessionId === undefined) externalSessionId = object["sessionID"] as string;
    if (object["type"] !== "step_finish") continue;
    stepFinishCount++;
    const part = typeof object["part"] === "object" && object["part"] !== null ? object["part"] as Record<string, unknown> : {};
    const tokens = typeof part["tokens"] === "object" && part["tokens"] !== null ? part["tokens"] as Record<string, unknown> : {};
    const cache = typeof tokens["cache"] === "object" && tokens["cache"] !== null ? tokens["cache"] as Record<string, unknown> : {};
    const number = (value: unknown): number => typeof value === "number" && Number.isFinite(value) ? value : 0;
    const observe = (container: Record<string, unknown>, key: string, label: string): boolean => {
      const value = container[key];
      if (typeof value !== "number") return false;
      if (!Number.isFinite(value)) {
        issues.push(`non-finite ${label} measurement in step_finish ${stepFinishCount} left missing`);
        return false;
      }
      return true;
    };
    if (observe(tokens, "input", "inputTokens")) present.input = true;
    if (observe(tokens, "output", "visibleOutputTokens")) present.output = true;
    if (observe(tokens, "reasoning", "reasoningTokens")) present.reasoning = true;
    if (observe(cache, "read", "cacheReadTokens")) present.cacheRead = true;
    if (observe(cache, "write", "cacheWriteTokens")) present.cacheWrite = true;
    if (observe(part, "cost", "opencodeCost")) present.cost = true;
    totals.input += number(tokens["input"]);
    totals.output += number(tokens["output"]);
    totals.reasoning += number(tokens["reasoning"]);
    totals.cacheRead += number(cache["read"]);
    totals.cacheWrite += number(cache["write"]);
    totals.cost += number(part["cost"]);
  }
  const usage: TelemetryUsageMeasurement[] = [];
  add(usage, "inputTokens", "input", "token", totals.input, present.input);
  add(usage, "visibleOutputTokens", "visible-output", "token", totals.output, present.output);
  add(usage, "reasoningTokens", "reasoning", "token", totals.reasoning, present.reasoning);
  add(usage, "cacheReadTokens", "cache-read", "token", totals.cacheRead, present.cacheRead);
  add(usage, "cacheWriteTokens", "cache-write", "token", totals.cacheWrite, present.cacheWrite);
  add(usage, "opencodeCost", "cost", "provider-cost-unit", totals.cost, present.cost);
  return { externalSessionId, stepFinishCount, usage, issues };
}
