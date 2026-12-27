/*
<MODULE_CONTRACT>
<purpose>RFC-0105: flow.cost.report — read-only projection of the flow journal
into the per-phase integration cost table and the normalized refusal taxonomy,
over a selectable time window. Replaces hand-mined journal analysis; projection
logic lives upstream beside the journal schema it reads.</purpose>
<non-goals>
  <item>No fleet-wide aggregation — composition across products is the control plane's roster loop.</item>
  <item>No writes: the command never mutates the journal or any repository state.</item>
  <item>No telemetry re-implementation — the journal is the richer source.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0105: journal cost projection handler</item></CHANGE_SUMMARY>
*/

import { commonGitDir, readJournal, type FlowJournalEvent } from "../registry.ts";
import { requireGit, topLevel } from "../git.ts";
import { resolveIo } from "../../../src/utils/io.ts";
import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
  WorkspaceIO,
} from "../../../src/types.ts";

export interface FlowCostPhaseRow {
  phase: string;
  runs: number;
  totalMs: number;
  medianMs: number;
  p90Ms: number;
  maxMs: number;
  wallShare: number;
}

export interface FlowCostReportData {
  schema: "forge/flow-cost-report@1";
  window: { since: string; until: string };
  runs: { integrate: number; refusal: number; timedShare: number };
  phases: FlowCostPhaseRow[];
  unattributedShare: number;
  refusals: Array<{ shape: string; count: number }>;
  diagnostics: Array<{ ruleId: string; severity: "error" | "warning"; message: string }>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * q));
  return sorted[idx]!;
}

/** RFC-0105: collapse incident-specific detail — full shas, flow branch names,
 * bare numbers — so one refusal shape lands in one taxonomy row. */
export function normalizeRefusalShape(detail: string): string {
  const first = detail.split("\n")[0] ?? "";
  return first
    .replace(/[0-9a-f]{40}/g, "<sha>")
    .replace(/auto\/[\w./-]+/g, "<branch>")
    .replace(/\b\d+\b/g, "N")
    .trim();
}

interface WindowedEvents {
  integrate: FlowJournalEvent[];
  refusal: FlowJournalEvent[];
}

function inWindow(at: string | undefined, sinceMs: number, untilMs: number): boolean {
  if (at === undefined) return false;
  const t = Date.parse(at);
  return Number.isFinite(t) && t >= sinceMs && t < untilMs;
}

export function projectCost(events: FlowJournalEvent[], sinceMs: number, untilMs: number): Omit<FlowCostReportData, "window" | "diagnostics"> {
  const integrate = events.filter((e) => e.event === "integrate" && inWindow(e.at, sinceMs, untilMs));
  const refusal = events.filter((e) => e.event === "integrate-refusal" && inWindow(e.at, sinceMs, untilMs));
  const all = [...integrate, ...refusal];
  const timed = all.filter((e) => Array.isArray(e.phaseTimings) && e.phaseTimings.length > 0);

  // Per-run phase aggregation: same-phase entries inside one run sum first, so
  // repeated segments (resolve regions fire several times per attempt) count as
  // one distribution sample per run. Sub-phases (parent set) are reported under
  // their own names but excluded from the accounted wall, mirroring RFC-0097
  // coverage semantics.
  let accountedWallMs = 0;
  let unattributedMs = 0;
  const perPhaseTotals = new Map<string, number>();
  const perPhaseRunSamples = new Map<string, number[]>();

  for (const event of timed) {
    const runSums = new Map<string, number>();
    let runAccounted = 0;
    for (const entry of event.phaseTimings ?? []) {
      runSums.set(entry.phase, (runSums.get(entry.phase) ?? 0) + entry.durationMs);
      if (entry.parent === undefined) runAccounted += entry.durationMs;
    }
    accountedWallMs += runAccounted;
    unattributedMs += event.unattributedMs ?? 0;
    for (const [phase, ms] of runSums) {
      perPhaseTotals.set(phase, (perPhaseTotals.get(phase) ?? 0) + ms);
      const samples = perPhaseRunSamples.get(phase) ?? [];
      samples.push(ms);
      perPhaseRunSamples.set(phase, samples);
    }
  }

  const phases: FlowCostPhaseRow[] = [...perPhaseTotals.entries()]
    .map(([phase, totalMs]) => {
      const samples = (perPhaseRunSamples.get(phase) ?? []).slice().sort((a, b) => a - b);
      return {
        phase,
        runs: samples.length,
        totalMs,
        medianMs: percentile(samples, 0.5),
        p90Ms: percentile(samples, 0.9),
        maxMs: samples.length > 0 ? samples[samples.length - 1]! : 0,
        wallShare: accountedWallMs > 0 ? totalMs / accountedWallMs : 0,
      };
    })
    .sort((a, b) => b.totalMs - a.totalMs);

  const refusalShapes = new Map<string, number>();
  for (const event of refusal) {
    const shape = normalizeRefusalShape(event.detail ?? "");
    if (shape.length === 0) continue;
    refusalShapes.set(shape, (refusalShapes.get(shape) ?? 0) + 1);
  }

  return {
    schema: "forge/flow-cost-report@1",
    runs: {
      integrate: integrate.length,
      refusal: refusal.length,
      timedShare: all.length > 0 ? timed.length / all.length : 1,
    },
    phases,
    unattributedShare: accountedWallMs + unattributedMs > 0 ? unattributedMs / (accountedWallMs + unattributedMs) : 0,
    refusals: [...refusalShapes.entries()]
      .map(([shape, count]) => ({ shape, count }))
      .sort((a, b) => b.count - a.count),
  };
}

