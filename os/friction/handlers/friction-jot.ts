/*
<MODULE_CONTRACT>
<purpose>friction.jot command handler (RFC-0091) — ergonomic validated transport for one pain jot into .agents/jots/&lt;writer&gt;.ndjson.</purpose>
<non-goals><item>No friction recognition or content generation — the agent authors pain/ref/wave; this command validates and appends transport only.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0091: validated jot writer command</item></CHANGE_SUMMARY>
*/

import { randomUUID } from "node:crypto";

import { ambientIo as fs } from "../../../src/utils/io.ts";
import type { Diagnostic, ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../../../src/types.ts";
import { appendJotJournalLine, JOT_JOURNAL_SCHEMA, journalFilePath, resolveJotWriter } from "../journal.ts";

export interface FrictionJotResult {
  command: "friction.jot";
  status: "pass" | "fail";
  writer: string | null;
  jotId: string | null;
  file: string | null;
  dryRun?: true;
  errors: Diagnostic[];
}

function flag(input: ForgeCommandInput, name: string): string | undefined {
  const value = input.flags[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function refuse(ruleId: string, message: string): ForgeCommandResult<FrictionJotResult> {
  return {
    data: { command: "friction.jot", status: "fail", writer: null, jotId: null, file: null, errors: [{ ruleId, severity: "error", message }] },
    summary: `friction.jot refused: ${ruleId} ${message}`,
    exitCode: 1,
  };
}

function newJotId(): string {
  return `J-${Date.now().toString(36)}-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
}

export async function runFrictionJot(input: ForgeCommandInput, context: ForgeRuntimeContext): Promise<ForgeCommandResult<FrictionJotResult>> {
  const io = context.io ?? fs;
  const dryRun = context.dryRun || input.flags["dry-run"] === true;
  const writer = await resolveJotWriter(context.workspaceRoot, flag(input, "writer"), io);
  if (writer === undefined) {
    return refuse("FRICTION-JOT-01", "a valid lower-kebab writer is required — pass --writer or set FORGE_JOT_WRITER (direct mode has no safe implicit identity)");
  }
  const pain = flag(input, "pain");
  if (pain === undefined) return refuse("FRICTION-JOT-02", "--pain <one sentence> is required — jot the friction in the moment, then continue");
  const jotId = flag(input, "jot-id") ?? newJotId();
  const at = flag(input, "at") ?? new Date().toISOString();
  const candidate = {
    schema: JOT_JOURNAL_SCHEMA,
    kind: "jot" as const,
    jotId,
    at,
    writer,
    pain,
    ...(flag(input, "ref") === undefined ? {} : { ref: flag(input, "ref") }),
    ...(flag(input, "wave") === undefined ? {} : { wave: flag(input, "wave") }),
  };
  const file = journalFilePath(context.workspaceRoot, writer);
  if (!dryRun) {
    try {
      await appendJotJournalLine(context.workspaceRoot, candidate, io);
    } catch (error) {
      return refuse("FRICTION-JOT-03", error instanceof Error ? error.message : String(error));
    }
  } else {
    const { validateJotJournalLine } = await import("../journal.ts");
    const validated = validateJotJournalLine(candidate);
    if (validated.line === undefined) {
      return refuse("FRICTION-JOT-03", `invalid jot journal line: ${validated.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`);
    }
  }
  const data: FrictionJotResult = {
    command: "friction.jot",
    status: "pass",
    writer,
    jotId,
    file,
    ...(dryRun ? { dryRun: true as const } : {}),
    errors: [],
  };
  if (context.outputFormat === "pretty") context.logger.info(`  ${dryRun ? "Would jot" : "Jotted"} ${jotId} → ${file}`);
  return { data, summary: `friction.jot: ${dryRun ? "would append" : "appended"} ${jotId} for ${writer}`, exitCode: 0 };
}
