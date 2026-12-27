/*
<MODULE_CONTRACT>
<purpose>RFC-0105 probes: flow.cost.report projects the flow journal into the
per-phase cost table and normalized refusal taxonomy (AC-1, AC-2), degrades to
an empty honest report on missing/pre-instrumentation journals without writing
anything (AC-4), and normalizes refusal shapes by stable text (AC-5).</purpose>
<non-goals>
  <item>No registration-metadata coverage — command-registered/reachable probes own AC-3.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0105: cost projection probes</item></CHANGE_SUMMARY>
*/

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { normalizeRefusalShape, projectCost, runFlowCostReport } from "../handlers/flow-cost-report.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";
import type { FlowJournalEvent } from "../registry.ts";

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);

function integrateEvent(at: string, phases: Array<[string, number]>, unattributedMs = 0): FlowJournalEvent {
  return {
    event: "integrate",
    branch: "auto/session-260101-01-x",
    at,
    phaseTimings: phases.map(([phase, durationMs]) => ({
      phase,
      attempt: 1,
      durationMs,
      disposition: "completed" as const,
    })),
    unattributedMs,
  } as unknown as FlowJournalEvent;
}

function refusalEvent(at: string, detail: string, phases: Array<[string, number]> = [["resolve", 1000]]): FlowJournalEvent {
  return {
    event: "integrate-refusal",
    branch: "auto/session-260101-01-x",
    at,
    detail,
    phaseTimings: phases.map(([phase, durationMs]) => ({
      phase,
      attempt: 1,
      durationMs,
      disposition: "completed" as const,
    })),
  } as unknown as FlowJournalEvent;
}

