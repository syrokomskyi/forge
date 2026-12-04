/*
<MODULE_CONTRACT>
<purpose>system.friction.scan (RFC-0028) — read committed per-record friction
files from every registered product's develop branch, select records whose
owner is another product, and propose or create exactly one system task per
source friction. Products remain evidence owners; the hub converts shared
causes into work for the accountable product without cross-repo writes.</purpose>
<non-goals><item>No dispatch or product-side mutation.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0028: ownership-aware friction federation scan</item></CHANGE_SUMMARY>
*/

import path from "node:path";
import { mkdir } from "node:fs/promises";
import YAML from "yaml";

import { resolveIo } from "../../../src/utils/io.ts";
import { verifierGit } from "../../../src/utils/verifier-git.ts";
import type {
  Diagnostic,
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
} from "../../../src/types.ts";
import { frictionEntrySchema, type FrictionEntry } from "../../friction/types.ts";
import { commonGitDir } from "../../flow/registry.ts";
import { readReservations } from "../../rfc/next-id.ts";
import { withFlowLock } from "../../flow/locks.ts";
import { assertSystemRepository, loadSystemMap } from "../repo.ts";
import { briefFilePath, listTasks, readBrief } from "../task-store.ts";
import { systemTaskSchema, type SystemTask } from "../task-schemas.ts";
import { BRIEF_GOAL_PLACEHOLDER, createTask, writeTaskWithBrief } from "./system-task-create.ts";

export interface FrictionProposal {
  product: string;
  friction: string;
  owner: string;
  status: FrictionEntry["status"];
  signature: string;
  taskId: string | null;
}

export interface SystemFrictionScanResult {
  command: "system.friction.scan";
  proposals: FrictionProposal[];
  created: string[];
  diagnostics: Diagnostic[];
}

interface FrictionCandidate {
  proposal: FrictionProposal;
  source: string;
  entry: FrictionEntry;
  targetKnown: boolean;
  existingTask: (Awaited<ReturnType<typeof listTasks>>["tasks"])[number] | null;
}

function diag(ruleId: string, severity: Diagnostic["severity"], message: string, fixHint?: string): Diagnostic {
  return fixHint ? { ruleId, severity, message, fixHint } : { ruleId, severity, message };
}

async function listDevelopTasks(root: string): Promise<{ tasks: SystemTask[]; diagnostics: Diagnostic[] }> {
  const diagnostics: Diagnostic[] = [];
  const tasks: SystemTask[] = [];
  const tree = await verifierGit(root, ["ls-tree", "-r", "--name-only", "develop", "queue/tasks/"]);
  if (tree.exitCode !== 0) {
    diagnostics.push(diag(
      "SYSTEM-FRICTION-09",
      "error",
      "committed hub task queue on develop is unreadable — friction routing dedupe is unprovable",
      "Repair the hub git evidence surface, then re-run system.friction.scan.",
    ));
    return { tasks, diagnostics };
  }
  for (const rel of tree.stdout.split("\n").map((l) => l.trim()).filter((l) => l.endsWith(".yaml"))) {
    const id = rel.split("/").pop()!.replace(/\.yaml$/, "");
    const shown = await verifierGit(root, ["show", `develop:${rel}`]);
    if (shown.exitCode !== 0) {
      diagnostics.push(diag("SYSTEM-FRICTION-09", "error", `committed task ${rel} cannot be read — routing dedupe is unprovable`));
      continue;
    }
    let raw: unknown = null;
    try {
      raw = YAML.parse(shown.stdout);
    } catch {
      raw = null;
    }
    const parsed = systemTaskSchema.safeParse(raw);
    if (!parsed.success || parsed.data.id !== id) {
      diagnostics.push(diag(
        "SYSTEM-FRICTION-09",
        "error",
        `committed task ${rel} is malformed or has a filename/id mismatch — routing dedupe is unprovable`,
        "Repair the committed queue task so queue/tasks/<id>.yaml matches its schema-valid id.",
      ));
      continue;
    }
    tasks.push(parsed.data);
  }
  return { tasks, diagnostics };
}

