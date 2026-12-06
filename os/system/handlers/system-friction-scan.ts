/*
<MODULE_CONTRACT>
<purpose>system.friction.scan (RFC-0028) — read committed per-record friction
files from every registered product's develop branch, select records whose
owner is another product, and propose or create exactly one system task per
source friction. Products remain evidence owners; the hub converts shared
causes into work for the accountable product without cross-repo writes.</purpose>
<non-goals><item>No dispatch or product-side mutation.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0028: recover interrupted task creation before friction reconciliation</item>
  <item>RFC-0028: revalidated reservation materialization and fresh-id tombstones</item>
  <item>RFC-0028: committed root topology fail-closed evidence</item>
  <item>RFC-0028: exact committed queue topology and owning-session-only mutation</item>
  <item>RFC-0028: ownership-aware friction federation scan</item>
  <item>RFC-0028: reconcile cross-worktree reservation lifecycle and fail-closed evidence</item>
</CHANGE_SUMMARY>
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
import { LEGACY_FRICTION_FILE } from "../../friction/store.ts";
import { commonGitDir } from "../../flow/registry.ts";
import { branchExists, worktreeList } from "../../flow/git.ts";
import { readReservations, reservationIsActive, type ReservationEntry } from "../../rfc/next-id.ts";
import { withFlowLock } from "../../flow/locks.ts";
import { assertSystemRepository, loadSystemMap } from "../repo.ts";
import { briefFilePath, listTasks, taskFilePath } from "../task-store.ts";
import { dispatchBriefFrontmatterSchema, systemTaskSchema, type SystemTask } from "../task-schemas.ts";
import {
  BRIEF_GOAL_PLACEHOLDER,
  createTask,
  recoverPendingTaskCreations,
  systemTaskBriefScaffold,
} from "./system-task-create.ts";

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

interface ReservedFrictionRoute {
  key: string;
  id: number;
  taskId: string;
  reservation: ReservationEntry;
}

function reservedFrictionRoute(entry: ReservationEntry): ReservedFrictionRoute | null {
  if (!reservationIsActive(entry) || entry.kind !== "system-task" || !entry.originRef?.startsWith("friction:")) return null;
  return {
    key: entry.originRef.slice("friction:".length),
    id: entry.id,
    taskId: `T-${String(entry.id).padStart(4, "0")}`,
    reservation: entry,
  };
}

function parseTaskContent(content: string, taskId: string, label: string): { task: SystemTask | null; error: string | null } {
  let raw: unknown;
  try {
    raw = YAML.parse(content);
  } catch (error) {
    return { task: null, error: `${label} is not parseable YAML: ${error instanceof Error ? error.message : String(error)}` };
  }
  const parsed = systemTaskSchema.safeParse(raw);
  if (!parsed.success) return { task: null, error: `${label} fails forge/system-task@1` };
  if (parsed.data.id !== taskId) return { task: null, error: `${label} declares mismatched id ${parsed.data.id}` };
  return { task: parsed.data, error: null };
}

async function readTaskFile(
  taskRoot: string,
  io: Parameters<typeof listTasks>[1],
  taskId: string,
): Promise<{ task: SystemTask | null; error: string | null }> {
  const file = taskFilePath(taskRoot, taskId);
  if (!(await io.exists(file))) return { task: null, error: null };
  return parseTaskContent(await io.readFile(file), taskId, file);
}

type BriefAssessment = "valid" | "scaffold" | "missing" | "malformed";

function assessBriefContent(content: string | null, task: SystemTask): BriefAssessment {
  if (content === null) return "missing";
  if (content === systemTaskBriefScaffold(task.id, task.product)) return "scaffold";
  if (content.includes(BRIEF_GOAL_PLACEHOLDER)) return "malformed";
  const match = content.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return "malformed";
  let frontmatter: unknown;
  try {
    frontmatter = YAML.parse(match[1]!);
  } catch {
    return "malformed";
  }
  const parsed = dispatchBriefFrontmatterSchema.safeParse(frontmatter);
  return parsed.success && parsed.data.task === task.id && parsed.data.product === task.product
    ? "valid"
    : "malformed";
}

async function assessBrief(root: string, io: Parameters<typeof listTasks>[1], task: SystemTask): Promise<BriefAssessment> {
  const file = briefFilePath(root, task.id);
  if (!(await io.exists(file))) return "missing";
  return assessBriefContent(await io.readFile(file), task);
}

async function assessCommittedBrief(root: string, task: SystemTask): Promise<BriefAssessment | "unreadable"> {
  const shown = await verifierGit(root, ["show", `develop:queue/briefs/${task.id}.md`]);
  if (shown.exitCode !== 0) return "unreadable";
  return assessBriefContent(shown.stdout, task);
}

function diag(ruleId: string, severity: Diagnostic["severity"], message: string, fixHint?: string): Diagnostic {
  return fixHint ? { ruleId, severity, message, fixHint } : { ruleId, severity, message };
}

async function committedDirectoryState(root: string, rel: string): Promise<"absent" | "directory" | "noncanonical" | "unreadable"> {
  const shown = await verifierGit(root, ["ls-tree", "develop", rel]);
  if (shown.exitCode !== 0) return "unreadable";
  const row = shown.stdout.split("\n").find((line) => line.trim() !== "");
  if (row === undefined) return "absent";
  const type = row.split(/\s+/, 3)[1];
  return type === "tree" ? "directory" : "noncanonical";
}

async function listDevelopTasks(root: string): Promise<{ tasks: SystemTask[]; diagnostics: Diagnostic[] }> {
  const diagnostics: Diagnostic[] = [];
  const tasks: SystemTask[] = [];
  for (const rel of ["queue/tasks", "queue/briefs"]) {
    const state = await committedDirectoryState(root, rel);
    if (state === "noncanonical" || state === "unreadable") {
      diagnostics.push(diag(
        "SYSTEM-FRICTION-09",
        "error",
        `committed ${rel} on develop is ${state === "unreadable" ? "unreadable" : "not a directory"} — routing dedupe is unprovable`,
        "Repair the committed queue topology so queue/tasks and queue/briefs are directories, then re-run system.friction.scan.",
      ));
    }
  }
  if (diagnostics.some((d) => d.severity === "error")) return { tasks, diagnostics };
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
  for (const rel of tree.stdout.split("\n").map((l) => l.trim()).filter((l) => l.length > 0 && !l.endsWith("/"))) {
    const canonical = /^queue\/tasks\/(T-\d{4})\.yaml$/.exec(rel);
    if (canonical === null) {
      diagnostics.push(diag(
        "SYSTEM-FRICTION-09",
        "error",
        `committed task evidence ${rel} is not a canonical flat queue/tasks/T-NNNN.yaml file — routing dedupe is unprovable`,
        "Rename or remove non-canonical committed queue task evidence so queue/tasks/<id>.yaml is the only task record shape.",
      ));
      continue;
    }
    const id = canonical[1]!;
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

function taskIdentityDiverges(committed: SystemTask, local: SystemTask): boolean {
  return committed.id !== local.id ||
    committed.product !== local.product ||
    committed.origin.kind !== local.origin.kind ||
    committed.origin.ref !== local.origin.ref;
}

function mergeTaskEvidence(
  committed: SystemTask[],
  local: SystemTask[],
  diagnostics: Diagnostic[],
): Map<string, SystemTask> {
  const committedById = new Map(committed.map((task) => [task.id, task] as const));
  const merged = new Map(committedById);
  for (const task of local) {
    const base = committedById.get(task.id);
    if (base !== undefined && taskIdentityDiverges(base, task)) {
      diagnostics.push(diag(
        "SYSTEM-FRICTION-10",
        "error",
        `queue task ${task.id} diverges between committed and local evidence (product/origin identity mismatch)`,
        "Reconcile the same-id task explicitly; the scan never lets local bytes silently shadow committed routing evidence.",
      ));
    }
    merged.set(task.id, task);
  }
  return merged;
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
  if (create && !dryRun && refusal === null) {
    try {
      await recoverPendingTaskCreations(root, io);
    } catch (error) {
      diagnostics.push(diag(
        "SYSTEM-FRICTION-10",
        "error",
        `interrupted task creation could not be reconciled: ${(error as Error).message}`,
        "Inspect the pending task-creation transaction and its reservation in the owning checkout; recovery never overwrites mismatched evidence.",
      ));
    }
  }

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
    const byTaskId = mergeTaskEvidence(committed.tasks, listed.tasks, diagnostics);
    const allTasks = [...byTaskId.values()];
    const initialLocalTaskIds = new Set(listed.tasks.map((task) => task.id));
    const initialCommittedTaskIds = new Set(committed.tasks.map((task) => task.id));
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
      let checkoutPresent = false;
      try {
        checkoutPresent = (await io.stat(productRoot)).isDirectory;
      } catch {
        checkoutPresent = false;
      }
      if (!checkoutPresent) {
        diagnostics.push(diag("SYSTEM-FRICTION-04", "warning", `product '${product.id}' local checkout is unavailable — skipped`));
        continue;
      }
      const legacyTree = await verifierGit(productRoot, ["ls-tree", "--name-only", "develop", "--", LEGACY_FRICTION_FILE]);
      if (legacyTree.exitCode !== 0) {
        diagnostics.push(diag(
          "SYSTEM-FRICTION-03",
          "error",
          `${product.id} product friction evidence tree is unreadable — skipped`,
          "Repair the product checkout/git evidence surface, then re-run system.friction.scan.",
        ));
        continue;
      }
      const legacyPresent = legacyTree.stdout.split("\n").map((line) => line.trim()).includes(LEGACY_FRICTION_FILE);
      const legacyShown = legacyPresent ? await verifierGit(productRoot, ["show", `develop:${LEGACY_FRICTION_FILE}`]) : null;
      if (legacyPresent && legacyShown !== null && legacyShown.exitCode !== 0) {
        diagnostics.push(diag(
          "SYSTEM-FRICTION-03",
          "error",
          `${product.id} committed legacy friction evidence exists on develop but cannot be read`,
          "Repair the committed object or migrate the legacy registry explicitly; unreadable evidence is never treated as absent.",
        ));
        continue;
      }
      if (legacyShown !== null && legacyShown.exitCode === 0) {
        let rows: unknown = [];
        try {
          const parsed = YAML.parse(legacyShown.stdout) as unknown;
          rows = parsed === null || parsed === undefined ? [] : Array.isArray(parsed) ? parsed : (parsed as { frictions?: unknown }).frictions;
        } catch {
          rows = null;
        }
        if (!Array.isArray(rows) || rows.length > 0) {
          diagnostics.push(diag(
            "SYSTEM-FRICTION-05",
            "error",
            `${product.id} still carries committed legacy friction-registry evidence — federation cannot prove owner routing until it is migrated`,
            "Run friction.migrate in the owning product and commit the per-record friction files; the hub does not silently ignore legacy owner fields.",
          ));
          continue;
        }
      }
      const frictionRootState = await committedDirectoryState(productRoot, "docs/frictions");
      if (frictionRootState === "noncanonical" || frictionRootState === "unreadable") {
        diagnostics.push(diag(
          "SYSTEM-FRICTION-05",
          "error",
          `${product.id} docs/frictions on develop is ${frictionRootState === "unreadable" ? "unreadable" : "not a directory"} — routing evidence is unprovable`,
          "Repair the product committed friction topology so docs/frictions is a directory of per-record YAML files.",
        ));
        continue;
      }
      const tree = await verifierGit(productRoot, ["ls-tree", "-r", "--name-only", "develop", "docs/frictions/"]);
      if (tree.exitCode !== 0) {
        diagnostics.push(diag(
          "SYSTEM-FRICTION-03",
          "error",
          `product '${product.id}' friction tree unreadable on develop — skipped`,
          "Repair the product committed git evidence surface; a present checkout is never treated as an unavailable product.",
        ));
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
        if (existingTask && initialCommittedTaskIds.has(existingTask.id)) {
          const committedBrief = await assessCommittedBrief(root, existingTask);
          if (committedBrief !== "valid") {
            diagnostics.push(diag(
              "SYSTEM-FRICTION-10",
              "error",
              `routed task ${existingTask.id} for ${ref} is committed on develop without a complete schema-valid brief (${committedBrief})`,
              "Repair and commit the task/brief pair explicitly; the scan does not treat a task file alone as complete routing evidence.",
            ));
          }
        }
        if (existingTask && initialLocalTaskIds.has(existingTask.id)) {
          const localBrief = await assessBrief(root, io, existingTask);
          if (localBrief === "scaffold" || localBrief === "missing") {
            diagnostics.push(diag(
              "SYSTEM-FRICTION-10",
              "warning",
              `routed task ${existingTask.id} for ${ref} has incomplete local brief evidence (${localBrief})`,
              "Complete or reconcile the task/brief pair; read-only scans surface partial routing evidence rather than treating it as complete.",
            ));
          } else if (localBrief !== "valid") {
            diagnostics.push(diag(
              "SYSTEM-FRICTION-10",
              "error",
              `routed task ${existingTask.id} for ${ref} has malformed local brief evidence (${localBrief})`,
              "Repair the brief manually or restore the exact interrupted scaffold; schema-invalid operator content is never overwritten by the scan.",
            ));
          }
        }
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
        await withFlowLock(path.join(common, "forge/system-friction-scan.lock"), { waitMs: 5_000, staleMs: 30_000, heartbeatMs: 5_000 }, async (lease) => {
          const refreshed = await listTasks(root, io);
          diagnostics.push(...refreshed.diagnostics);
          const refreshedCommitted = await listDevelopTasks(root);
          diagnostics.push(...refreshedCommitted.diagnostics);
          if (diagnostics.some((d) => d.severity === "error")) return;
          const localTaskIds = new Set(refreshed.tasks.map((task) => task.id));
          const committedTaskIds = new Set(refreshedCommitted.tasks.map((task) => task.id));
          const refreshedById = mergeTaskEvidence(refreshedCommitted.tasks, refreshed.tasks, diagnostics);
          refreshed.tasks = [...refreshedById.values()];
          existing.clear();
          const refreshedDuplicateRefs = new Set<string>();
          for (const task of refreshed.tasks) {
            if (task.origin.kind !== "friction" || !task.origin.ref) continue;
            if (existing.has(task.origin.ref)) refreshedDuplicateRefs.add(task.origin.ref);
            else existing.set(task.origin.ref, task);
          }
          for (const ref of refreshedDuplicateRefs) {
            diagnostics.push(diag(
              "SYSTEM-FRICTION-08",
              "error",
              `multiple routed queue tasks carry friction origin '${ref}'`,
              "Retire duplicate tasks explicitly until at most one queue task represents the source friction.",
            ));
          }
          const routes = new Map<string, ReservedFrictionRoute>();
          const duplicateReservations = new Set<string>();
          for (const reservation of await readReservations(common)) {
            const route = reservedFrictionRoute(reservation);
            if (route === null) continue;
            if (routes.has(route.key)) duplicateReservations.add(route.key);
            else routes.set(route.key, route);
          }
          for (const ref of duplicateReservations) {
            diagnostics.push(diag(
              "SYSTEM-FRICTION-10",
              "error",
              `multiple shared reservations claim friction origin '${ref}'`,
              "Prune the stale system-task reservations explicitly, then re-run system.friction.scan.",
            ));
          }
          if (diagnostics.some((d) => d.severity === "error")) return;

          const worktrees = await worktreeList(root, io);
          type ScanAction =
            | { type: "materialize"; candidate: FrictionCandidate; route: ReservedFrictionRoute; taskRoot: string }
            | { type: "create"; candidate: FrictionCandidate; staleRoute?: ReservedFrictionRoute };
          const actions: ScanAction[] = [];
          for (const candidate of candidates) {
            if (!candidate.targetKnown) continue;
            const { entry, source } = candidate;
            const ref = `${source}:${entry.id}`;
            const currentTask = existing.get(ref) ?? null;
            if (currentTask !== null) {
              candidate.proposal.taskId = currentTask.id;
              if (committedTaskIds.has(currentTask.id)) {
                const committedBrief = await assessCommittedBrief(root, currentTask);
                if (committedBrief !== "valid") {
                  diagnostics.push(diag(
                    "SYSTEM-FRICTION-10",
                    "error",
                    `routed task ${currentTask.id} for ${ref} is committed on develop without a complete schema-valid brief (${committedBrief})`,
                    "Repair and commit the task/brief pair explicitly; the scan does not treat a task file alone as complete routing evidence.",
                  ));
                  continue;
                }
              }
              if (localTaskIds.has(currentTask.id)) {
                const localBrief = await assessBrief(root, io, currentTask);
                if (localBrief !== "valid") {
                  diagnostics.push(diag(
                    "SYSTEM-FRICTION-10",
                    "error",
                    `routed task ${currentTask.id} for ${ref} has incomplete local brief evidence (${localBrief})`,
                    "Repair the brief deliberately in the owning checkout; the scan never overwrites pre-existing interrupted evidence because replacement cannot be atomically compared.",
                  ));
                }
              }
              continue;
            }
            const route = routes.get(ref);
            if (!route) {
              actions.push({ type: "create", candidate });
              continue;
            }
            candidate.proposal.taskId = route.taskId;
            const session = route.reservation.session;
            const ownerWorktree = session === null ? null : (worktrees.find((worktree) => worktree.branch === session)?.path ?? null);
            const ownerBranchExists = session === null ? false : await branchExists(root, io, session);
            let visibleTask: SystemTask | null = null;
            let visibleRoot: string | null = null;
            let committedOnly = false;
            if (ownerWorktree !== null) {
              const read = await readTaskFile(ownerWorktree, io, route.taskId);
              if (read.error !== null) {
                diagnostics.push(diag(
                  "SYSTEM-FRICTION-10",
                  "error",
                  `reserved route ${route.taskId} for ${ref} is corrupted in ${ownerWorktree}: ${read.error}`,
                  "Repair or discard the owning session checkout, then re-run system.friction.scan.",
                ));
                continue;
              }
              visibleTask = read.task;
              visibleRoot = ownerWorktree;
            } else if (ownerBranchExists && session !== null) {
              const shown = await verifierGit(root, ["show", `refs/heads/${session}:queue/tasks/${route.taskId}.yaml`]);
              if (shown.exitCode === 0) {
                const read = parseTaskContent(shown.stdout, route.taskId, `${session}:queue/tasks/${route.taskId}.yaml`);
                if (read.error !== null) {
                  diagnostics.push(diag(
                    "SYSTEM-FRICTION-10",
                    "error",
                    `reserved route ${route.taskId} for ${ref} is corrupted on ${session}: ${read.error}`,
                    "Repair the owning branch or discard its reservation, then re-run system.friction.scan.",
                  ));
                  continue;
                }
                visibleTask = read.task;
                committedOnly = true;
              }
            }
            if (visibleTask !== null) {
              if (visibleTask.origin.kind !== "friction" || visibleTask.origin.ref !== ref) {
                diagnostics.push(diag(
                  "SYSTEM-FRICTION-10",
                  "error",
                  `reserved route ${route.taskId} for ${ref} carries mismatched origin '${visibleTask.origin.kind}:${visibleTask.origin.ref ?? ""}'`,
                  "Repair the task/reservation mismatch explicitly; the hub does not guess routing intent.",
                ));
                continue;
              }
              candidate.proposal.taskId = visibleTask.id;
              if (!committedOnly && visibleRoot !== null) {
                const visibleBrief = await assessBrief(visibleRoot, io, visibleTask);
                if (visibleBrief !== "valid") {
                  diagnostics.push(diag(
                    "SYSTEM-FRICTION-10",
                    "error",
                    `reserved route ${visibleTask.id} for ${ref} has incomplete brief evidence in the owning worktree (${visibleBrief})`,
                    "Repair the brief deliberately in the owning checkout; the scan never overwrites pre-existing interrupted evidence because replacement cannot be atomically compared.",
                  ));
                }
              } else {
                const briefShown = session === null ? null : await verifierGit(root, ["show", `refs/heads/${session}:queue/briefs/${visibleTask.id}.md`]);
                const branchBrief = briefShown === null || briefShown.exitCode !== 0
                  ? "unreadable"
                  : assessBriefContent(briefShown.stdout, visibleTask);
                if (branchBrief !== "valid") {
                  diagnostics.push(diag(
                    "SYSTEM-FRICTION-10",
                    "error",
                    `reserved route ${visibleTask.id} for ${ref} exists only on uncheckoutable branch '${session ?? "unknown"}' without a complete schema-valid brief (${branchBrief})`,
                    "Check out the owning session and repair its brief, or integrate/discard that session before re-running the scan.",
                  ));
                }
              }
              continue;
            }
            if (ownerWorktree !== null) {
              if (path.resolve(ownerWorktree) === path.resolve(root)) {
                actions.push({ type: "materialize", candidate, route, taskRoot: ownerWorktree });
              } else {
                diagnostics.push(diag(
                  "SYSTEM-FRICTION-10",
                  "error",
                  `reserved route ${route.taskId} for ${ref} belongs to live session worktree ${ownerWorktree}; this scan must not mutate a foreign checkout`,
                  "Run the scan or task reconciliation inside the owning session checkout, or integrate/discard that session explicitly.",
                ));
              }
            } else if (ownerBranchExists || session === null) {
              diagnostics.push(diag(
                "SYSTEM-FRICTION-10",
                "error",
                `reserved route ${route.taskId} for ${ref} has no visible task payload, but owning session '${session ?? "unknown"}' is not verifiably absent`,
                "Check out and inspect the owning session, integrate it, or discard it explicitly; the scan never prunes a live-branch reservation by guessing.",
              ));
            } else {
              actions.push({ type: "create", candidate, staleRoute: route });
            }
          }
          if (diagnostics.some((d) => d.severity === "error")) return;

          await lease.assertOwner();
          for (const action of actions) {
            await lease.assertOwner();
            const { entry, source } = action.candidate;
            const ref = `${source}:${entry.id}`;
            try {
              if (action.type === "materialize") {
                const { task } = await createTask(action.taskRoot, io, {
                  product: entry.owner!,
                  slug: entry.id.toLowerCase(),
                  title: `Resolve ${source}/${entry.id}: ${entry.signature}`,
                  kind: "change",
                  contracts: [],
                  origin: { kind: "friction", ref },
                  reason: `ownership-aware friction scan — ${entry.friction}`,
                  briefContent: (taskId) => briefFor(taskId, entry.owner!, source, entry),
                  reservedId: action.route.id,
                });
                action.candidate.proposal.taskId = task.id;
                existing.set(ref, task);
                created.push(task.id);
                continue;
              }
              const { task } = await createTask(root, io, {
                product: entry.owner!,
                slug: entry.id.toLowerCase(),
                title: `Resolve ${source}/${entry.id}: ${entry.signature}`,
                kind: "change",
                contracts: [],
                origin: { kind: "friction", ref },
                reason: `ownership-aware friction scan — ${entry.friction}`,
                briefContent: (taskId) => briefFor(taskId, entry.owner!, source, entry),
                retireReservation: action.staleRoute === undefined ? undefined : (reservation) =>
                  reservation.kind === "system-task" &&
                  reservation.id === action.staleRoute!.id &&
                  reservation.session === action.staleRoute!.reservation.session &&
                  reservation.originRef === action.staleRoute!.reservation.originRef,
              });
              action.candidate.proposal.taskId = task.id;
              existing.set(ref, task);
              created.push(task.id);
            } catch (error) {
              diagnostics.push(diag(
                "SYSTEM-FRICTION-09",
                "error",
                `task allocation for ${source}/${entry.id} failed closed: ${error instanceof Error ? error.message : String(error)}`,
                "Repair the shared git reservation surface or wait for the allocation lock, then re-run system.friction.scan.",
              ));
              break;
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
