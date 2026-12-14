/*
<MODULE_CONTRACT>
<purpose>RFC-0076 wave-1 cost artifact contract: the committed reference-machine measurements are real, complete, schema-shaped evidence and satisfy the accepted budgets. This test validates the artifact only; it never re-measures wall-clock cost in CI.</purpose>
<non-goals>
  <item>No performance benchmark execution and no machine-local cache construction.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0076: initial committed cost-report artifact validation</item>
</CHANGE_SUMMARY>
*/

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { z } from "zod";


function findUpwardFile(relativeParts: string[]): string | null {
  let dir = fileURLToPath(new URL(".", import.meta.url));
  for (;;) {
    const candidate = path.join(dir, ...relativeParts);
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

const budgetedSampleMeasurement = z
  .object({
    samplesMs: z.array(z.number().positive()).min(3),
    p95Ms: z.number().positive(),
    budgetMs: z.number().positive(),
    budgetStatus: z.enum(["pass", "miss"]),
    notes: z.string().min(1),
  })
  .strict();

const coldBuildMeasurement = z
  .object({
    cacheHit: z.literal(false),
    storeShape: z.string().min(1),
    wallMs: z.number().positive(),
    resolutionMs: z.number().positive(),
    buildMs: z.number().positive(),
    budgetMs: z.literal(30_000),
    budgetStatus: z.enum(["pass", "miss"]),
    cacheKey: z.string().regex(HEX64),
    notes: z.string().min(1),
  })
  .strict();

const sessionCostReportSchema = z
  .object({
    schema: z.literal("forge/session-cost-report@1"),
    rfcId: z.literal("RFC-0076"),
    measuredAt: z.string().regex(ISO_DATE),
    measurementStatus: z.literal("complete"),
    machine: z
      .object({
        platform: z.string().min(1),
        arch: z.string().min(1),
        cpuCount: z.number().int().positive(),
        cpuModel: z.string().min(1),
        nodeVersion: z.string().min(1),
        pnpmVersion: z.string().min(1),
        referenceMachine: z.literal("linux-development-host"),
      })
      .strict(),
    repository: z
      .object({
        path: z.string().min(1),
        openBaseSha: z.string().regex(HEX40),
        cacheHitBaseSha: z.string().regex(HEX40),
        coldBuildBaseSha: z.string().regex(HEX40),
        isolatedColdBuildBaseSha: z.string().regex(HEX40),
      })
      .strict(),
    store: z
      .object({
        shape: z.string().min(1),
        dir: z.string().min(1),
        isolatedDir: z.string().min(1),
        isolatedStoreMeasured: z.literal(true),
      })
      .strict(),
    measurements: z
      .object({
        warmOpen: budgetedSampleMeasurement.extend({
          surface: z.string().min(1),
          samplesMs: z.array(z.number().positive()).length(5),
          budgetMs: z.literal(5_000),
        }),
        coldAuthorityBuild: coldBuildMeasurement,
        coldAuthorityBuildIsolated: coldBuildMeasurement,
        cacheHitAuthorityResolution: budgetedSampleMeasurement.extend({
          budgetMs: z.literal(2_000),
          cacheKey: z.string().regex(HEX64),
          warmupSamplesMs: z.array(z.number().positive()).optional(),
        }),
      })
      .strict(),
    cache: z
      .object({
        root: z.literal(".git/forge/authority"),
        measuredEntries: z.number().int().nonnegative(),
        approximateBytes: z.number().positive(),
      })
      .strict(),
    budgetSummary: z
      .object({
        warmOpenPass: z.boolean(),
        coldAuthorityBuildPass: z.boolean(),
        cacheHitResolutionPass: z.boolean(),
        overallPass: z.boolean(),
      })
      .strict(),
    blockingObservation: z.string().min(1).nullable(),
  })
  .strict();

function percentile95(samples: readonly number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1))]!;
}

describe("RFC-0076 session cost report", () => {
  it("is complete real reference-machine evidence and satisfies every wave-1 budget", () => {
    const artifactPath = findUpwardFile(["docs", "rfcs", "verification", "rfc-0076-costs.yaml"]);
    if (artifactPath === null) {
      // The committed cost artifact is authoring-repository evidence, not package runtime content.
      return;
    }
    const parsed = sessionCostReportSchema.safeParse(parseYaml(readFileSync(artifactPath, "utf8")));
    expect(
      parsed.success,
      parsed.success ? "" : parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    ).toBe(true);
    if (!parsed.success) return;
    const report = parsed.data;

    expect(Number.isNaN(Date.parse(report.measuredAt))).toBe(false);
    expect(report.repository.path).toBe("/home/syrokomskyi/projects/warpgogol/products/forge");

    const warm = report.measurements.warmOpen;
    expect(warm.p95Ms).toBe(percentile95(warm.samplesMs));
    expect(warm.p95Ms).toBeLessThanOrEqual(warm.budgetMs);
    expect(warm.budgetStatus).toBe("pass");

    for (const cold of [
      report.measurements.coldAuthorityBuild,
      report.measurements.coldAuthorityBuildIsolated,
    ]) {
      expect(cold.wallMs).toBeLessThanOrEqual(cold.budgetMs);
      expect(cold.budgetStatus).toBe("pass");
    }

    const hit = report.measurements.cacheHitAuthorityResolution;
    expect(hit.p95Ms).toBe(percentile95(hit.samplesMs));
    expect(hit.p95Ms).toBeLessThanOrEqual(hit.budgetMs);
    expect(hit.budgetStatus).toBe("pass");

    expect(report.budgetSummary).toEqual({
      warmOpenPass: true,
      coldAuthorityBuildPass: true,
      cacheHitResolutionPass: true,
      overallPass: true,
    });
    expect(report.blockingObservation).toBeNull();
  });
});