function briefFor(taskId: string, target: string, source: string, entry: FrictionEntry): string {
  const frontmatter = YAML.stringify({
    schema: "forge/dispatch-brief@1",
    task: taskId,
    product: target,
    goal: `Resolve upstream friction ${entry.id} discovered in ${source}: ${entry.signature}`,
    acceptance: [
      {
        claim: `The root cause named by ${source}/${entry.id} is removed in ${target}, or the task report records an operator-visible decision explaining why the proposed measure is wrong.`,
        check: "implementation diff plus focused validation evidence in the task report",
      },
      {
        claim: "The resolution names the released version or integration commit downstream projects must adopt.",
        check: "task report acceptance evidence",
      },
    ],
    constraints: [
      `Do not copy the friction record into ${target}; the source registry remains the evidence record.`,
      "Implement the durable upstream fix, not a consumer-local workaround.",
    ],
  }).trimEnd();
  return `---
${frontmatter}
---

# ${taskId}: ${source}/${entry.id}

Source product: \`${source}\`  
Observed friction: ${entry.friction}

Proposed measure recorded at the source:

> ${entry.measure}

Treat the measure as evidence-backed intent, not as a blind implementation order. If investigation shows a better owning surface, record that decision in the task report.
`;
}

export async function runSystemFrictionScan(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<SystemFrictionScanResult>> {
  const io = resolveIo(context.io);
  const root = context.workspaceRoot;
  const diagnostics: Diagnostic[] = [];
  const dryRun = context.dryRun || input.flags["dry-run"] === true;
  const create = input.flags["create"] === true;
  const refusal = await assertSystemRepository(root, io);
  if (refusal) diagnostics.push(refusal);

  const loaded = diagnostics.every((d) => d.severity !== "error")
    ? await loadSystemMap(root, io)
    : { map: null, diagnostics: [] };
  diagnostics.push(...loaded.diagnostics);
  const map = loaded.map;
  const proposals: FrictionProposal[] = [];
  const candidates: FrictionCandidate[] = [];
  const created: string[] = [];

  if (map !== null) {
    const listed = await listTasks(root, io);
    diagnostics.push(...listed.diagnostics);
    const committed = await listDevelopTasks(root);
    diagnostics.push(...committed.diagnostics);
    const byTaskId = new Map(committed.tasks.map((task) => [task.id, task] as const));
    for (const task of listed.tasks) byTaskId.set(task.id, task);
    const allTasks = [...byTaskId.values()];
    const existing = new Map<string, (typeof listed.tasks)[number]>();
    const duplicateRefs = new Set<string>();
    for (const task of allTasks) {
      if (task.origin.kind !== "friction" || !task.origin.ref) continue;
      if (existing.has(task.origin.ref)) duplicateRefs.add(task.origin.ref);
      else existing.set(task.origin.ref, task);
    }
    for (const ref of duplicateRefs) {
      diagnostics.push(
        diag(
          "SYSTEM-FRICTION-08",
          "error",
          `multiple routed queue tasks carry friction origin '${ref}'`,
          "Retire duplicate tasks explicitly until at most one queue task represents the source friction.",
        ),
      );
    }

    for (const product of map.products.products) {
      const seenFrictionIds = new Set<string>();
      const folder = map.local?.folders?.[product.id];
      if (!folder) {
        diagnostics.push(diag("SYSTEM-FRICTION-04", "warning", `product '${product.id}' has no local folder — skipped`));
        continue;
      }
      const productRoot = path.isAbsolute(folder) ? folder : path.resolve(map.root, folder);
      const tree = await verifierGit(productRoot, ["ls-tree", "-r", "--name-only", "develop", "docs/frictions/"]);
      if (tree.exitCode !== 0) {
        const severity = tree.exitCode === -1 ? "error" : "warning";
        diagnostics.push(diag("SYSTEM-FRICTION-04", severity, `product '${product.id}' friction tree unreadable on develop — skipped`));
        continue;
      }
      for (const rel of tree.stdout.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("docs/frictions/") && !l.endsWith("/"))) {
        const shown = await verifierGit(productRoot, ["show", `develop:${rel}`]);
        if (shown.exitCode !== 0) {
          diagnostics.push(
            diag(
              "SYSTEM-FRICTION-03",
              "error",
              `${product.id} ${rel} is committed on develop but could not be read — routing evidence is unprovable`,
              "Repair the product git evidence surface, then re-run system.friction.scan.",
            ),
          );
          continue;
        }
        let entry: FrictionEntry | null = null;
        let malformed = false;
        try {
          const parsed = frictionEntrySchema.safeParse(YAML.parse(shown.stdout));
          if (parsed.success) entry = parsed.data;
          else malformed = true;
        } catch {
          malformed = true;
        }
        if (malformed) {
          diagnostics.push(
            diag(
              "SYSTEM-FRICTION-02",
              "error",
              `${product.id} ${rel} is not a schema-valid friction record on develop — routing cannot prove whether it is local or upstream`,
              "Run friction.validate in the product repository and repair the committed record.",
            ),
          );
          continue;
        }
        if (!entry) continue;
        const expectedRel = `docs/frictions/${entry.id}.yaml`;
        if (rel !== expectedRel || seenFrictionIds.has(entry.id)) {
          diagnostics.push(
            diag(
              "SYSTEM-FRICTION-05",
              "error",
              `${product.id} ${rel} has inconsistent or duplicate friction id '${entry.id}'`,
              "Make each committed friction filename exactly docs/frictions/<id>.yaml and keep ids unique per product.",
            ),
          );
          continue;
        }
        seenFrictionIds.add(entry.id);
        if (!entry.owner || entry.owner === product.id) continue;
        if (entry.status !== "open" && entry.status !== "escalated") continue;
        const targetKnown = map.products.products.some((p) => p.id === entry.owner);
        const ref = `${product.id}:${entry.id}`;
        const existingTask = existing.get(ref) ?? null;
        const proposal: FrictionProposal = {
          product: product.id,
          friction: entry.id,
          owner: entry.owner,
          status: entry.status,
          signature: entry.signature,
          taskId: existingTask?.id ?? null,
        };
        if (existingTask && existingTask.product !== entry.owner) {
          diagnostics.push(
            diag(
              "SYSTEM-FRICTION-06",
              "error",
              `${product.id}/${entry.id} routes to '${entry.owner}' but existing task ${existingTask.id} targets '${existingTask.product}'`,
              "Reconcile the wrong-owner task explicitly; do not create a second silent route.",
            ),
          );
        } else if (existingTask && ["done", "failed", "cancelled"].includes(existingTask.state)) {
          diagnostics.push(
            diag(
              "SYSTEM-FRICTION-07",
              "warning",
              `${product.id}/${entry.id} remains ${entry.status} but routed task ${existingTask.id} is terminal (${existingTask.state})`,
              "Reconcile the source friction status or move the task back to ready with a reason.",
            ),
          );
        }
        if (!targetKnown) {
          diagnostics.push(diag("SYSTEM-FRICTION-01", "error", `${product.id}/${entry.id} names unknown owner product '${entry.owner}'`, "Correct owner to a registered product id or remove it for a repo-local fix."));
        }
        candidates.push({ proposal, source: product.id, entry, targetKnown, existingTask });
        proposals.push(proposal);
      }
    }

    const evidenceErrors = diagnostics.some((d) => d.severity === "error");
    if (create && !dryRun && !evidenceErrors) {
      try {
        const common = await commonGitDir(io, root);
        await mkdir(path.join(common, "forge"), { recursive: true });
        await withFlowLock(path.join(common, "forge/system-friction-scan.lock"), { waitMs: 5_000, staleMs: 30_000 }, async () => {
          // Re-read inside the cross-worktree critical section: another linked
          // checkout may have materialized the same friction origin after our
          // unlocked candidate snapshot was taken.
          const refreshed = await listTasks(root, io);
          const refreshedCommitted = await listDevelopTasks(root);
          diagnostics.push(...refreshedCommitted.diagnostics);
          const localTaskIds = new Set(refreshed.tasks.map((task) => task.id));
          const refreshedById = new Map(refreshedCommitted.tasks.map((task) => [task.id, task] as const));
          for (const task of refreshed.tasks) refreshedById.set(task.id, task);
          refreshed.tasks = [...refreshedById.values()];
          const reservedOrigins = new Map((await readReservations(common)).filter((r) => r.kind === "system-task" && r.originRef).map((r) => [r.originRef!.replace(/^friction:/, ""), `T-${String(r.id).padStart(4, "0")}`] as const));
          existing.clear();
          for (const task of refreshed.tasks) {
            if (task.origin.kind === "friction" && task.origin.ref) existing.set(task.origin.ref, task);
          }
      for (const candidate of candidates) {
        if (!candidate.targetKnown) continue;
        const { entry, source } = candidate;
        const ref = `${source}:${entry.id}`;
        if ((existing.get(ref) ?? null) === null && reservedOrigins.has(ref)) {
          candidate.proposal.taskId = reservedOrigins.get(ref)!;
        } else if ((existing.get(ref) ?? null) === null) {
          try {
            const { task } = await createTask(root, io, {
              product: entry.owner!,
              slug: entry.id.toLowerCase(),
              title: `Resolve ${source}/${entry.id}: ${entry.signature}`,
              kind: "change",
              contracts: [],
              origin: { kind: "friction", ref },
              reason: `ownership-aware friction scan — ${entry.friction}`,
            });
            await writeTaskWithBrief(root, io, task, briefFor(task.id, entry.owner!, source, entry));
            candidate.proposal.taskId = task.id;
            existing.set(ref, task);
            created.push(task.id);
          } catch (error) {
            diagnostics.push(diag(
              "SYSTEM-FRICTION-09",
              "error",
              `task allocation for ${source}/${entry.id} failed closed: ${error instanceof Error ? error.message : String(error)}`,
              "Repair the shared git reservation surface or wait for the allocation lock, then re-run system.friction.scan.",
            ));
          }
        } else {
          const currentTask = existing.get(ref)!;
          const brief = localTaskIds.has(currentTask.id) ? await readBrief(root, io, currentTask.id) : null;
          if (localTaskIds.has(currentTask.id) && (brief === null || brief.content.includes(BRIEF_GOAL_PLACEHOLDER))) {
            await io.writeFile(
              briefFilePath(root, currentTask.id),
              briefFor(currentTask.id, entry.owner!, source, entry),
            );
          }
        }
      }
        }, io);
      } catch (error) {
        diagnostics.push(diag(
          "SYSTEM-FRICTION-09",
          "error",
          `cross-worktree scan/create lock failed closed: ${error instanceof Error ? error.message : String(error)}`,
          "Wait for the competing scan to finish or remove a proven-stale lock, then re-run system.friction.scan.",
        ));
      }
    }
  }

  const errors = diagnostics.filter((d) => d.severity === "error").length;
  return {
    data: { command: "system.friction.scan", proposals, created, diagnostics },
    exitCode: errors > 0 ? 1 : 0,
    summary: `system.friction.scan: ${proposals.length} proposal(s), ${created.length} task(s) created, ${errors} error(s)`,
    nextSteps: proposals.length && !create ? [{ action: "Re-run with --create to materialize missing owner tasks", kind: "optional" }] : [],
  };
}
