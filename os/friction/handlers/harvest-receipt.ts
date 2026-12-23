/*
<MODULE_CONTRACT>
<purpose>friction.harvest.receipt command handler (RFC-0091) — validated transport for exactly one triage receipt binding processed jot ids to outcomes.</purpose>
<non-goals><item>No triage judgment and no friction-registry mutation — the harvest skill performs content work before invoking this transport writer.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0091: validated harvest receipt writer command</item></CHANGE_SUMMARY>
*/

import { ambientIo as fs } from "../../../src/utils/io.ts";
import type { Diagnostic, ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../../../src/types.ts";
import { appendJotJournalLine, DROP_REASONS, INSIGHT_ROUTES, JOT_BOUNDARIES, JOT_JOURNAL_SCHEMA, journalFilePath, resolveJotWriter, validateJotJournalLine } from "../journal.ts";
import type { TriageOutcome } from "../journal.ts";

export interface HarvestReceiptResult {
  command: "friction.harvest.receipt";
  status: "pass" | "fail";
  writer: string | null;
  file: string | null;
  boundary: string | null;
  jotsProcessed: number;
  outcomes: number;
  dryRun?: true;
  errors: Diagnostic[];
}

function flag(input: ForgeCommandInput, name: string): string | undefined {
  const value = input.flags[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}
function flagList(input: ForgeCommandInput, name: string): string[] {
  const value = input.flags[name];
  if (Array.isArray(value)) return value.map(String).filter((item) => item.trim() !== "");
  return typeof value === "string" && value.trim() !== "" ? [value.trim()] : [];
}
function refuse(ruleId: string, message: string): ForgeCommandResult<HarvestReceiptResult> {
  return {
    data: { command: "friction.harvest.receipt", status: "fail", writer: null, file: null, boundary: null, jotsProcessed: 0, outcomes: 0, errors: [{ ruleId, severity: "error", message }] },
    summary: `friction.harvest.receipt refused: ${ruleId} ${message}`,
    exitCode: 1,
  };
}

function parseOutcome(raw: string): TriageOutcome | undefined {
  const [type, value] = raw.split(":", 2);
  if (type === "friction" && /^F-\d{4}$/.test(value ?? "")) return { type: "friction", id: value! };
  if (type === "insight" && (INSIGHT_ROUTES as readonly string[]).includes(value ?? "")) return { type: "insight", route: value as TriageOutcome extends { route: infer R } ? R : never };
  if (type === "dropped" && (DROP_REASONS as readonly string[]).includes(value ?? "")) return { type: "dropped", reason: value as "noise" | "duplicate" | "not-preventable" | "unclear" };
  return undefined;
}

export async function runHarvestReceipt(input: ForgeCommandInput, context: ForgeRuntimeContext): Promise<ForgeCommandResult<HarvestReceiptResult>> {
  const io = context.io ?? fs;
  const dryRun = context.dryRun || input.flags["dry-run"] === true;
  const writer = await resolveJotWriter(context.workspaceRoot, flag(input, "writer"), io);
  if (writer === undefined) return refuse("FRICTION-RECEIPT-01", "a valid lower-kebab writer is required — pass --writer or set FORGE_JOT_WRITER");
  const boundary = flag(input, "boundary");
  if (boundary === undefined || !(JOT_BOUNDARIES as readonly string[]).includes(boundary)) {
    return refuse("FRICTION-RECEIPT-02", `--boundary is required and must be one of ${JOT_BOUNDARIES.join("|")}`);
  }
  const outcomes: TriageOutcome[] = [];
  for (const raw of flagList(input, "outcome")) {
    const parsed = parseOutcome(raw);
    if (parsed === undefined) return refuse("FRICTION-RECEIPT-03", `invalid --outcome "${raw}" — expected friction:F-NNNN, insight:<route>, or dropped:<reason>`);
    outcomes.push(parsed);
  }
  const jotIds = [...new Set(flagList(input, "jot-id"))];
  const candidate = {
    schema: JOT_JOURNAL_SCHEMA,
    kind: "triage" as const,
    at: flag(input, "at") ?? new Date().toISOString(),
    writer,
    boundary: boundary as (typeof JOT_BOUNDARIES)[number],
    ...(flag(input, "session-id") === undefined ? {} : { sessionId: flag(input, "session-id") }),
    ...(flag(input, "trigger-invocation-id") === undefined ? {} : { triggerInvocationId: flag(input, "trigger-invocation-id") }),
    jotsProcessed: jotIds.length,
    jotIds,
    outcomes,
  };
  const validated = validateJotJournalLine(candidate);
  if (validated.line === undefined) {
    return refuse("FRICTION-RECEIPT-04", `invalid triage receipt: ${validated.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`);
  }
  if (!dryRun) {
    try {
      await appendJotJournalLine(context.workspaceRoot, candidate, io);
    } catch (error) {
      return refuse("FRICTION-RECEIPT-05", error instanceof Error ? error.message : String(error));
    }
  }
  const file = journalFilePath(context.workspaceRoot, writer);
  const data: HarvestReceiptResult = {
    command: "friction.harvest.receipt",
    status: "pass",
    writer,
    file,
    boundary,
    jotsProcessed: jotIds.length,
    outcomes: outcomes.length,
    ...(dryRun ? { dryRun: true as const } : {}),
    errors: [],
  };
  if (context.outputFormat === "pretty") context.logger.info(`  ${dryRun ? "Would append" : "Appended"} triage receipt (${jotIds.length} jot(s), ${outcomes.length} outcome(s)) → ${file}`);
  return { data, summary: `friction.harvest.receipt: ${dryRun ? "would append" : "appended"} ${boundary} receipt for ${writer}`, exitCode: 0 };
}
