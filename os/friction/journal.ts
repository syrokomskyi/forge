/*
<MODULE_CONTRACT>
<purpose>forge/jot-journal@1 — the single schema, validation, append, and tolerant read authority for repository-local friction/insight capture journals under .agents/jots/ (RFC-0091).</purpose>
<non-goals>
  <item>No friction recognition or insight routing judgment — agents own content; this module owns transport validity.</item>
  <item>No telemetry export — narrative fields remain repository-local and never leave through status output.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0091: jot journal schema, validated append, and tolerant projection reader</item></CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";

import type { WorkspaceIO } from "../../src/types.ts";

export const JOT_JOURNAL_SCHEMA = "forge/jot-journal@1";
export const JOT_JOURNAL_ROOT = ".agents/jots";
export const JOT_WRITER_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const JOT_ID_PATTERN = /^J-[a-z0-9][a-z0-9-]{2,63}$/;
export const TELEMETRY_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,120}$/;
export const JOT_BOUNDARIES = ["flow.integrate", "flow.close", "remediation.close", "wave"] as const;
export const INSIGHT_ROUTES = ["memory", "agents-rule", "adr", "dna", "forge-pattern"] as const;
export const DROP_REASONS = ["noise", "duplicate", "not-preventable", "unclear"] as const;

const writerSchema = z.string().regex(JOT_WRITER_PATTERN);
const jotIdSchema = z.string().regex(JOT_ID_PATTERN);
const telemetryIdentifierSchema = z.string().regex(TELEMETRY_IDENTIFIER_PATTERN);
const atSchema = z.string().datetime();

const common = {
  schema: z.literal(JOT_JOURNAL_SCHEMA),
  at: atSchema,
  writer: writerSchema,
};

export const jotLineSchema = z.object({
  ...common,
  kind: z.literal("jot"),
  jotId: jotIdSchema,
  pain: z.string().min(1),
  ref: z.string().min(1).optional(),
  wave: z.string().min(1).optional(),
}).strict();

const frictionOutcomeSchema = z.object({
  type: z.literal("friction"),
  id: z.string().regex(/^F-\d{4}$/),
}).strict();
const insightOutcomeSchema = z.object({
  type: z.literal("insight"),
  route: z.enum(INSIGHT_ROUTES),
}).strict();
const droppedOutcomeSchema = z.object({
  type: z.literal("dropped"),
  reason: z.enum(DROP_REASONS),
}).strict();
export const triageOutcomeSchema = z.discriminatedUnion("type", [
  frictionOutcomeSchema,
  insightOutcomeSchema,
  droppedOutcomeSchema,
]);

export const triageLineSchema = z.object({
  ...common,
  kind: z.literal("triage"),
  boundary: z.enum(JOT_BOUNDARIES),
  sessionId: telemetryIdentifierSchema.optional(),
  triggerInvocationId: telemetryIdentifierSchema.optional(),
  jotsProcessed: z.number().int().min(0),
  jotIds: z.array(jotIdSchema),
  outcomes: z.array(triageOutcomeSchema),
}).strict().superRefine((line, context) => {
  if (line.jotsProcessed !== line.jotIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["jotsProcessed"], message: "jotsProcessed must equal jotIds.length" });
  }
  if (new Set(line.jotIds).size !== line.jotIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["jotIds"], message: "jotIds must not contain duplicates" });
  }
});

export const jotJournalLineSchema = z.union([jotLineSchema, triageLineSchema]);
export type JotPainLine = z.infer<typeof jotLineSchema>;
export type JotTriageLine = z.infer<typeof triageLineSchema>;
export type JotLine = JotPainLine | JotTriageLine;
export type TriageOutcome = z.infer<typeof triageOutcomeSchema>;

export interface JournalValidationIssue {
  path: string;
  message: string;
}

export interface JournalValidationResult {
  line?: JotLine;
  issues: JournalValidationIssue[];
}

function zodIssues(error: z.ZodError): JournalValidationIssue[] {
  return error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
}

/** Validate one candidate line. Unknown kinds get an explicit diagnostic naming the offending kind (RFC-0091 AC-8). */
export function validateJotJournalLine(value: unknown): JournalValidationResult {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const kind = (value as { kind?: unknown }).kind;
    if (kind !== undefined && kind !== "jot" && kind !== "triage") {
      return { issues: [{ path: "kind", message: `kind "${String(kind)}" is outside the closed vocabulary jot|triage` }] };
    }
  }
  const parsed = jotJournalLineSchema.safeParse(value);
  if (parsed.success) return { line: parsed.data as JotLine, issues: [] };
  return { issues: zodIssues(parsed.error) };
}

