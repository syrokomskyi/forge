/*
<MODULE_CONTRACT>
<purpose>system.task.create (RFC-1509, RFC-0028) — allocate the next T-NNNN id, write
queue/tasks/&lt;id&gt;.yaml (forge/system-task@1, state proposed) and a brief
scaffold at queue/briefs/&lt;id&gt;.md (forge/dispatch-brief@1 frontmatter
with a placeholder goal). A complete transaction manifest supports recovery
after process interruption between the two publications. Writes files only —
the session commits.</purpose>
<non-goals>
  <item>No dispatch/collect logic — move owns readiness checks.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0028: recover task/brief pairs after creator process interruption</item>
  <item>RFC-0028: exclusive-create task/brief writes and ownership-aware compensation</item>
  <item>RFC-0028: ownership-aware compensation for partial task payload writes</item>
  <item>RFC-0028: materialize task payloads inside the shared reservation critical section</item>
  <item>RFC-1509: step 3 — system.task.create handler</item>
  <item>RFC-1509: implement RFC-1509 — system task queue, dispatch briefs and task reports</item>
  <item>RFC-1510: implement RFC-1510 — product outbox for dependency-contract requests</item>
</CHANGE_SUMMARY>
*/

import { assertWriteFileExclusive, resolveIo } from "../../../src/utils/io.ts";
import type {
  Diagnostic,
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
  WorkspaceIO,
} from "../../../src/types.ts";
import { assertSystemRepository, loadSystemMap } from "../repo.ts";
import {
  allocateNextGovernanceId,
  materializeReservedGovernanceId,
  readReservations,
  reservationIsActive,
  reserveNextGovernanceId,
  preserveGovernanceReservationError,
  withGovernanceReservationLock,
  type ReservationEntry,
} from "../../rfc/next-id.ts";
import { currentBranch } from "../../flow/git.ts";
import { commonGitDir } from "../../flow/registry.ts";
import { TASK_KINDS, type SystemTask } from "../task-schemas.ts";
import {
  briefFilePath,
  nextTaskId,
  renderTask,
  taskFilePath,
} from "../task-store.ts";
import path from "node:path";

export const BRIEF_GOAL_PLACEHOLDER = "TODO: describe the task goal";

export interface SystemTaskCreateResult {
  command: "system.task.create";
  created: boolean;
  task: string | null;
  files: string[];
  diagnostics: Diagnostic[];
}

function flagString(input: ForgeCommandInput, name: string): string | null {
  const v = input.flags[name];
  return typeof v === "string" && v.length > 0 ? v : null;
}

function flagList(input: ForgeCommandInput, name: string): string[] {
  const v = input.flags[name];
  if (Array.isArray(v)) return v.filter((s): s is string => typeof s === "string");
  return typeof v === "string" && v.length > 0 ? [v] : [];
}

/** `--origin` grammar: `<kind>` or `<kind>:<ref>` (ref may itself contain colons). */
function parseOrigin(
  raw: string | null,
): { kind: "operator" | "outbox" | "decision" | "scenario" | "friction"; ref: string | null } | null {
  if (raw === null) return { kind: "operator", ref: null };
  const idx = raw.indexOf(":");
  const kind = idx === -1 ? raw : raw.slice(0, idx);
  const ref = idx === -1 ? null : raw.slice(idx + 1);
  if (kind !== "operator" && kind !== "outbox" && kind !== "decision" && kind !== "scenario" && kind !== "friction") {
    return null;
  }
  return { kind, ref: ref === "" ? null : ref };
}

export function systemTaskBriefScaffold(id: string, product: string): string {
  return `---
schema: forge/dispatch-brief@1
task: ${id}
product: ${product}
goal: "${BRIEF_GOAL_PLACEHOLDER}"
acceptance:
  - claim: "TODO: the claim this task must prove"
    check: "TODO: how the product session verifies it"
constraints: []
---

# ${id}

${BRIEF_GOAL_PLACEHOLDER}
`;
}

interface PendingTaskCreation {
  schema: "forge/system-task-create-transaction@1";
  root: string;
  session: string | null;
  taskId: string;
  originRef?: string;
  taskContent: string;
  briefContent: string;
}