describe("flow.cost.report projection (RFC-0105)", () => {
  it("AC-1: phase totals, medians and wall shares reproduce the fixture journal", () => {
    const events = [
      integrateEvent("2026-12-26T10:00:00Z", [["resolve", 10_000], ["correctness-gate", 20_000]], 500),
      integrateEvent("2026-12-26T11:00:00Z", [["resolve", 30_000], ["correctness-gate", 60_000]], 500),
      refusalEvent("2026-12-26T12:00:00Z", "some refusal", [["resolve", 20_000]]),
    ];
    const since = Date.parse("2026-12-25T00:00:00Z");
    const until = Date.parse("2026-12-27T00:00:00Z");
    const report = projectCost(events, since, until);

    expect(report.runs.integrate).toBe(2);
    expect(report.runs.refusal).toBe(1);
    const resolve = report.phases.find((p) => p.phase === "resolve")!;
    expect(resolve.runs).toBe(3);
    expect(resolve.totalMs).toBe(60_000);
    expect(resolve.medianMs).toBe(20_000);
    const gate = report.phases.find((p) => p.phase === "correctness-gate")!;
    expect(gate.totalMs).toBe(80_000);
    // accounted wall: 30k + 90k + 20k = 140k; resolve share 60/140
    expect(resolve.wallShare).toBeCloseTo(60 / 140, 5);
    expect(gate.wallShare).toBeCloseTo(80 / 140, 5);
    // unattributed: 1000 of 141k total
    expect(report.unattributedShare).toBeCloseTo(1000 / 141_000, 5);
  });

  it("AC-1: repeated same-phase entries inside one run sum into one sample", () => {
    const events = [
      integrateEvent("2026-12-26T10:00:00Z", [["resolve", 5_000], ["correctness-gate", 10_000], ["resolve", 7_000]]),
    ];
    const report = projectCost(events, Date.parse("2026-12-25T00:00:00Z"), Date.parse("2026-12-27T00:00:00Z"));
    const resolve = report.phases.find((p) => p.phase === "resolve")!;
    expect(resolve.runs).toBe(1);
    expect(resolve.totalMs).toBe(12_000);
  });

  it("AC-2/AC-5: refusal shapes collapse shas, branch names and numbers into one row", () => {
    const events = [
      refusalEvent("2026-12-26T10:00:00Z", `${SHA_A} details for auto/session-261220-01-alpha with 3 errors`),
      refusalEvent("2026-12-26T11:00:00Z", `${SHA_B} details for auto/session-261221-02-beta with 7 errors`),
      refusalEvent("2026-12-26T12:00:00Z", `develop is not a flow session/task branch`),
    ];
    const report = projectCost(events, Date.parse("2026-12-25T00:00:00Z"), Date.parse("2026-12-27T00:00:00Z"));
    const collapsed = report.refusals.find((r) => r.shape.includes("<sha>"));
    expect(collapsed).toBeDefined();
    expect(collapsed!.count).toBe(2);
    expect(collapsed!.shape).toBe("<sha> details for <branch> with N errors");
    const misuse = report.refusals.find((r) => r.shape.includes("is not a flow session"));
    expect(misuse!.count).toBe(1);
    expect(normalizeRefusalShape(`${SHA_A} x`)).not.toContain(SHA_A);
  });

  it("AC-1: windowing excludes events outside the window", () => {
    const events = [
      integrateEvent("2026-12-20T10:00:00Z", [["resolve", 99_000]]),
      integrateEvent("2026-12-26T10:00:00Z", [["resolve", 1_000]]),
    ];
    const report = projectCost(events, Date.parse("2026-12-25T00:00:00Z"), Date.parse("2026-12-27T00:00:00Z"));
    expect(report.runs.integrate).toBe(1);
    expect(report.phases.find((p) => p.phase === "resolve")!.totalMs).toBe(1_000);
  });

  it("AC-4: a missing journal yields an empty valid report, exit 0, and nothing is written", async () => {
    const repo = await initRepo({ prefix: "flow-cost-empty-" });
    dirs.push(repo);
    await gitExec(repo, ["commit", "--allow-empty", "-m", "init"]);
    await gitExec(repo, ["branch", "develop", "HEAD"]);

    const lines: string[] = [];
    const logger = { info: (m: string) => lines.push(m), warn: () => {}, error: () => {} };
    const result = await runFlowCostReport(
      { flags: {} } as never,
      { workspaceRoot: repo, logger, outputFormat: "json", io: ambientIo } as never,
    );
    expect(result.exitCode).toBe(0);
    expect(result.data!.schema).toBe("forge/flow-cost-report@1");
    expect(result.data!.runs.integrate).toBe(0);
    expect(result.data!.phases).toEqual([]);
    expect(result.data!.runs.timedShare).toBe(1);
    // nothing written: the journal file must not exist
    const journalPath = join(repo, ".git", "forge", "journal.jsonl");
    await expect(import("node:fs/promises").then((fs) => fs.stat(journalPath))).rejects.toThrow();
  }, 30_000);

  it("AC-4/AC-1: a fixture journal projects end-to-end through the handler", async () => {
    const repo = await initRepo({ prefix: "flow-cost-e2e-" });
    dirs.push(repo);
    await gitExec(repo, ["commit", "--allow-empty", "-m", "init"]);
    await gitExec(repo, ["branch", "develop", "HEAD"]);
    const forgeDir = join(repo, ".git", "forge");
    await mkdir(forgeDir, { recursive: true });
    const now = new Date().toISOString();
    const linesOut = [
      JSON.stringify(integrateEvent(now, [["resolve", 4_000], ["correctness-gate", 8_000]])),
      JSON.stringify(refusalEvent(now, "develop is not a flow session/task branch")),
      "{ torn line",
    ];
    await writeFile(join(forgeDir, "journal.jsonl"), linesOut.join("\n") + "\n");

    const logger = { info: () => {}, warn: () => {}, error: () => {} };
    const result = await runFlowCostReport(
      { flags: {} } as never,
      { workspaceRoot: repo, logger, outputFormat: "json", io: ambientIo } as never,
    );
    expect(result.exitCode).toBe(0);
    expect(result.data!.runs.integrate).toBe(1);
    expect(result.data!.runs.refusal).toBe(1);
    expect(result.data!.phases.find((p) => p.phase === "correctness-gate")!.totalMs).toBe(8_000);
    expect(result.data!.refusals[0]!.shape).toBe("develop is not a flow session/task branch");
  }, 30_000);
});
