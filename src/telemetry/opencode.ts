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
  const validCount = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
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
    const observe = (container: Record<string, unknown>, key: string, label: string, counter: keyof typeof validCount): void => {
      const value = container[key];
      if (typeof value !== "number") return;
      if (!Number.isFinite(value)) {
        issues.push(`non-finite ${label} measurement in step_finish ${stepFinishCount} left missing`);
        return;
      }
      validCount[counter]++;
    };
    observe(tokens, "input", "inputTokens", "input");
    observe(tokens, "output", "visibleOutputTokens", "output");
    observe(tokens, "reasoning", "reasoningTokens", "reasoning");
    observe(cache, "read", "cacheReadTokens", "cacheRead");
    observe(cache, "write", "cacheWriteTokens", "cacheWrite");
    observe(part, "cost", "opencodeCost", "cost");
    totals.input += number(tokens["input"]);
    totals.output += number(tokens["output"]);
    totals.reasoning += number(tokens["reasoning"]);
    totals.cacheRead += number(cache["read"]);
    totals.cacheWrite += number(cache["write"]);
    totals.cost += number(part["cost"]);
  }
  const usage: TelemetryUsageMeasurement[] = [];
  add(usage, "inputTokens", "input", "token", totals.input, validCount.input > 0 && validCount.input === stepFinishCount);
  add(usage, "visibleOutputTokens", "visible-output", "token", totals.output, validCount.output > 0 && validCount.output === stepFinishCount);
  add(usage, "reasoningTokens", "reasoning", "token", totals.reasoning, validCount.reasoning > 0 && validCount.reasoning === stepFinishCount);
  add(usage, "cacheReadTokens", "cache-read", "token", totals.cacheRead, validCount.cacheRead > 0 && validCount.cacheRead === stepFinishCount);
  add(usage, "cacheWriteTokens", "cache-write", "token", totals.cacheWrite, validCount.cacheWrite > 0 && validCount.cacheWrite === stepFinishCount);
  add(usage, "opencodeCost", "cost", "provider-cost-unit", totals.cost, validCount.cost > 0 && validCount.cost === stepFinishCount);
  return { externalSessionId, stepFinishCount, usage, issues };
}
