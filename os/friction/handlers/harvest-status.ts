/*
<MODULE_CONTRACT>
<purpose>friction.harvest.status command handler (RFC-0091) — fail-open metadata-only projection of harvest coverage over RFC-0050/0051 telemetry and local jot journals.</purpose>
<non-goals><item>No enforcement, writes, narrative export, or invented trigger identities.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0091: harvest coverage projection command</item></CHANGE_SUMMARY>
*/

import { ambientIo as fs } from "../../../src/utils/io.ts";
import type { ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../../../src/types.ts";
import type { TelemetryEvent } from "../../../src/telemetry/events.ts";
import { readTelemetryEvents, resolveTelemetryGitCommonDir, telemetryEventsDir } from "../../../src/telemetry/store.ts";
import { readJotJournals } from "../journal.ts";
import type { JotTriageLine } from "../journal.ts";

const TRIGGER_COMMANDS = new Set(["flow.integrate", "flow.close", "remediation.close"]);
export type HarvestVerdict = "covered" | "gaps" | "no-activity";

export interface HarvestStatusResult {
  command: "friction.harvest.status";
  status: "pass";
  window: { since: string; until: string };
  triggerEvents: number;
  triageLines: number;
  openJots: number;
  malformedJournalLines: number;
  schemaInvalidJournalLines: number;
  uncoveredTriggers: Array<{ invocationId: string; commandName: string; at: string; sessionId?: string }>;
  verdict: HarvestVerdict;
  degradation?: { reason: "telemetry-unavailable" | "telemetry-unreadable" | "no-trigger-events" };
  warnings: string[];
}

interface Trigger {
  invocationId: string;
  commandName: string;
  at: string;
  ms: number;
  sessionId?: string;
}

function flag(input: ForgeCommandInput, name: string): string | undefined {
  const value = input.flags[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function parseInstant(raw: string, endOfDate: boolean): number | undefined {
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const ms = Date.parse(`${raw}T00:00:00.000Z`);
    return Number.isFinite(ms) ? ms + (endOfDate ? 24 * 60 * 60 * 1000 - 1 : 0) : undefined;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : undefined;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function commandName(event: TelemetryEvent): string | undefined {
  const value = event.payload?.["commandName"];
  return typeof value === "string" ? value : undefined;
}

function isTrigger(event: TelemetryEvent): boolean {
  const name = commandName(event);
  return event.kind === "command" && event.phase === "finished" && event.outcome === "success" &&
    name !== undefined && TRIGGER_COMMANDS.has(name) && event.payload?.["dryRun"] !== true;
}

function receiptSessionCompatible(trigger: Trigger, receipt: JotTriageLine): boolean {
  return receipt.sessionId === undefined || trigger.sessionId === undefined || receipt.sessionId === trigger.sessionId;
}

/** Deterministic exact-first, then boundary/time fallback matching. One receipt covers at most one trigger. */
export function uncoverTriggers(triggers: Trigger[], receipts: JotTriageLine[]): Trigger[] {
  const uncovered = new Map(triggers.map((trigger) => [trigger.invocationId, trigger]));
  const remaining = [...receipts].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const receipt of remaining) {
    if (receipt.boundary !== "wave" && receipt.triggerInvocationId !== undefined && uncovered.has(receipt.triggerInvocationId)) {
      uncovered.delete(receipt.triggerInvocationId);
      (receipt as { __covered?: boolean }).__covered = true;
    }
  }
  for (const receipt of remaining) {
    if ((receipt as { __covered?: boolean }).__covered === true || receipt.boundary === "wave") continue;
    const candidates = [...uncovered.values()]
      .filter((trigger) => trigger.commandName === receipt.boundary && Date.parse(receipt.at) >= trigger.ms && receiptSessionCompatible(trigger, receipt))
      .sort((a, b) => a.ms - b.ms);
    const covered = candidates[0];
    if (covered !== undefined) uncovered.delete(covered.invocationId);
  }
  return [...uncovered.values()].sort((a, b) => a.ms - b.ms);
}

export async function runHarvestStatus(input: ForgeCommandInput, context: ForgeRuntimeContext): Promise<ForgeCommandResult<HarvestStatusResult>> {
  const io = context.io ?? fs;
  const now = new Date();
  const today = now.toISOString().slice(0, 10)!;
  const sinceRaw = flag(input, "since") ?? today;
  const untilRaw = flag(input, "until") ?? today;
  const sinceMs = parseInstant(sinceRaw, false);
  const untilMs = parseInstant(untilRaw, true);
  const warnings: string[] = [];
  if (sinceMs === undefined || untilMs === undefined || sinceMs > untilMs) {
    // Observability fails open: even an operator input error is reported as no-activity, never as a blocking command failure.
    warnings.push(`invalid harvest status window since=${sinceRaw} until=${untilRaw}; expected ISO date/datetime with since <= until`);
  }
  const effectiveSince = sinceMs ?? 0;
  const effectiveUntil = untilMs ?? now.getTime();
  const window = { since: iso(effectiveSince), until: iso(effectiveUntil) };

  const journal = await readJotJournals(context.workspaceRoot, io);
  for (const error of journal.errors) warnings.push(error);
  const receipts = journal.entries
    .map((entry) => entry.line)
    .filter((line): line is JotTriageLine => line.kind === "triage")
    .filter((line) => {
      const ms = Date.parse(line.at);
      return ms >= effectiveSince && ms <= effectiveUntil;
    });
  const processed = new Set(journal.entries.flatMap((entry) => entry.line.kind === "triage" ? entry.line.jotIds : []));
  const openJots = journal.entries.filter((entry) => entry.line.kind === "jot" && Date.parse(entry.line.at) <= effectiveUntil && !processed.has(entry.line.jotId)).length;

  const common = typeof io.exec === "function" ? await resolveTelemetryGitCommonDir(io, context.workspaceRoot, 1_000) : undefined;
  let degradation: HarvestStatusResult["degradation"];
  let triggers: Trigger[] = [];
  if (common === undefined) {
    degradation = { reason: "telemetry-unavailable" };
    warnings.push("telemetry unavailable: git common dir could not be resolved");
  } else if (!(await io.exists(telemetryEventsDir(common)))) {
    degradation = { reason: "telemetry-unavailable" };
    warnings.push("telemetry unavailable: event store is absent");
  } else {
    const telemetry = await readTelemetryEvents(io, common);
    if (telemetry.errors.length > 0) {
      degradation = { reason: "telemetry-unreadable" };
      warnings.push(...telemetry.errors);
    } else {
      triggers = telemetry.events.filter(isTrigger)
        .map((event) => ({
          invocationId: event.invocationId,
          commandName: commandName(event)!,
          at: event.at,
          ms: Date.parse(event.at),
          ...(event.sessionId === undefined ? {} : { sessionId: event.sessionId }),
        }))
        .filter((trigger) => trigger.ms >= effectiveSince && trigger.ms <= effectiveUntil)
        .sort((a, b) => a.ms - b.ms);
      if (triggers.length === 0) degradation = { reason: "no-trigger-events" };
    }
  }

  const uncovered = degradation === undefined ? uncoverTriggers(triggers, receipts) : [];
  let verdict: HarvestVerdict;
  if (degradation !== undefined) verdict = "no-activity";
  else if (uncovered.length > 0 || openJots > 0) verdict = "gaps";
  else verdict = "covered";
  if (verdict === "gaps") warnings.push(`harvest coverage gaps: ${uncovered.length} uncovered trigger(s), ${openJots} open jot(s)`);
  if (journal.malformedLines > 0 || journal.schemaInvalidLines > 0 || journal.truncatedTail) {
    warnings.push(`journal damage observed: malformed=${journal.malformedLines}, schemaInvalid=${journal.schemaInvalidLines}, truncatedTail=${journal.truncatedTail}`);
  }

  const data: HarvestStatusResult = {
    command: "friction.harvest.status",
    status: "pass",
    window,
    triggerEvents: triggers.length,
    triageLines: receipts.length,
    openJots,
    malformedJournalLines: journal.malformedLines,
    schemaInvalidJournalLines: journal.schemaInvalidLines,
    uncoveredTriggers: uncovered.map((trigger) => ({
      invocationId: trigger.invocationId,
      commandName: trigger.commandName,
      at: trigger.at,
      ...(trigger.sessionId === undefined ? {} : { sessionId: trigger.sessionId }),
    })),
    verdict,
    ...(degradation === undefined ? {} : { degradation }),
    warnings,
  };
  if (context.outputFormat === "pretty") context.logger.info(`  harvest coverage: ${verdict} (${triggers.length} trigger(s), ${receipts.length} receipt(s), ${openJots} open jot(s))`);
  return { data, summary: `friction.harvest.status: ${verdict} — ${triggers.length} trigger(s), ${receipts.length} receipt(s), ${openJots} open jot(s)`, exitCode: 0 };
}
