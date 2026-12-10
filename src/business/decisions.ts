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
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import path from "node:path";
import { z } from "zod";
import { parse as yamlParse, stringify as yamlStringify } from "yaml";

import { ambientIo as fs } from "../utils/io.ts";
import type { ForgeCommandInput, ForgeRuntimeContext } from "../types.ts";
import { controlPlaneEnforcementActive } from "./dispatch.ts";
import { resolveContainedPhysicalPath } from "./document-rulebook.ts";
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
    createdAt: z.string().datetime(),
    resolution: z
      .object({
        choice: z.string().min(1),
        by: z.string().min(1),
        at: z.string().datetime(),
        rationale: z.string().optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((record, ctx) => {
    // A stored resolution outside the declared options is not a resolution of
    // THIS decision — reading it as one would certify a different question.
    if (
      record.resolution !== undefined &&
      !record.options.some((o) => o.label === record.resolution?.choice)
    ) {
      ctx.addIssue({
        code: "custom",
        message: `resolution choice ${JSON.stringify(record.resolution.choice)} is not one of the declared options`,
      });
    }
    // Duplicate option labels make resolution ambiguous — the choice is by
    // label alone, so a repeated label can never identify one decision.
    const labels = record.options.map((o) => o.label);
    if (new Set(labels).size !== labels.length) {
      ctx.addIssue({
        code: "custom",
        message: "duplicate option labels — a resolution by label cannot identify one unambiguous choice",
      });
    }
  });
export type DecisionRecord = z.infer<typeof decisionRecordSchema>;

/** Recovery output is a discriminated union: clean records narrow to the
 * schema shape, while phantoms carry only what is honestly known — the
 * filename identity and the fact that the entry is uninterpretable. Callers
 * can narrow on `phantom` instead of trusting schema-shaped lies. */
export type ListedDecisionRecord =
  | (DecisionRecord & { resolved: boolean; phantom?: false })
  | {
      phantom: true;
      id: string;
      entry: string;
      resolved: false;
    };

export interface DecisionCommandResult {
  data: {
    command: string;
    status: "pass" | "fail" | "blocked";
    id?: string;
    records?: ListedDecisionRecord[];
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
  // Physical containment, not just lexical: a symlinked decisions dir inside
  // the root must not carry blocking-state writes outside the root's authority.
  // resolveContainedPhysicalPath alone is insufficient for a target that does
  // not exist yet — realpath fails and the lexical join is trusted. So the
  // nearest EXISTING ancestor is what must prove containment: if `system` is
  // a symlink out of the root and system/decisions is yet to be created, the
  // escape is still caught here.
  try {
    const { realpathSync, lstatSync } = await import("node:fs");
    const physicalRoot = realpathSync(root);
    const joined = path.join(root, declared);
    // The proof anchor is the deepest ancestor whose realpath RESOLVES —
    // keyed on resolvability, not existence, because existsSync follows
    // symlinks and reads a dangling symlink as absent. Components below the
    // anchor are then audited: anything that lstat sees but realpath cannot
    // resolve is a dangling symlink, and authority through it is unprovable.
    const skipped: string[] = [];
    let ancestor = joined;
    let physicalAncestor: string | null = null;
    for (;;) {
      try {
        physicalAncestor = realpathSync(ancestor);
        break;
      } catch {
        skipped.push(ancestor);
        const parent = path.dirname(ancestor);
        if (parent === ancestor) throw new Error("no resolvable ancestor");
        ancestor = parent;
      }
    }
    const rel = path.relative(physicalRoot, physicalAncestor as string);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error("ancestor escapes root");
    }
    for (const component of skipped) {
      try {
        lstatSync(component);
        // lstat sees it but realpath cannot resolve it: a dangling symlink.
        throw new Error("dangling symlink component — authority unprovable");
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
          // Truly absent — a future creation inside the proven anchor.
          continue;
        }
        // The dangling-symlink throw above reaches here with no code — and
        // any REAL lstat failure (EACCES, EIO) means the component cannot be
        // inspected at all. Both are unprovable authority, never absence.
        throw error;
      }
    }
    return { root, dir: resolveContainedPhysicalPath(root, declared) };
  } catch (error) {
    // Fail-closed either way, but the diagnostic must not misdirect recovery:
    // a symlink escape and an inspection failure (EACCES/EIO) have different
    // remediations, and calling everything an escape sends the operator
    // hunting symlinks that do not exist.
    const cause = (error as Error)?.message ?? "unknown";
    const isEscape = cause.includes("escapes root") || cause.includes("dangling symlink");
    return {
      error: blocked(
        "business.decision",
        "BIZ-DEC-11",
        isEscape
          ? `declared decisionsDir ${JSON.stringify(declared)} escapes the business root through a symlink — declared authority is root-contained`
          : `declared decisionsDir ${JSON.stringify(declared)} cannot prove physical containment: ${cause} — unverifiable authority refuses fail-closed`,
        isEscape
          ? "redeclare business.decisionsDir to a path physically inside the business root"
          : "restore inspectability of the decisions path components, then re-run",
      ),
    };
  }
}

const DECISION_ID_SHAPE = /^D-\d{4,}$/;

function recordPath(dir: string, id: string): string {
  // The id is path-bearing input: it is validated before every use, so this
  // join can never escape the decisions directory.
  if (!DECISION_ID_SHAPE.test(id)) {
    throw new Error(`decision id ${JSON.stringify(id)} is not the D-NNNN shape — refusing path construction`);
  }
  return path.join(dir, `${id}.yaml`);
}

type RecordRead =
  | { kind: "absent" }
  | { kind: "malformed" }
  | { kind: "ok"; record: DecisionRecord };

/** Three-state read: absence and malformedness are different evidence — a
 * malformed record is blocking state that cannot be interpreted, never a
 * writable empty slot. */
async function readRecord(io: typeof fs, filePath: string): Promise<RecordRead> {
  // A record must be a regular file — never a symlink. Recovery semantics are
  // "committed content alone": a committed symlink can point at state outside
  // the commit's authority, and reading through it would certify foreign
  // content as recovered blocking state. realpath comparison is the test —
  // for a regular file, realpath(file) is exactly realpath(dir)/name.
  try {
    const physical = await io.realpath(filePath);
    const parentPhysical = await io.realpath(path.dirname(filePath));
    if (physical !== path.join(parentPhysical, path.basename(filePath))) {
      return { kind: "malformed" };
    }
  } catch {
    // realpath failure precedes the same failure in the read below — let the
    // read classify absence vs malformed uniformly.
  }
  let raw: string;
  try {
    raw = await io.readFile(filePath);
  } catch (error) {
    // Only ENOENT is absence. EACCES/EISDIR/EIO and friends mean evidence
    // EXISTS but cannot be interpreted — treating it as absent would hide
    // blocking state behind a clean-looking recovery report.
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { kind: "absent" };
    return { kind: "malformed" };
  }
  try {
    const parsed = decisionRecordSchema.safeParse(yamlParse(raw));
    return parsed.success ? { kind: "ok", record: parsed.data } : { kind: "malformed" };
  } catch {
    return { kind: "malformed" };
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
  // Host-provided io wins — kernel invocations must flow through the
  // recording adapter, never bypass it onto the ambient filesystem.
  const io = context.io ?? fs;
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
  if (id !== undefined && !DECISION_ID_SHAPE.test(id)) {
    return blocked(
      "business.decision.create",
      "BIZ-DEC-01",
      `decision id ${JSON.stringify(id)} does not match D-NNNN (four or more digits) — the id is path-bearing input and never reaches path construction`,
      "pass --id D-NNNN",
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
  const labels = options.map((o) => o.label);
  if (new Set(labels).size !== labels.length) {
    return blocked(
      "business.decision.create",
      "BIZ-DEC-14",
      "duplicate option labels — resolution is by label alone, so a repeated label cannot identify one unambiguous choice",
      "give every option a distinct label",
    );
  }
  const filePath = recordPath(resolved.dir, id);
  const existing = await readRecord(io, filePath);
  if (existing.kind === "malformed") {
    return blocked(
      "business.decision.create",
      "BIZ-DEC-07",
      `decision record ${id} exists but is malformed — uninterpretable blocking state is never overwritten silently`,
      `inspect ${path.relative(resolved.root, filePath)}: repair it to the forge/decision-record@1 shape or remove it deliberately`,
    );
  }
  if (existing.kind === "ok") {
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
  try {
    // Exclusive write: a concurrent create of the same id fails rather than
    // silently winning the last write — blocking state must never fork.
    await io.writeFileExclusive(filePath, yamlStringify(parsed.data));
  } catch (error) {
    if (isExclusiveRefusal(error)) {
      return blocked(
        "business.decision.create",
        "BIZ-DEC-02",
        `decision record ${id} already exists (exclusive write refused) — records are append-only`,
        "choose the next free D-id",
      );
    }
    // Permission, space, and I/O failures are not duplicates — misreporting
    // them as "already exists" would send the operator hunting phantom ids.
    return blocked(
      "business.decision.create",
      "BIZ-DEC-13",
      `decision record ${id} could not be written: ${(error as Error).message}`,
      "restore write access to the decisions directory and retry",
    );
  }
  return {
    data: { command: "business.decision.create", status: "pass", id },
    exitCode: 0,
    summary: `business.decision.create: ${id} recorded — commit the record so blocking state survives interruption`,
    nextSteps: [
      { action: `commit ${path.relative(resolved.root, filePath)} — the blocking state is durable only once committed`, kind: "required" },
    ],
  };
}

/** Serializable resolution needs a real mutex: writeFileExclusive refuses
 * overwrites by design, but resolution IS an overwrite — so check+write must
 * be serialized instead. mkdir is the atomic primitive: creation fails with
 * EEXIST when the lock is held. A held lock is never broken automatically —
 * breaking is a remove-then-create sequence that cannot serialize against a
 * competing breaker — so a crashed resolver's lock awaits manual removal. */
type LockAcquisition =
  | { kind: "acquired"; release: () => Promise<void> }
  | { kind: "held" }
  | { kind: "error"; message: string };

/** The exclusive-write adapter signals refusal by message, not by EEXIST
 * code — the atomic link fails with EEXIST internally, but the rethrown
 * error is a plain Error. Both shapes mean "the evidence already exists". */
function isExclusiveRefusal(error: unknown): boolean {
  if ((error as NodeJS.ErrnoException)?.code === "EEXIST") return true;
  const message = (error as Error)?.message ?? "";
  return message.includes("refuses to overwrite") || message.includes("temporary path collision");
}

/** Serializable resolution needs a real mutex: writeFileExclusive refuses
 * overwrites by design, but resolution IS an overwrite — so check+write must
 * be serialized instead. The lock itself lives INSIDE the io boundary: the
 * exclusive write is the atomic create-only primitive on the same filesystem
 * view as the record writes, so a host adapter cannot observe the lock and
 * the records in different places. A held lock is never broken automatically
 * — breaking cannot serialize against a competing breaker — so a crashed
 * resolver's lock awaits manual removal. */
async function acquireResolutionLock(io: typeof fs, dir: string, id: string): Promise<LockAcquisition> {
  const lockPath = path.join(dir, `.${id}.resolve.lock`);
  try {
    await io.writeFileExclusive(lockPath, `resolution lock — delete manually only if the holder crashed\n`);
  } catch (error) {
    if (isExclusiveRefusal(error)) return { kind: "held" };
    return { kind: "error", message: (error as Error).message };
  }
  return {
    kind: "acquired",
    release: async () => {
      await io.rm(lockPath, { recursive: false }).catch(() => {});
    },
  };
}

export async function runBusinessDecisionResolve(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<DecisionCommandResult> {
  // Host-provided io wins — kernel invocations must flow through the
  // recording adapter, never bypass it onto the ambient filesystem.
  const io = context.io ?? fs;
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
  if (!DECISION_ID_SHAPE.test(id)) {
    return blocked(
      "business.decision.resolve",
      "BIZ-DEC-01",
      `decision id ${JSON.stringify(id)} does not match D-NNNN (four or more digits) — the id is path-bearing input and never reaches path construction`,
      "pass --id D-NNNN",
    );
  }
  const filePath = recordPath(resolved.dir, id);
  // The unresolved-check and the resolution write are one critical section:
  // without serialization two concurrent resolutions could both pass the
  // check and the last write would win, forking the operator's decision.
  const acquisition = await acquireResolutionLock(io, resolved.dir, id);
  if (acquisition.kind === "error") {
    return blocked(
      "business.decision.resolve",
      "BIZ-DEC-15",
      `the resolution lock could not be acquired: ${acquisition.message} — this is a filesystem failure, not a concurrent resolution`,
      "restore write access to the decisions directory and retry",
    );
  }
  if (acquisition.kind === "held") {
    return blocked(
      "business.decision.resolve",
      "BIZ-DEC-12",
      `a concurrent resolution of ${id} is in progress — wait for it to complete and retry`,
      `retry once the concurrent resolution completes; if a crashed resolver left it behind, delete the .${id}.resolve.lock file manually`,
    );
  }
  const release = acquisition.release;
  // readRecord is total by construction (every failure is a typed variant),
  // so the critical section cannot exit early here — the release paths below
  // cover every refusal, and the write path releases explicitly.
  const read = await readRecord(io, filePath);
  if (read.kind !== "ok") {
    await release();
    return blocked(
      "business.decision.resolve",
      "BIZ-DEC-03",
      `decision record ${id} ${read.kind === "malformed" ? "is malformed" : "does not exist"} — blocking state cannot resolve against missing or uninterpretable evidence`,
      "create the record first with business.decision.create, or fix the malformed file",
    );
  }
  const record = read.record;
  if (record.id !== id) {
    await release();
    return blocked(
      "business.decision.resolve",
      "BIZ-DEC-08",
      `record file ${id}.yaml carries embedded id ${record.id} — resolving through mismatched identity would certify the wrong decision`,
      "repair the record file or rename it to match its embedded id",
    );
  }
  if (record.resolution !== undefined) {
    await release();
    return blocked(
      "business.decision.resolve",
      "BIZ-DEC-09",
      `decision record ${id} is already resolved as ${JSON.stringify(record.resolution.choice)} — records are append-only; a changed decision is a new record, not a rewrite`,
      "supersede with a new decision record if the question genuinely reopened",
    );
  }
  if (!record.options.some((o) => o.label === choice)) {
    await release();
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
  try {
    await io.writeFile(filePath, yamlStringify(resolvedRecord));
  } finally {
    await release();
  }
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
  // Host-provided io wins — kernel invocations must flow through the
  // recording adapter, never bypass it onto the ambient filesystem.
  const io = context.io ?? fs;
  void input;
  const resolved = await decisionsRoot(context.workspaceRoot);
  if ("error" in resolved) return resolved.error;
  const records: ListedDecisionRecord[] = [];
  let entries: string[];
  try {
    entries = (await io.readdir(resolved.dir)).map((e) => e.name).filter((e) => e.endsWith(".yaml")).sort();
  } catch (error) {
    // ENOENT is genuine emptiness — a directory that does not exist cannot
    // hold blocking state, so nothing is hidden by reporting zero records.
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      entries = [];
    } else {
    // A directory that cannot be read is not an empty decision state — it is
    // unverifiable blocking state, and reporting clean recovery would be a lie.
    return {
      data: {
        command: "business.decision.list",
        status: "fail",
        diagnostics: [
          {
            ruleId: "BIZ-DEC-10",
            severity: "error",
            message: "decisions directory cannot be read — blocking state is unverifiable, not empty",
            fixHint: "restore read access to the decisions directory or re-create it if it never existed",
          },
        ],
      },
      exitCode: 1,
      summary: "business.decision.list: fail — decisions directory unreadable",
    };
    }
  }
  for (const entry of entries) {
    const read = await readRecord(io, path.join(resolved.dir, entry));
    const fileId = entry.replace(/\.yaml$/, "");
    // Embedded identity must equal the filename identity — a mismatch means
    // the file cannot be trusted to represent either id, which is malformed
    // blocking state, never a clean record under the embedded one.
    if (read.kind === "ok" && read.record.id === fileId) {
      records.push({ ...read.record, resolved: read.record.resolution !== undefined });
    } else {
      // "absent" here is impossible for an ordinary file — readdir just proved
      // the name exists. ENOENT-at-read means a dangling symlink (or a race):
      // either way uninterpretable blocking state, never a clean skip.
      // Malformed or identity-mismatched records surface as unresolved
      // phantoms — silence would hide blocking state behind a clean-looking
      // recovery report.
      records.push({
        phantom: true,
        id: entry.replace(/\.yaml$/, ""),
        entry,
        resolved: false,
      });
    }
  }
  const pending = records.filter((r) => !r.resolved);
  const phantoms = records.filter((r) => (r as { phantom?: boolean }).phantom === true);
  if (phantoms.length > 0) {
    // Uninterpretable blocking state is never a clean recovery: the listing
    // carries the phantoms honestly AND the verdict refuses to certify them.
    return {
      data: {
        command: "business.decision.list",
        status: "fail",
        records,
        diagnostics: [
          {
            ruleId: "BIZ-DEC-16",
            severity: "error",
            message: `${phantoms.length} malformed or identity-mismatched record(s) — blocking state is uninterpretable, not clean`,
            fixHint: "repair or deliberately remove the malformed record files, then re-run business.decision.list",
          },
        ],
      },
      exitCode: 1,
      summary: `business.decision.list: fail — ${phantoms.length} malformed record(s) among ${records.length}`,
    };
  }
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