function pendingTaskCreationValid(value: unknown): value is PendingTaskCreation {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return row["schema"] === "forge/system-task-create-transaction@1" &&
    typeof row["root"] === "string" &&
    (row["session"] === null || typeof row["session"] === "string") &&
    typeof row["taskId"] === "string" &&
    /^T-\d{4}$/.test(row["taskId"]) &&
    (row["originRef"] === undefined || typeof row["originRef"] === "string") &&
    typeof row["taskContent"] === "string" &&
    typeof row["briefContent"] === "string";
}

/**
 * Replay complete transaction payloads left by abrupt process termination.
 * The reservation lock serializes recovery with creation; existing files are
 * accepted only when their bytes match the durable transaction manifest.
 */
export async function recoverPendingTaskCreations(
  root: string,
  io: WorkspaceIO,
): Promise<number> {
  assertWriteFileExclusive(io, "system.task.create recovery");
  const currentRoot = path.resolve(root);
  const session = await currentBranch(root, io);
  return withGovernanceReservationLock(io, root, async (lease, common) => {
    const pendingDir = path.join(common, "forge", "task-create-pending");
    if (!(await io.exists(pendingDir))) return 0;
    let recovered = 0;
    for (const entry of await io.readdir(pendingDir)) {
      if (!entry.isFile || !/^T-\d{4}\.json$/.test(entry.name)) continue;
      const transactionPath = path.join(pendingDir, entry.name);
      let parsed: unknown;
      try {
        parsed = JSON.parse(await io.readFile(transactionPath));
      } catch (error) {
        throw new Error(`pending task-creation transaction ${entry.name} is unreadable: ${(error as Error).message}`);
      }
      if (!pendingTaskCreationValid(parsed) || entry.name !== `${parsed.taskId}.json`) {
        throw new Error(`pending task-creation transaction ${entry.name} fails its schema`);
      }
      if (path.resolve(parsed.root) !== currentRoot || parsed.session !== session) continue;

      const payloads = [
        [taskFilePath(root, parsed.taskId), parsed.taskContent],
        [briefFilePath(root, parsed.taskId), parsed.briefContent],
      ] as const;
      const complete = await Promise.all(
        payloads.map(async ([file, content]) =>
          (await io.exists(file)) && (await io.readFile(file)) === content,
        ),
      );
      if (!complete.every(Boolean)) {
        const reservations = await readReservations(common);
        const matches = reservations.filter((reservation) =>
          reservationIsActive(reservation) &&
          reservation.kind === "system-task" &&
          reservation.id === Number(parsed.taskId.slice(2)) &&
          reservation.session === parsed.session &&
          (reservation.originRef ?? undefined) === parsed.originRef,
        );
        if (matches.length !== 1) {
          throw new Error(
            `pending task-creation transaction ${parsed.taskId} has no unique active reservation; refusing recovery`,
          );
        }
      }
      for (const [file, content] of payloads) {
        if (await io.exists(file)) {
          if (await io.readFile(file) !== content) {
            throw new Error(`pending task-creation recovery refuses to overwrite foreign bytes at ${file}`);
          }
          continue;
        }
        try {
          await io.writeFileExclusive(file, content);
        } catch (error) {
          if (!(await io.exists(file)) || (await io.readFile(file)) !== content) throw error;
        }
      }
      await lease.assertOwner();
      await io.rm(transactionPath);
      recovered += 1;
    }
    return recovered;
  });
}

/**
 * Build a proposed-state task plus its brief-scaffold files — the same write
 * set system.task.create performs. Shared with system.outbox.scan --create
 * (RFC-1510) so every task origin writes an identical record.
 */
