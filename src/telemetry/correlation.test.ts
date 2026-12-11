/*
<MODULE_CONTRACT>
<purpose>RFC-0050 shared telemetry capture budget correlation tests.</purpose>
<non-goals><item>No command dispatch or filesystem coverage.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0050: pin shared capture-overhead accounting</item></CHANGE_SUMMARY>
*/

import { describe, expect, test } from "vitest";
import { consumeTelemetryCaptureBudget, currentTelemetryCaptureOverheadMs, runWithTelemetryCorrelation } from "./correlation.ts";

describe("telemetry capture budget correlation", () => {
  test("nested producers consume one command-scoped budget rather than independent budgets", async () => {
    const budgets: number[] = [];
    await runWithTelemetryCorrelation({ invocationId: "root", traceId: "trace", captureBudget: { consumedMs: 0, budgetMs: 50 } }, async () => {
      await consumeTelemetryCaptureBudget(100, async (budget) => {
        budgets.push(budget);
        await new Promise((resolve) => setTimeout(resolve, 15));
      });
      await consumeTelemetryCaptureBudget(100, async (budget) => {
        budgets.push(budget);
      });
      expect(currentTelemetryCaptureOverheadMs()).toBeGreaterThan(10);
    });
    expect(budgets[0]).toBe(50);
    expect(budgets[1]).toBeLessThan(50);
  });


  test("parallel consumers divide remaining budget through reservation", async () => {
    const budgets: number[] = [];
    await runWithTelemetryCorrelation({ invocationId: "root", traceId: "trace", captureBudget: { consumedMs: 0, budgetMs: 50 } }, async () => {
      await Promise.all([
        consumeTelemetryCaptureBudget(40, async (budget) => {
          budgets.push(budget);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }),
        consumeTelemetryCaptureBudget(40, async (budget) => {
          budgets.push(budget);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }),
      ]);
    });
    expect(budgets).toHaveLength(2);
    expect(Math.max(...budgets)).toBeLessThanOrEqual(40);
    expect(Math.min(...budgets)).toBeLessThanOrEqual(10);
    expect(budgets[0]! + budgets[1]!).toBeLessThanOrEqual(50);
  });

  test("budget exhaustion skips later telemetry work fail-open", async () => {
    await runWithTelemetryCorrelation({ invocationId: "root", traceId: "trace", captureBudget: { consumedMs: 50, budgetMs: 50 } }, async () => {
      let ran = false;
      const result = await consumeTelemetryCaptureBudget(100, async () => {
        ran = true;
        return "ran";
      });
      expect(result).toBeUndefined();
      expect(ran).toBe(false);
    });
  });

  test("outside a command boundary operations use their local fallback budget", async () => {
    const result = await consumeTelemetryCaptureBudget(25, async (budget) => budget);
    expect(result).toBe(25);
  });
});
