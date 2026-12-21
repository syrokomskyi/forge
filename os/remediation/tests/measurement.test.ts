/* RFC-0087 AC-15 explicit measurement probe. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";

import { runRemediationBriefing } from "../handlers/briefing.ts";
import { remediationMeasurementSchema } from "../schemas.ts";
import { runRemediationCapture } from "../handlers/capture.ts";
import { remediationFixture, writeReview, flags } from "./helpers.ts";
import { resolveIo } from "../../../src/utils/io.ts";

describe("remediation measurement", () => {
  it("writes schema-valid input-digest-bound measurement with explicit unavailable fields", async () => {
    const { context } = await remediationFixture("forge-rem-measure-");
    const root = context.workspaceRoot;
    const review = await writeReview(root, "review.md", [{ id: "OBS-1", findingId: "finding-a", claim: "validation remains duplicated", fix: "centralize validation", path: "src/a.ts" }]);
    expect((await runRemediationCapture(flags({ review }), context)).exitCode).toBe(0);
    const io = resolveIo(undefined);
    for (const args of [["add", review], ["commit", "-q", "-m", "review evidence"]]) expect((await io.exec("git", args, { cwd: root })).exitCode).toBe(0);
    const result = await runRemediationBriefing(flags({ write: true }), context);
    expect(result.exitCode).toBe(0);
    const measurementPath = result.data?.artifacts.find((p) => p.includes("/measurements/"));
    expect(measurementPath).toBeDefined();
    const measurement = parseYaml(await readFile(join(root, measurementPath!), "utf8")) as Record<string, unknown>;
    expect(measurement["schema"]).toBe("forge/remediation-measurement@1");
    expect(remediationMeasurementSchema.safeParse(measurement).success).toBe(true);
    expect(measurement).toHaveProperty("reviewRounds");
    expect(measurement).toHaveProperty("observationOnlyRounds");
    expect((measurement["reviewRoundWallClockHours"] as Record<string, unknown>)["RFC-0087"]).toBeNull();
    expect(Array.isArray(measurement["falseDeferralRatesByReviewerModel"])).toBe(true);
    expect(measurement).toHaveProperty("backlogAgeHours");
    expect(measurement["captureCompleteness"]).toBe(1);
    expect(Array.isArray(measurement["inputEventDigests"])).toBe(true);
  });


  it("does not measure uncommitted review evidence", async () => {
    const { context } = await remediationFixture("forge-rem-measure-uncommitted-");
    const root = context.workspaceRoot;
    const review = await writeReview(root, "review.md", [{ id: "OBS-1", findingId: "finding-a", claim: "validation remains duplicated", fix: "centralize validation", path: "src/a.ts" }]);
    expect((await runRemediationCapture(flags({ review }), context)).exitCode).toBe(0);
    const result = await runRemediationBriefing(flags({ write: true }), context);
    expect(result.exitCode).toBe(0);
    const measurementPath = result.data?.artifacts.find((p) => p.includes("/measurements/"));
    const measurement = parseYaml(await readFile(join(root, measurementPath!), "utf8")) as Record<string, unknown>;
    expect(measurement["captureCompleteness"]).toBeNull();
    expect(measurement["rounds"]).toEqual([]);
  });
});