export function journalFilePath(root: string, writer: string): string {
  return join(root, JOT_JOURNAL_ROOT, `${writer}.ndjson`);
}

/** Append one newline-terminated line after validation. Invalid candidates refuse before any write. */
export async function appendJotJournalLine(
  root: string,
  candidate: unknown,
  io: WorkspaceIO,
): Promise<{ file: string; line: JotLine }> {
  const validated = validateJotJournalLine(candidate);
  if (validated.line === undefined) {
    throw new Error(`invalid jot journal line: ${validated.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`);
  }
  const file = journalFilePath(root, validated.line.writer);
  await io.mkdir(join(root, JOT_JOURNAL_ROOT));
  await io.appendFile(file, `${JSON.stringify(validated.line)}\n`);
  return { file, line: validated.line };
}

export interface JournalEntry {
  file: string;
  writer: string;
  lineNumber: number;
  line: JotLine;
}

export interface JournalReadResult {
  entries: JournalEntry[];
  malformedLines: number;
  schemaInvalidLines: number;
  truncatedTail: boolean;
  issues: Array<JournalValidationIssue & { file: string; lineNumber: number }>;
  errors: string[];
}

/** Tolerant repository-local projection reader. Narrative remains in the parsed line object for local triage, but callers measuring coverage must not emit it. */
export async function readJotJournals(root: string, io: WorkspaceIO): Promise<JournalReadResult> {
  const result: JournalReadResult = { entries: [], malformedLines: 0, schemaInvalidLines: 0, truncatedTail: false, issues: [], errors: [] };
  const dir = join(root, JOT_JOURNAL_ROOT);
  let names: string[] = [];
  try {
    names = (await io.readdir(dir))
      .filter((entry) => entry.isFile && entry.name.endsWith(".ndjson"))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.errors.push(`jot journal dir unreadable: ${error instanceof Error ? error.message : String(error)}`);
    return result;
  }
  for (const name of names) {
    const writer = name.slice(0, -".ndjson".length);
    const file = join(dir, name);
    let text: string;
    try {
      text = await io.readFile(file);
    } catch (error) {
      result.errors.push(`${name}: unreadable jot journal file: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const newlineTerminated = text.endsWith("\n");
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    for (let index = 0; index < lines.length; index++) {
      const raw = lines[index]!;
      const lineNumber = index + 1;
      // Every unterminated tail is crash residue, even when the bytes happen
      // to be JSON-parseable: completeness is defined by the newline frame.
      if (index === lines.length - 1 && !newlineTerminated && raw.trim() !== "") {
        result.truncatedTail = true;
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        result.malformedLines++;
        continue;
      }
      const validated = validateJotJournalLine(parsed);
      if (validated.line === undefined) {
        result.schemaInvalidLines++;
        for (const issue of validated.issues) result.issues.push({ ...issue, file: name, lineNumber });
        continue;
      }
      if (validated.line.writer !== writer) {
        result.schemaInvalidLines++;
        result.issues.push({ path: "writer", message: `writer "${validated.line.writer}" does not match journal file "${name}"`, file: name, lineNumber });
        continue;
      }
      result.entries.push({ file: name, writer, lineNumber, line: validated.line });
    }
  }
  return result;
}

/** Resolve explicit/environment writer identity, with a flow-session branch fallback. Direct fixed branches deliberately do not invent identity. */
export async function resolveJotWriter(root: string, explicit: string | undefined, io: WorkspaceIO): Promise<string | undefined> {
  const candidate = explicit ?? process.env["FORGE_JOT_WRITER"];
  if (candidate !== undefined) return JOT_WRITER_PATTERN.test(candidate) ? candidate : undefined;
  if (typeof io.exec !== "function") return undefined;
  try {
    const branch = await io.exec("git", ["branch", "--show-current"], { cwd: root, timeoutMs: 500 });
    const name = branch.exitCode === 0 ? branch.stdout.trim() : "";
    if (!/^auto\/session-[0-9]{6}-[0-9]{2}-[a-z0-9][a-z0-9-]{2,47}$/.test(name)) return undefined;
    const sanitized = name.replaceAll("/", "-").replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
    if (JOT_WRITER_PATTERN.test(sanitized)) return sanitized;
    // Bound valid long flow-session branch derivations deterministically. The
    // digest suffix keeps collisions improbable without inventing identity.
    const digest = createHash("sha256").update(sanitized).digest("hex").slice(0, 8);
    const bounded = `${sanitized.slice(0, 54).replace(/-+$/g, "")}-${digest}`;
    return JOT_WRITER_PATTERN.test(bounded) ? bounded : undefined;
  } catch {
    return undefined;
  }
}