export async function createTask(
  root: string,
  io: WorkspaceIO,
  spec: {
    product: string;
    slug: string;
    title: string;
    kind: SystemTask["kind"];
    contracts: string[];
    dependsOn?: string[];
    origin: SystemTask["origin"];
    reason?: string;
    dryRun?: boolean;
    briefContent?: string | ((taskId: string) => string);
    reservedId?: number;
    retireReservation?: (entry: ReservationEntry) => boolean;
  },
): Promise<{ task: SystemTask; files: string[] }> {
  assertWriteFileExclusive(io, "system.task.create");
  const worktreeMax = Number((await nextTaskId(root, io)).slice(2)) - 1;
  const session = await currentBranch(root, io);
  const buildTask = (numericId: number): SystemTask => {
    const id = `T-${String(numericId).padStart(4, "0")}`;
    return {
      schema: "forge/system-task@1",
      id,
      title: spec.title,
      product: spec.product,
      slug: spec.slug,
      kind: spec.kind,
      state: "proposed",
      origin: spec.origin,
      contracts: spec.contracts,
      dependsOn: spec.dependsOn ?? [],
      brief: path.posix.join("queue/briefs", `${id}.md`),
      briefSha256: null,
      dispatch: null,
      report: null,
      integratedCommit: null,
      history: [
        {
          at: new Date().toISOString(),
          from: "none",
          to: "proposed",
          by: "operator",
          ...(spec.reason ? { reason: spec.reason } : {}),
        },
      ],
    };
  };
  const writePayload = async (task: SystemTask): Promise<void> => {
    const brief = briefFilePath(root, task.id);
    const taskFile = taskFilePath(root, task.id);
    if (await io.exists(taskFile)) {
      throw new Error(`task payload ${task.id} already exists — creation never overwrites existing task evidence`);
    }
    if (await io.exists(brief)) {
      throw new Error(`brief payload ${task.id} already exists — creation never overwrites existing brief evidence`);
    }
    const content = typeof spec.briefContent === "function" ? spec.briefContent(task.id) : spec.briefContent ?? systemTaskBriefScaffold(task.id, task.product);
    const taskContent = renderTask(task);
    const common = await commonGitDir(io, root);
    const pendingDir = path.join(common, "forge", "task-create-pending");
    const pendingPath = path.join(pendingDir, `${task.id}.json`);
    await io.mkdir(pendingDir);
    const transaction: PendingTaskCreation = {
      schema: "forge/system-task-create-transaction@1",
      root: path.resolve(root),
      session,
      taskId: task.id,
      ...(spec.origin.ref ? { originRef: `${spec.origin.kind}:${spec.origin.ref}` } : {}),
      taskContent,
      briefContent: content,
    };
    const transactionContent = JSON.stringify(transaction);
    const removeOnlyOwnedBytes = async (file: string, expected: string): Promise<boolean> => {
      try {
        if (!(await io.exists(file))) return true;
      } catch {
        return false;
      }
      let current: string;
      try {
        current = await io.readFile(file);
      } catch {
        return false;
      }
      if (current !== expected) return false;
      try {
        await io.rm(file);
        return true;
      } catch {
        return false;
      }
    };
    try {
      await io.writeFileExclusive(pendingPath, transactionContent);
      await io.writeFileExclusive(taskFile, taskContent);
      await io.writeFileExclusive(brief, content);
      await io.rm(pendingPath);
    } catch (error) {
      // A write can persist bytes and still reject or be interrupted. Remove
      // only bytes identical to this attempt's canonical payload: evidence a
      // concurrent writer raced into either path after the absence precheck is
      // foreign-owned and must survive the compensation.
      const cleanup = [
        await removeOnlyOwnedBytes(brief, content),
        await removeOnlyOwnedBytes(taskFile, taskContent),
        await removeOnlyOwnedBytes(pendingPath, transactionContent),
      ];
      if (!cleanup.every(Boolean)) throw preserveGovernanceReservationError(error);
      throw error;
    }
  };

  let task: SystemTask | null = null;
  if (spec.reservedId !== undefined) {
    task = buildTask(spec.reservedId);
    if (spec.dryRun !== true) {
      const reservedTask = task;
      await materializeReservedGovernanceId(
        io,
        root,
        {
          kind: "system-task",
          id: spec.reservedId,
          session,
          originRef: spec.origin.ref ? `${spec.origin.kind}:${spec.origin.ref}` : undefined,
        },
        async () => writePayload(reservedTask),
      );
    }
  } else if (spec.dryRun === true) {
    const allocation = await allocateNextGovernanceId(io, root, "system-task", worktreeMax);
    task = buildTask(allocation.id);
  } else {
    await recoverPendingTaskCreations(root, io);
    const allocation = await reserveNextGovernanceId(
      io,
      root,
      "system-task",
      worktreeMax,
      session,
      spec.origin.ref ? `${spec.origin.kind}:${spec.origin.ref}` : undefined,
      async (id) => {
        task = buildTask(id);
        await writePayload(task);
      },
      spec.retireReservation,
    );
    if (allocation.warnings.length > 0) {
      throw new Error(`system task id reservation failed closed: ${allocation.warnings.join("; ")}`);
    }
  }
  if (task === null) throw new Error("system task allocation produced no task");
  return {
    task,
    files: [taskFilePath(root, task.id), briefFilePath(root, task.id)].map((f) => f.replace(/\\/g, "/")),
  };
}

