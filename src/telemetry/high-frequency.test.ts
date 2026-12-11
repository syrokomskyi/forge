/*
<MODULE_CONTRACT>
<purpose>RFC-0050 high-frequency capture-control and adaptive-budget tests.</purpose>
<non-goals><item>No producer-specific behavior.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0050: cover high-frequency controls and adaptive budget semantics</item></CHANGE_SUMMARY>
*/

import { describe, expect, test } from "vitest";

import { effectiveTelemetryCaptureBudgetMs, type TelemetryCaptureBudget } from "./correlation.ts";
import { validateTelemetryEvent } from "./events.ts";
import { DEFAULT_HIGH_FREQUENCY_CONTROLS, TelemetryHighFrequencyController } from "./high-frequency.ts";

describe("TelemetryHighFrequencyController", () => {
  test("applies class-specific aggregate/sample/individual/off decisions deterministically", () => {
    const controller = new TelemetryHighFrequencyController("trace-test");
    expect(controller.admit("tool", "invocation-1")).toBe("aggregate");
    expect(controller.admit("file", "invocation-1")).toBe("aggregate");
    const firstModel = controller.admit("model", "invocation-1");
    const repeatedModel = new TelemetryHighFrequencyController("trace-test").admit("model", "invocation-1");
    expect(firstModel).toBe("individual");
    expect(repeatedModel).toBe("individual");
    const networkDecision = controller.admit("network", "invocation-1");
    expect(["individual", "drop"]).toContain(networkDecision);
    const counts = controller.counts("tool");
    expect(counts.aggregated).toBe(1);
  });

  test("concurrent admissions divide one trace cap instead of multiplying it", async () => {
    const controller = new TelemetryHighFrequencyController("trace-concurrent", {
      ...DEFAULT_HIGH_FREQUENCY_CONTROLS,
      model: { mode: "individual", maxEventsPerTrace: 20 },
    });
    const decisions = await Promise.all(Array.from({ length: 100 }, (_, index) => Promise.resolve(controller.admit("model", `invocation-${index}`))));
    expect(decisions.filter((decision) => decision === "individual")).toHaveLength(20);
    expect(decisions.filter((decision) => decision === "drop")).toHaveLength(80);
  });

  test("drops above per-trace caps and emits schema-valid health metadata", async () => {
    const controller = new TelemetryHighFrequencyController("trace-cap", {
      ...DEFAULT_HIGH_FREQUENCY_CONTROLS,
      model: { mode: "individual", maxEventsPerTrace: 1 },
      network: { mode: "off", maxEventsPerTrace: 1 },
    });
    expect(controller.admit("model", "a")).toBe("individual");
    expect(controller.admit("model", "b")).toBe("drop");
    expect(controller.admit("network", "a")).toBe("drop");
    expect(controller.admit("tool", "a")).toBe("aggregate");
    const events = controller.healthEvents("forge", new Date("2026-12-11T00:00:00Z"));
    expect(events.length).toBe(3);
    expect(events.every((event) => event.kind === "telemetry-health")).toBe(true);
    expect(events.flatMap((event) => validateTelemetryEvent(event).issues)).toEqual([]);
    expect(events.flatMap((event) => event.usage).filter((usage) => usage.name === "droppedTelemetryEvents").reduce((sum, usage) => sum + usage.value, 0)).toBe(2);
    expect(events.flatMap((event) => event.usage).some((usage) => usage.name === "aggregatedTelemetryEvents" && usage.value === 1)).toBe(true);
    expect(JSON.stringify(events)).not.toContain("invocation-b");
  });
});

describe("adaptive telemetry capture budget", () => {
  test("has no floor and reaches the one-percent envelope as elapsed runtime grows", () => {
    const startedAt = 1_000_000;
    const budget: TelemetryCaptureBudget = { consumedMs: 0, budgetMs: 250, startedAt, adaptiveRatio: 0.01, adaptiveFloorMs: 50 };
    // REVIEW-CODE-2026-12-11-04 OBS-E-2: the adaptive budget is exactly the
    // configured ratio of elapsed runtime — a floor would permit overhead above
    // the 1% target for short commands. Lifecycle capture is exempt instead.
    expect(effectiveTelemetryCaptureBudgetMs(budget, startedAt)).toBe(0);
    expect(effectiveTelemetryCaptureBudgetMs(budget, startedAt + 10_000)).toBe(100);
    expect(effectiveTelemetryCaptureBudgetMs(budget, startedAt + 100_000)).toBe(250);
  });

  test("non-adaptive budgets remain fixed", () => {
    expect(effectiveTelemetryCaptureBudgetMs({ consumedMs: 0, budgetMs: 250 }, 1_000_000)).toBe(250);
  });
});
