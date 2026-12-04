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
import { assertSystemRepository, loadSystemMap } from "../repo.ts";
import { briefFilePath, listTasks } from "../task-store.ts";
import { createTask, writeTaskWithBrief } from "./system-task-create.ts";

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

function diag(ruleId: string, severity: Diagnostic["severity"], message: string, fixHint?: string): Diagnostic {
  return fixHint ? { ruleId, severity, message, fixHint } : { ruleId, severity, message };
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
  const created: string[] = [];

  if (map !== null) {
    const listed = await listTasks(root, io);
    diagnostics.push(...listed.diagnostics);
    const existing = new Map<string, string>();
    for (const task of listed.tasks) {
      if (task.origin.kind === "friction" && task.origin.ref) existing.set(task.origin.ref, task.id);
    }

    for (const product of map.products.products) {
      const folder = map.local?.folders?.[product.id];
      if (!folder) {
        diagnostics.push(diag("SYSTEM-FRICTION-04", "warning", `product '${product.id}' has no local folder — skipped`));
        continue;
      }
      const productRoot = path.isAbsolute(folder) ? folder : path.resolve(map.root, folder);
      const tree = await verifierGit(productRoot, ["ls-tree", "-r", "--name-only", "develop", "docs/frictions/"]);
      if (tree.exitCode !== 0) {
        diagnostics.push(diag("SYSTEM-FRICTION-04", "warning", `product '${product.id}' friction tree unreadable on develop — skipped`));
        continue;
      }
      for (const rel of tree.stdout.split("\n").map((l) => l.trim()).filter((l) => /^docs\/frictions\/F-\d{4}.*\.yaml$/.test(l))) {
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
        if (!entry || !entry.owner || entry.owner === product.id) continue;
        if (entry.status !== "open" && entry.status !== "escalated") continue;
        const targetKnown = map.products.products.some((p) => p.id === entry.owner);
        const ref = `${product.id}:${entry.id}`;
        const proposal: FrictionProposal = {
          product: product.id,
          friction: entry.id,
          owner: entry.owner,
          status: entry.status,
          signature: entry.signature,
          taskId: existing.get(ref) ?? null,
        };
        if (!targetKnown) {
          diagnostics.push(diag("SYSTEM-FRICTION-01", "error", `${product.id}/${entry.id} names unknown owner product '${entry.owner}'`, "Correct owner to a registered product id or remove it for a repo-local fix."));
        } else if (create && proposal.taskId === null && !dryRun) {
          const { task } = await createTask(root, io, {
            product: entry.owner,
            slug: entry.id.toLowerCase(),
            title: `Resolve ${product.id}/${entry.id}: ${entry.signature}`,
            kind: "change",
            contracts: [],
            origin: { kind: "friction", ref },
            reason: `ownership-aware friction scan — ${entry.friction}`,
          });
          await writeTaskWithBrief(root, io, task);
          await io.writeFile(briefFilePath(root, task.id), briefFor(task.id, entry.owner, product.id, entry));
          proposal.taskId = task.id;
          existing.set(ref, task.id);
          created.push(task.id);
        }
        proposals.push(proposal);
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
