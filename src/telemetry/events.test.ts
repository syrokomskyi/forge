import { describe, expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { telemetryEventSchema, validateTelemetryEvent } from "./events.ts";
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

  test("rejects content-bearing payload fields under metadata-only redaction", () => {
    expect(telemetryEventSchema.safeParse(event({ payload: { prompt: "secret prompt" } })).success).toBe(false);
    expect(telemetryEventSchema.safeParse(event({ payload: { promptText: "secret prompt" } })).success).toBe(false);
    expect(telemetryEventSchema.safeParse(event({ payload: { message: "raw content" } })).success).toBe(false);
    expect(telemetryEventSchema.safeParse(event({ payload: { dispatchId: "123e4567-e89b-42d3-a456-426614174000", model: "opencode-go/gpt-6-luna" } })).success).toBe(true);
  });

  test("rejects arbitrary content-shaped metadata strings under metadata-only redaction", () => {
    expect(telemetryEventSchema.safeParse(event({ usage: [{ name: "token password leak", value: 1, semantic: "count", unit: "count", source: "forge-runtime", fidelity: "derived" }] })).success).toBe(false);
    expect(telemetryEventSchema.safeParse(event({ artifacts: [{ path: "../outside", role: "stdout" }] })).success).toBe(false);
    expect(telemetryEventSchema.safeParse(event({ artifacts: [{ path: "docs/file with spaces.txt", role: "stdout" }] })).success).toBe(false);
    expect(telemetryEventSchema.safeParse(event({ artifacts: [{ path: "external-artifact/0123456789abcdef", role: "prompt" }] })).success).toBe(true);
    expect(telemetryEventSchema.safeParse(event({ actor: { type: "external-agent", name: "opencode", version: "a prompt can hide here" } })).success).toBe(false);
    expect(telemetryEventSchema.safeParse(event({ payload: { model: "opencode-go/gpt-6-luna" } })).success).toBe(true);
    expect(telemetryEventSchema.safeParse(event({ payload: { model: "Model With Spaces" } })).success).toBe(false);
    expect(telemetryEventSchema.safeParse(event({ payload: { model: "customer-acme/gpt-6-luna" } })).success).toBe(false);
    expect(telemetryEventSchema.safeParse(event({ actor: { type: "external-agent", name: "opencode", version: "1.2.3+alice.smith" } })).success).toBe(false);
    expect(telemetryEventSchema.safeParse(event({ actor: { type: "external-agent", name: "opencode", version: "01.2.3" } })).success).toBe(false);
    expect(telemetryEventSchema.safeParse(event({ actor: { type: "external-agent", name: "opencode", version: "1.2.3" } })).success).toBe(true);
    expect(telemetryEventSchema.safeParse(event({ artifacts: [{ path: "docs/reviews/dispatch/client-acme-plan.yaml", role: "receipt" }] })).success).toBe(false);
    expect(telemetryEventSchema.safeParse(event({ payload: { originalInvocationIds: ["not a bounded identifier with spaces"] } })).success).toBe(false);
    expect(telemetryEventSchema.safeParse(event({ payload: { commandName: "telemetry.validate", argvCount: 2, dryRun: false, outputFormat: "json" } })).success).toBe(true);
    expect(telemetryEventSchema.safeParse(event({ payload: { modelSha256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" } })).success).toBe(true);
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


  test("rejects incoherent usage semantic/unit/source/fidelity combinations", () => {
    const incoherent = validateTelemetryEvent({
      ...event(),
      usage: [{ name: "inputTokens", value: 3, semantic: "input", unit: "usd", source: "opencode-stdout", fidelity: "client-reported" }],
    });
    expect(incoherent.event).toBeUndefined();
    const negative = validateTelemetryEvent({ ...event(), usage: [{ name: "inputTokens", value: -1, semantic: "input", unit: "token", source: "opencode-stdout", fidelity: "client-reported" }] });
    expect(negative.event).toBeUndefined();
    const impossibleFidelity = validateTelemetryEvent({
      ...event(),
      usage: [{ name: "inputTokens", value: 3, semantic: "input", unit: "token", source: "opencode-stdout", fidelity: "provider-reported" }],
    });
    expect(impossibleFidelity.event).toBeUndefined();
  });

  test("non-finite OpenCode measurements stay missing and produce extraction diagnostics", () => {
    const line = `{"type":"step_finish","sessionID":"ses_bad","part":{"cost":1e999,"tokens":{"input":3}}}`;
    const extracted = extractOpenCodeUsage(`${line}\n`);
    expect(extracted.usage.find((u) => u.name === "opencodeCost")).toBeUndefined();
    expect(extracted.usage.find((u) => u.name === "inputTokens")?.value).toBe(3);
    expect(extracted.issues.length).toBeGreaterThan(0);
  });


  test("omits partial multi-step OpenCode aggregates instead of fabricating totals", () => {
    const a = JSON.stringify({ type: "step_finish", sessionID: "ses_mix", part: { cost: 1, tokens: { input: 2 } } });
    const b = JSON.stringify({ type: "step_finish", sessionID: "ses_mix", part: { cost: 1, tokens: {} } });
    const extracted = extractOpenCodeUsage(`${a}\n${b}\n`);
    expect(extracted.usage.find((u) => u.name === "inputTokens")).toBeUndefined();
    expect(extracted.usage.find((u) => u.name === "opencodeCost")?.value).toBe(2);
  });

  test("preserves an observed zero cost while leaving absent measurements missing", () => {
    const line = JSON.stringify({ type: "step_finish", sessionID: "ses_zero", part: { cost: 0, tokens: { output: 3 } } });
    const extracted = extractOpenCodeUsage(`${line}\n`);
    expect(extracted.usage.find((u) => u.name === "opencodeCost")?.value).toBe(0);
    expect(extracted.usage.find((u) => u.name === "inputTokens")).toBeUndefined();
    expect(extracted.usage.find((u) => u.name === "visibleOutputTokens")?.value).toBe(3);
  });
});
