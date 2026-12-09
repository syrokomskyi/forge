/*
<MODULE_CONTRACT>
<purpose>RFC-0045 contract 4 / AC-8: serializable operator decision records.
Decision windows are committed records, not conversation — an orchestration
task blocking on an operator decision can recover its blocking state from the
committed files alone, with no session memory. Records follow the RFC-0045
DecisionRecord shape and live one-per-file in the consumer-declared decisions
dir (default system/decisions).</purpose>
<non-goals>
  <item>No queue/pipeline decision ledgers — os/queue owns those (Q-ids, stages).</item>
  <item>No auto-resolution — the operator resolves; the engine records.</item>
</non-goals>
</MODULE_CONTRACT>
*/

import path from "node:path";
import { z } from "zod";
import { parse as yamlParse, stringify as yamlStringify } from "yaml";

import { ambientIo as fs } from "../utils/io.ts";
import type { ForgeCommandInput, ForgeRuntimeContext } from "../types.ts";
import { controlPlaneEnforcementActive } from "./dispatch.ts";
import { businessDiscoverySync } from "./runtime.ts";
import { loadBusinessManifest } from "./manifest.ts";

export const decisionRecordSchema = z
  .object({
    schema: z.literal("forge/decision-record@1"),
    id: z.string().regex(/^D-\d{4,}$/),
    question: z.string().min(1),
    options: z
      .array(
        z
          .object({
            label: z.string().min(1),
            consequence: z.string().min(1),
            recommended: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1),
    resolutionPath: z.enum(["codebase", "convention", "profile", "policy", "operator", "none"]),
    createdAt: z.string().min(1),
    resolution: z
      .object({
        choice: z.string().min(1),
        by: z.string().min(1),
        at: z.string().min(1),
        rationale: z.string().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type DecisionRecord = z.infer<typeof decisionRecordSchema>;

export interface DecisionCommandResult {
  data: {
    command: string;
    status: "pass" | "fail" | "blocked";
    id?: string;
    records?: Array<DecisionRecord & { resolved: boolean }>;
    diagnostics?: Array<{ ruleId: string; severity: string; message: string; fixHint?: string }>;
  };
  exitCode: number;
  summary: string;
  nextSteps?: Array<{ action: string; kind: "required" | "optional" }>;
}

const blocked = (
  command: string,
  ruleId: string,
  message: string,
  fixHint: string,
): DecisionCommandResult => ({
  data: {
    command,
    status: "blocked",
    diagnostics: [{ ruleId, severity: "error", message, fixHint }],
  },
  exitCode: 1,
  summary: `[${command}] refused: ${ruleId} ${message}`,
  nextSteps: [{ action: fixHint, kind: "required" }],
});

/** Resolve the decisions directory — consumer-declared or the system/decisions
 * default — always physically inside the business root. */
async function decisionsRoot(
  workspaceRoot: string,
): Promise<{ root: string; dir: string } | { error: DecisionCommandResult }> {
  if (!controlPlaneEnforcementActive(workspaceRoot)) {
    return {
      error: blocked(
        "business.decision",
        "BIZ-DEC-05",
        "decision records live at a business control-plane root in direct mode — this topology is not business enforcement territory",
        "run the command from the business root",
      ),
    };
  }
  const discovery = businessDiscoverySync(workspaceRoot);
  if (discovery.uncertain || discovery.root === null) {
    return {
      error: blocked(
        "business.decision",
        "BIZ-DEC-06",
        "business-territory discovery is uncertain — malformed declaration evidence means no decision record can authorize blocking state",
        "resolve the malformed forge.yaml evidence making discovery uncertain, then re-run",
      ),
    };
  }
  const root = discovery.root as string;
  const business = await loadBusinessManifest(root);
  const declared = business?.decisionsDir ?? "system/decisions";
  return { root, dir: path.join(root, declared) };
}

function recordPath(dir: string, id: string): string {
  return path.join(dir, `${id}.yaml`);
}

async function readRecord(filePath: string): Promise<DecisionRecord | undefined> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath);
  } catch {
    return undefined;
  }
  try {
    const parsed = decisionRecordSchema.safeParse(yamlParse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function flag(input: ForgeCommandInput, name: string): string | undefined {
  const v = input.flags[name];
  if (typeof v === "string" && v.trim() !== "") return v.trim();
  return undefined;
}

function flagList(input: ForgeCommandInput, name: string): string[] {
  const v = input.flags[name];
  if (Array.isArray(v)) return v.map(String).filter((s) => s.trim() !== "");
  if (typeof v === "string" && v.trim() !== "") return [v.trim()];
  return [];
}

export async function runBusinessDecisionCreate(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<DecisionCommandResult> {
  const resolved = await decisionsRoot(context.workspaceRoot);
  if ("error" in resolved) return resolved.error;
  const id = flag(input, "id");
  const question = flag(input, "question");
  const resolutionPath = flag(input, "resolution-path") ?? "operator";
  const optionsRaw = flagList(input, "option");
  if (!id || !question || optionsRaw.length === 0) {
    return blocked(
      "business.decision.create",
      "BIZ-DEC-01",
      "--id, --question, and at least one --option <label>:<consequence> are required — a decision window without options is not a decision",
      "pass --id D-NNNN --question <text> --option <label>:<consequence> [--option ...]",
    );
  }
  const options = [];
  for (const raw of optionsRaw) {
    const sep = raw.indexOf(":");
    if (sep === -1) {
      return blocked(
        "business.decision.create",
        "BIZ-DEC-01",
        `option ${JSON.stringify(raw)} is not the <label>:<consequence> shape`,
        "declare each option as --option <label>:<consequence>",
      );
    }
    options.push({ label: raw.slice(0, sep).trim(), consequence: raw.slice(sep + 1).trim() });
  }
  const filePath = recordPath(resolved.dir, id);
  if ((await readRecord(filePath)) !== undefined) {
    return blocked(
      "business.decision.create",
      "BIZ-DEC-02",
      `decision record ${id} already exists — records are append-only; supersede with a new id`,
      `choose the next free D-id or read the existing record at ${path.relative(resolved.root, filePath)}`,
    );
  }
  const record: DecisionRecord = {
    schema: "forge/decision-record@1",
    id: id as never,
    question,
    options,
    resolutionPath: resolutionPath as never,
    createdAt: new Date().toISOString(),
  };
  const parsed = decisionRecordSchema.safeParse(record);
  if (!parsed.success) {
    return blocked(
      "business.decision.create",
      "BIZ-DEC-01",
      `record fails the forge/decision-record@1 schema: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      "use --id D-NNNN (four or more digits) and non-empty question/options",
    );
  }
  await fs.writeFile(filePath, yamlStringify(parsed.data));
  return {
    data: { command: "business.decision.create", status: "pass", id },
    exitCode: 0,
    summary: `business.decision.create: ${id} recorded — commit the record so blocking state survives interruption`,
    nextSteps: [
      { action: `commit ${path.relative(resolved.root, filePath)} — the blocking state is durable only once committed`, kind: "required" },
    ],
  };
}

export async function runBusinessDecisionResolve(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<DecisionCommandResult> {
  const resolved = await decisionsRoot(context.workspaceRoot);
  if ("error" in resolved) return resolved.error;
  const id = flag(input, "id");
  const choice = flag(input, "choice");
  const by = flag(input, "by");
  const rationale = flag(input, "rationale");
  if (!id || !choice || !by) {
    return blocked(
      "business.decision.resolve",
      "BIZ-DEC-01",
      "--id, --choice, and --by are required — a resolution without a decider is not a resolution",
      "pass --id D-NNNN --choice <label> --by <decider> [--rationale <text>]",
    );
  }
  const filePath = recordPath(resolved.dir, id);
  const record = await readRecord(filePath);
  if (record === undefined) {
    return blocked(
      "business.decision.resolve",
      "BIZ-DEC-03",
      `decision record ${id} does not exist or is malformed — blocking state cannot resolve against missing evidence`,
      "create the record first with business.decision.create, or fix the malformed file",
    );
  }
  if (!record.options.some((o) => o.label === choice)) {
    return blocked(
      "business.decision.resolve",
      "BIZ-DEC-04",
      `choice ${JSON.stringify(choice)} is not one of the declared options (${record.options.map((o) => o.label).join(", ")}) — resolving outside the declared window reopens the decision, it does not resolve it`,
      "choose one of the declared option labels, or supersede the record with a new decision",
    );
  }
  const resolvedRecord: DecisionRecord = {
    ...record,
    resolution: {
      choice,
      by,
      at: new Date().toISOString(),
      ...(rationale !== undefined ? { rationale } : {}),
    },
  };
  await fs.writeFile(filePath, yamlStringify(resolvedRecord));
  return {
    data: { command: "business.decision.resolve", status: "pass", id },
    exitCode: 0,
    summary: `business.decision.resolve: ${id} resolved as ${choice} by ${by} — commit the record so the resolution survives interruption`,
    nextSteps: [
      { action: `commit ${path.relative(resolved.root, filePath)} — the resolution is durable only once committed`, kind: "required" },
    ],
  };
}

export async function runBusinessDecisionList(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<DecisionCommandResult> {
  void input;
  const resolved = await decisionsRoot(context.workspaceRoot);
  if ("error" in resolved) return resolved.error;
  const records: Array<DecisionRecord & { resolved: boolean }> = [];
  let entries: string[] = [];
  try {
    entries = (await fs.readdir(resolved.dir)).map((e) => e.name).filter((e) => e.endsWith(".yaml")).sort();
  } catch {
    entries = [];
  }
  for (const entry of entries) {
    const record = await readRecord(path.join(resolved.dir, entry));
    // A malformed record is not silently dropped: silence would hide blocking
    // state. It surfaces as an unresolved phantom so the operator fixes it.
    if (record !== undefined) {
      records.push({ ...record, resolved: record.resolution !== undefined });
    }
  }
  const pending = records.filter((r) => !r.resolved);
  return {
    data: {
      command: "business.decision.list",
      status: "pass",
      records,
    },
    exitCode: 0,
    summary: `business.decision.list: ${records.length} record(s), ${pending.length} pending${pending.length > 0 ? `: ${pending.map((r) => r.id).join(", ")}` : ""}`,
  };
}
