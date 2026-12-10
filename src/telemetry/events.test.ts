import { describe, expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { telemetryEventSchema } from "./events.ts";
import { extractOpenCodeUsage } from "./opencode.ts";

function event(overrides: Record<string, unknown> = {}) {
  return {
    schema: "forge/telemetry-event@1",
    eventId: randomUUID(),
    kind: "external-agent",
    phase: "completed",
    at: new Date().toISOString(),
    product: "forge",
    traceId: "trace",
    invocationId: "dispatch",
    actor: { type: "external-agent", name: "opencode" },
    outcome: "success",
    usage: [],
    artifacts: [],
    redaction: "metadata-only",
    ...overrides,
  };
}

describe("forge/telemetry-event@1", () => {
  test("accepts a metadata-only typed event", () => {
    expect(telemetryEventSchema.safeParse(event()).success).toBe(true);
  });
  test("rejects unknown top-level fields and bad vocabulary", () => {
    expect(telemetryEventSchema.safeParse(event({ extra: true })).success).toBe(false);
    expect(telemetryEventSchema.safeParse(event({ outcome: "zero" })).success).toBe(false);
  });
});

describe("extractOpenCodeUsage", () => {
  test("sums typed step-finish usage without inventing missing values", () => {
    const line = JSON.stringify({ type: "step_finish", sessionID: "ses_x", part: { cost: 0.5, tokens: { input: 2, output: 3, reasoning: 5, cache: { read: 7, write: 11 } } } });
    const extracted = extractOpenCodeUsage(`${line}\n${line}\n`);
    expect(extracted.externalSessionId).toBe("ses_x");
    expect(extracted.stepFinishCount).toBe(2);
    expect(extracted.usage.find((u) => u.name === "reasoningTokens")?.value).toBe(10);
    expect(extracted.usage.find((u) => u.name === "cacheWriteTokens")?.source).toBe("opencode-stdout");
    expect(extracted.usage.every((u) => u.fidelity === "client-reported")).toBe(true);
  });

  test("preserves an observed zero cost while leaving absent measurements missing", () => {
    const line = JSON.stringify({ type: "step_finish", sessionID: "ses_zero", part: { cost: 0, tokens: { output: 3 } } });
    const extracted = extractOpenCodeUsage(`${line}\n`);
    expect(extracted.usage.find((u) => u.name === "opencodeCost")?.value).toBe(0);
    expect(extracted.usage.find((u) => u.name === "inputTokens")).toBeUndefined();
    expect(extracted.usage.find((u) => u.name === "visibleOutputTokens")?.value).toBe(3);
  });
});