export async function runSystemTaskCreate(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<SystemTaskCreateResult>> {
  const io = resolveIo(context.io);
  const root = context.workspaceRoot;
  const diagnostics: Diagnostic[] = [];
  const dryRun = context.dryRun || input.flags["dry-run"] === true;

  const refusal = await assertSystemRepository(root, io);
  if (refusal) diagnostics.push(refusal);

  const product = flagString(input, "product");
  const slug = flagString(input, "slug");
  const title = flagString(input, "title");
  const kind = flagString(input, "kind");
  const contracts = flagList(input, "contracts");
  const dependsOn = flagList(input, "depends-on");
  const origin = parseOrigin(flagString(input, "origin"));

  if (product === null || slug === null || title === null || kind === null) {
    diagnostics.push({
      ruleId: "SYSTEM-TASK-01",
      severity: "error",
      message: "--product, --slug, --title and --kind are required",
      fixHint: "see forge system.task.create --help",
    });
  } else if (!(TASK_KINDS as readonly string[]).includes(kind)) {
    diagnostics.push({
      ruleId: "SYSTEM-TASK-01",
      severity: "error",
      message: `invalid --kind '${kind}' — one of ${TASK_KINDS.join(", ")}`,
      fixHint: "pick a declared task kind",
    });
  }
  if (origin === null) {
    diagnostics.push({
      ruleId: "SYSTEM-TASK-01",
      severity: "error",
      message: `--origin must start with operator|outbox|decision|scenario|friction (e.g. friction:dialogue-steward:F-0031)`,
      fixHint: "pass --origin <kind>:<ref> or omit it",
    });
  }
  for (const dep of dependsOn) {
    if (!/^T-\d{4}$/.test(dep)) {
      diagnostics.push({
        ruleId: "SYSTEM-TASK-01",
        severity: "error",
        message: `--depends-on '${dep}' is not a task id (T-NNNN)`,
      });
    }
  }

  // The product must exist in the map — SYSTEM-TASK-05.
  if (diagnostics.length === 0) {
    const loaded = await loadSystemMap(root, io);
    diagnostics.push(...loaded.diagnostics.filter((d) => d.ruleId === "SYSTEM-MAP-01"));
    if (loaded.map) {
      const known = loaded.map.products.products.some((p) => p.id === product);
      if (!known) {
        diagnostics.push({
          ruleId: "SYSTEM-TASK-05",
          severity: "error",
          message: `product '${product}' is not declared in system/products.yaml`,
          fixHint: "add the product to system/products.yaml or fix --product",
        });
      }
    }
  }

  let id: string | null = null;
  let task: SystemTask | null = null;
  const files: string[] = [];
  if (diagnostics.every((d) => d.severity !== "error")) {
    try {
      const created = await createTask(root, io, {
        product: product!,
        slug: slug!,
        title: title!,
        kind: kind as SystemTask["kind"],
        contracts,
        dependsOn,
        origin: origin!,
        dryRun,
        ...(flagString(input, "reason") ? { reason: flagString(input, "reason")! } : {}),
      });
      task = created.task;
      id = task.id;
      files.push(...created.files);
    } catch (error) {
      diagnostics.push({
        ruleId: "SYSTEM-TASK-01",
        severity: "error",
        message: `task allocation failed closed: ${error instanceof Error ? error.message : String(error)}`,
        fixHint: "repair the shared git reservation surface or wait for the allocation lock, then retry",
      });
    }
  }

  const errors = diagnostics.filter((d) => d.severity === "error").length;
  return {
    data: {
      command: "system.task.create",
      created: task !== null && !dryRun,
      task: id,
      files: dryRun ? files : files.filter((f) => f !== null),
      diagnostics,
    },
    exitCode: errors > 0 ? 1 : 0,
    summary:
      task === null
        ? `system.task.create refused (${errors} error(s))`
        : dryRun
          ? `system.task.create would write ${id} (task + brief scaffold)`
          : `system.task.create wrote ${id} at queue/tasks/${id}.yaml + queue/briefs/${id}.md`,
    nextSteps:
      task === null
        ? [{ action: "Fix the error diagnostics and re-run system.task.create", kind: "required" }]
        : dryRun
          ? []
          : [
              {
                action: `Edit queue/briefs/${id}.md — fill goal and acceptance, then system.task.move --task ${id} --to ready`,
                kind: "required",
              },
            ],
  };
}