function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

export async function runFlowCostReport(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<FlowCostReportData>> {
  const { workspaceRoot, logger, outputFormat } = context;
  const io: WorkspaceIO = resolveIo(context.io);
  await requireGit(io);

  const repoRoot = await topLevel(workspaceRoot, io);
  if (repoRoot === null) {
    throw new Error("flow.cost.report must run inside a git repository");
  }

  const untilMs = input.flags["until"] !== undefined ? Date.parse(String(input.flags["until"])) : Date.now();
  const days = input.flags["days"] !== undefined ? Number(input.flags["days"]) : 14;
  const sinceMs = input.flags["since"] !== undefined ? Date.parse(String(input.flags["since"])) : untilMs - days * DAY_MS;
  if (!Number.isFinite(sinceMs) || !Number.isFinite(untilMs) || sinceMs >= untilMs) {
    throw new Error("flow.cost.report: invalid window — use --days <n>, --since/--until ISO dates");
  }

  const common = await commonGitDir(io, repoRoot);
  const events = await readJournal(io, common);
  const projection = projectCost(events, sinceMs, untilMs);
  const data: FlowCostReportData = {
    ...projection,
    window: { since: new Date(sinceMs).toISOString(), until: new Date(untilMs).toISOString() },
    diagnostics: [],
  };

  if (outputFormat !== "json") {
    logger.info(`window: ${data.window.since.slice(0, 10)}..${data.window.until.slice(0, 10)} — ${data.runs.integrate} integrated, ${data.runs.refusal} refused (timed share ${(data.runs.timedShare * 100).toFixed(0)}%)`);
    logger.info("phases:");
    for (const row of data.phases.slice(0, 20)) {
      logger.info(`  ${row.phase.padEnd(42)} ${formatMs(row.totalMs).padStart(9)}  med ${formatMs(row.medianMs).padStart(7)}  p90 ${formatMs(row.p90Ms).padStart(7)}  ${(row.wallShare * 100).toFixed(1)}%`);
    }
    logger.info(`unattributed: ${(data.unattributedShare * 100).toFixed(1)}%`);
    if (data.refusals.length > 0) {
      logger.info("refusals:");
      for (const row of data.refusals.slice(0, 15)) {
        logger.info(`  ${String(row.count).padStart(4)}  ${row.shape}`);
      }
    }
  }

  return {
    data,
    exitCode: 0,
    summary: `[flow.cost.report] ${data.runs.integrate} integrated, ${data.runs.refusal} refused in window — ${data.phases.length} phase rows, ${data.refusals.length} refusal shapes`,
  };
}
