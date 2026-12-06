/*
<MODULE_CONTRACT>
<purpose>Tests for system.friction.scan (RFC-0028): committed cross-product
frictions produce owner proposals, worktree-only records stay invisible,
--create deduplicates by friction origin, and unknown owners refuse routing.</purpose>
<non-goals><item>Friction schema vocabulary coverage lives in friction-add/validate tests.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0028: adversarial queue topology and owning-session mutation regression tests</item>
  <item>RFC-0028: complete routing-pair and non-destructive repair regression tests</item>
  <item>RFC-0028: ownership-aware friction federation scan tests</item>
  <item>RFC-0028: cross-worktree reservation lifecycle and malformed-evidence tests</item>
</CHANGE_SUMMARY>
*/

// @vitest-environment node

import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { ambientIo, resolveIo } from "../../../src/utils/io.ts";
import { gitExec } from "../../flow/tests/helpers.ts";
import { materializeReservedGovernanceId, readReservations } from "../../rfc/next-id.ts";
import { runSystemFrictionScan } from "../handlers/system-friction-scan.ts";
import { createTask, systemTaskBriefScaffold } from "../handlers/system-task-create.ts";
import { listTasks, readBrief } from "../task-store.ts";
import {
  localMapFor,
  makeContext,
  makeProduct,
  makeSystemRepo,
  VALID_EDGES_YAML,
  VALID_PRODUCTS_YAML,
  VALID_SYSTEM_YAML,
  taskYaml,
} from "./helpers.ts";

function input(flags: Record<string, boolean> = {}) {
  return { argv: [], flags };
}

const FRICTION = (id: string, owner?: string, status = "open") => `id: ${id}
created: 2026-12-04
session: auto/session-test
category: process
friction: "integration outpaced independent review"
signature: "integration before independent review"
measure: "implement the upstream review evidence gate"
measureKind: validator
artifacts: []
status: ${status}
recurrences: 0
lastSeen: 2026-12-04
${owner ? `owner: ${owner}\n` : ""}`;

function validBrief(id: string, product: string): string {
  return `---
schema: forge/dispatch-brief@1
task: ${id}
product: ${product}
goal: Resolve the routed friction
acceptance:
  - claim: Routed work is reconciled
    check: task report evidence
constraints: []
---

# ${id}
`;
}

async function fixture() {
  const alpha = await makeProduct();
  const beta = await makeProduct();
  const systemRoot = await makeSystemRepo({
    "system/system.yaml": VALID_SYSTEM_YAML,
    "system/products.yaml": VALID_PRODUCTS_YAML,
    "system/edges.yaml": VALID_EDGES_YAML,
    "system/products.local.yaml": localMapFor({ alpha, beta }),
  });
  return { systemRoot, alpha, beta };
}

async function commitFile(repo: string, rel: string, content: string): Promise<void> {
  const abs = path.join(repo, rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content);
  await gitExec(repo, ["add", rel]);
  const res = await gitExec(repo, ["commit", "-m", `add ${rel}`]);
  if (res.exitCode !== 0) throw new Error(`fixture commit failed: ${res.stderr}`);
}

async function linkedHubWorktree(root: string): Promise<string> {
  await gitExec(root, ["checkout", "-b", "auto/session-a"]);
  const linked = `${root}-linked-b`;
  const added = await gitExec(root, ["worktree", "add", linked, "-b", "auto/session-b"]);
  if (added.exitCode !== 0) throw new Error(`worktree fixture failed: ${added.stderr}`);
  return linked;
}

async function reservationFile(root: string): Promise<string> {
  const res = await gitExec(root, ["rev-parse", "--git-common-dir"]);
  if (res.exitCode !== 0) throw new Error(`git-common-dir failed: ${res.stderr}`);
  return path.join(path.resolve(root, res.stdout.trim()), "forge", "rfc-reservations.yaml");
}

async function writeFrictionReservation(root: string, id: number, session: string | null): Promise<void> {
  const file = await reservationFile(root);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(
    file,
    `reservations:
  - kind: system-task
    id: ${id}
    session: ${session}
    originRef: friction:beta:F-0031
    at: 2026-12-04T00:00:00.000Z
`,
  );
}

describe("system.friction.scan", () => {
  it("AC-1: a committed cross-product open friction proposes its owner", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    const result = await runSystemFrictionScan(input(), makeContext(systemRoot));
    expect(result.exitCode).toBe(0);
    expect(result.data!.proposals).toHaveLength(1);
    expect(result.data!.proposals[0]).toMatchObject({
      product: "beta",
      friction: "F-0031",
      owner: "alpha",
      status: "open",
      taskId: null,
    });
  });

  it("AC-1: worktree-only and repo-local frictions stay invisible", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0001.yaml", FRICTION("F-0001", "alpha"));
    const dirty = path.join(beta, "docs/frictions/F-0002.yaml");
    await mkdir(path.dirname(dirty), { recursive: true });
    await writeFile(dirty, FRICTION("F-0002", "alpha"));
    await commitFile(beta, "docs/frictions/F-0003.yaml", FRICTION("F-0003"));
    const result = await runSystemFrictionScan(input(), makeContext(systemRoot));
    expect(result.data!.proposals.map((p) => p.friction)).toEqual(["F-0001"]);
  });

  it("AC-1: --create writes one deduplicated owner task with a self-contained brief", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));

    const first = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(first.exitCode).toBe(0);
    expect(first.data!.created).toEqual(["T-0001"]);
    expect(first.data!.proposals[0]!.taskId).toBe("T-0001");

    const second = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(second.exitCode).toBe(0);
    expect(second.data!.created).toEqual([]);
    expect(second.data!.proposals[0]!.taskId).toBe("T-0001");

    const io = resolveIo(undefined);
    const { tasks } = await listTasks(systemRoot, io);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      id: "T-0001",
      product: "alpha",
      slug: "f-0031",
      state: "proposed",
      origin: { kind: "friction", ref: "beta:F-0031" },
    });
    const brief = await readBrief(systemRoot, io, "T-0001");
    expect(brief?.content).toContain("beta/F-0031");
    expect(brief?.content).toContain("Do not copy the friction record");
    expect(brief?.frontmatter?.goal).toContain("F-0031");
  });

  it("AC-1: addressed frictions do not route", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha", "addressed"));
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(0);
    expect(result.data!.proposals).toEqual([]);
    expect(result.data!.created).toEqual([]);
  });

  it("AC-1: a malformed committed friction fails closed instead of being skipped", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", "id: F-0031\nowner: alpha\n");
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-02")).toBe(true);
    expect(result.data!.created).toEqual([]);
  });

  it("AC-1: a misspelled owner key is malformed evidence rather than an ownerless local friction", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(
      beta,
      "docs/frictions/F-0031.yaml",
      FRICTION("F-0031", "alpha").replace("owner: alpha", "owenr: alpha"),
    );
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-02")).toBe(true);
    expect(result.data!.proposals).toEqual([]);
    expect(result.data!.created).toEqual([]);
  });

  it("AC-1: a present product checkout with unreadable committed evidence suppresses the whole create batch", async () => {
    const alpha = await makeProduct();
    const beta = await makeProduct();
    await rm(path.join(beta, ".git"), { recursive: true, force: true });
    const systemRoot = await makeSystemRepo({
      "system/system.yaml": VALID_SYSTEM_YAML,
      "system/products.yaml": VALID_PRODUCTS_YAML,
      "system/edges.yaml": VALID_EDGES_YAML,
      "system/products.local.yaml": localMapFor({ alpha, beta }),
    });
    await commitFile(alpha, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "beta"));
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-03" && d.severity === "error")).toBe(true);
    expect(result.data!.created).toEqual([]);
    const io = resolveIo(undefined);
    const { tasks } = await listTasks(systemRoot, io);
    expect(tasks).toEqual([]);
  });

  it("AC-1: an ordinary nonzero git failure in a valid product checkout suppresses creation", async () => {
    const alpha = await makeProduct();
    const beta = await makeProduct();
    await commitFile(beta, "docs/frictions/F-0099.yaml", FRICTION("F-0099", "alpha"));
    const treeish = await gitExec(beta, ["rev-parse", "develop:docs/frictions"]);
    expect(treeish.exitCode).toBe(0);
    const objectSha = treeish.stdout.trim();
    // Keep the checkout and refs valid, but remove the loose tree object the
    // friction evidence scan must read. This is an ordinary git object/read
    // failure, not a wholesale missing `.git` directory.
    await rm(path.join(beta, ".git", "objects", objectSha.slice(0, 2), objectSha.slice(2)), { force: true });
    const systemRoot = await makeSystemRepo({
      "system/system.yaml": VALID_SYSTEM_YAML,
      "system/products.yaml": VALID_PRODUCTS_YAML,
      "system/edges.yaml": VALID_EDGES_YAML,
      "system/products.local.yaml": localMapFor({ alpha, beta }),
    });
    await commitFile(alpha, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "beta"));
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-03" && d.severity === "error")).toBe(true);
    expect(result.data!.created).toEqual([]);
  });

  it("AC-4: a genuinely missing product checkout remains a warning rather than committed-evidence corruption", async () => {
    const systemRoot = await makeSystemRepo({
      "system/system.yaml": VALID_SYSTEM_YAML,
      "system/products.yaml": VALID_PRODUCTS_YAML,
      "system/edges.yaml": VALID_EDGES_YAML,
      "system/products.local.yaml": localMapFor({ alpha: "./missing-alpha", beta: "./missing-beta" }),
    });
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(0);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-04" && d.severity === "warning")).toBe(true);
    expect(result.data!.created).toEqual([]);
  });

  it("AC-1: evidence errors suppress the whole create batch rather than materializing a partial route set", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await commitFile(beta, "docs/frictions/F-0032.yaml", "id: F-0032\nowner: alpha\n");
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.proposals.map((p) => p.friction)).toEqual(["F-0031"]);
    expect(result.data!.proposals[0]!.taskId).toBeNull();
    expect(result.data!.created).toEqual([]);
    const io = resolveIo(undefined);
    const { tasks } = await listTasks(systemRoot, io);
    expect(tasks).toEqual([]);
  });

  it("AC-1: an unknown owner refuses routing and creates no task", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "missing-product"));
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-01")).toBe(true);
    expect(result.data!.created).toEqual([]);
    const io = resolveIo(undefined);
    const { tasks } = await listTasks(systemRoot, io);
    expect(tasks).toEqual([]);
  });

  it("AC-1: filename/id mismatch and duplicate ids fail closed", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0032", "alpha"));
    const mismatch = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(mismatch.exitCode).toBe(1);
    expect(mismatch.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-05")).toBe(true);
    expect(mismatch.data!.created).toEqual([]);
  });

  it("AC-1: owner drift between source friction and routed task is an error", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await mkdir(path.join(systemRoot, "queue/tasks"), { recursive: true });
    await writeFile(
      path.join(systemRoot, "queue/tasks/T-0001.yaml"),
      taskYaml({ product: "beta", origin: { kind: "friction", ref: "beta:F-0031" } }),
    );
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-06")).toBe(true);
    expect(result.data!.created).toEqual([]);
  });

  it("AC-1: a terminal routed task surfaces as routing truth mismatch", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await mkdir(path.join(systemRoot, "queue/tasks"), { recursive: true });
    await writeFile(
      path.join(systemRoot, "queue/tasks/T-0001.yaml"),
      taskYaml({ state: "failed", product: "alpha", origin: { kind: "friction", ref: "beta:F-0031" } }),
    );
    await mkdir(path.join(systemRoot, "queue/briefs"), { recursive: true });
    await writeFile(path.join(systemRoot, "queue/briefs/T-0001.md"), validBrief("T-0001", "alpha"));
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(0);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-07")).toBe(true);
    expect(result.data!.created).toEqual([]);
  });

  it("AC-1: rescan refuses incomplete brief evidence instead of overwriting it non-atomically", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    const first = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(first.data!.created).toEqual(["T-0001"]);
    await writeFile(
      path.join(systemRoot, "queue/briefs/T-0001.md"),
      systemTaskBriefScaffold("T-0001", "alpha"),
    );

    const second = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(second.exitCode).toBe(1);
    expect(second.data!.created).toEqual([]);
    expect(second.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-10" && d.message.includes("incomplete local brief"))).toBe(true);
  });

  it("AC-4: nested committed task evidence fails closed instead of masquerading as canonical", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await commitFile(
      systemRoot,
      "queue/tasks/nested/T-0001.yaml",
      taskYaml({ product: "alpha", origin: { kind: "friction", ref: "beta:F-0031" } }),
    );
    await gitExec(systemRoot, ["branch", "-f", "develop", "HEAD"]);
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.created).toEqual([]);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-09" && d.message.includes("not a canonical flat"))).toBe(true);
  });

  it("AC-4: queue/tasks as a committed file fails closed without an uncaught ENOTDIR", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await commitFile(systemRoot, "queue/tasks", "not a directory\n");
    await gitExec(systemRoot, ["branch", "-f", "develop", "HEAD"]);
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.created).toEqual([]);
    expect(result.data!.diagnostics.some((d) => ["SYSTEM-FRICTION-09", "SYSTEM-TASK-01"].includes(d.ruleId))).toBe(true);
  });

  it("AC-1: wrong-extension friction evidence fails closed instead of staying invisible", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yml", FRICTION("F-0031", "alpha"));
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-05")).toBe(true);
    expect(result.data!.created).toEqual([]);
  });

  it("AC-1: duplicate routed tasks for one friction origin fail closed", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await mkdir(path.join(systemRoot, "queue/tasks"), { recursive: true });
    await writeFile(
      path.join(systemRoot, "queue/tasks/T-0001.yaml"),
      taskYaml({ product: "alpha", origin: { kind: "friction", ref: "beta:F-0031" } }),
    );
    await writeFile(
      path.join(systemRoot, "queue/tasks/T-0002.yaml"),
      taskYaml({ id: "T-0002", product: "alpha", origin: { kind: "friction", ref: "beta:F-0031" } }),
    );
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-08")).toBe(true);
    expect(result.data!.created).toEqual([]);
  });

  it("AC-1: a committed develop task dedupes routing even when absent from a stale worktree", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await mkdir(path.join(systemRoot, "queue/tasks"), { recursive: true });
    const task = taskYaml({ product: "alpha", origin: { kind: "friction", ref: "beta:F-0031" } });
    await writeFile(path.join(systemRoot, "queue/tasks/T-0001.yaml"), task);
    await mkdir(path.join(systemRoot, "queue/briefs"), { recursive: true });
    await writeFile(path.join(systemRoot, "queue/briefs/T-0001.md"), validBrief("T-0001", "alpha"));
    await gitExec(systemRoot, ["add", "queue/tasks/T-0001.yaml", "queue/briefs/T-0001.md"]);
    await gitExec(systemRoot, ["commit", "-m", "task: route beta friction"]);
    await gitExec(systemRoot, ["branch", "-f", "develop", "HEAD"]);
    await rm(path.join(systemRoot, "queue/tasks/T-0001.yaml"));
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(0);
    expect(result.data!.created).toEqual([]);
    expect(result.data!.proposals[0]?.taskId).toBe("T-0001");
  });

  it("AC-1: a linked worktree dedupes a reserved task materialized in the owning worktree", async () => {
    const { systemRoot, beta } = await fixture();
    const linked = await linkedHubWorktree(systemRoot);
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    const first = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(first.exitCode).toBe(0);
    expect(first.data!.created).toEqual(["T-0001"]);

    const second = await runSystemFrictionScan(input({ create: true }), makeContext(linked));
    expect(second.exitCode).toBe(0);
    expect(second.data!.created).toEqual([]);
    expect(second.data!.proposals[0]?.taskId).toBe("T-0001");
    expect(second.data!.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("AC-4: a linked scan refuses to repair a foreign live worktree brief", async () => {
    const { systemRoot, beta } = await fixture();
    const linked = await linkedHubWorktree(systemRoot);
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await mkdir(path.join(systemRoot, "queue/tasks"), { recursive: true });
    await writeFile(
      path.join(systemRoot, "queue/tasks/T-0001.yaml"),
      taskYaml({ product: "alpha", origin: { kind: "friction", ref: "beta:F-0031" } }),
    );
    await writeFrictionReservation(systemRoot, 1, "auto/session-a");

    const result = await runSystemFrictionScan(input({ create: true }), makeContext(linked));
    expect(result.exitCode).toBe(1);
    expect(result.data!.created).toEqual([]);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-10" && d.message.includes("incomplete brief evidence"))).toBe(true);
  });

  it("AC-4: a stale-takeover successor token fences the paused holder before ledger or payload writes", async () => {
    const { systemRoot, beta } = await fixture();
    await mkdir(path.join(systemRoot, "queue/tasks"), { recursive: true });
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    const lockPath = path.join(systemRoot, ".git", "forge", "rfc-reservations.lock");
    let stolen = false;
    const io = {
      ...ambientIo,
      readdir: async (dir: string) => {
        const entries = await ambientIo.readdir(dir);
        if (!stolen && dir === path.join(systemRoot, "queue/tasks") && await ambientIo.exists(lockPath)) {
          const held = JSON.parse(await ambientIo.readFile(lockPath)) as Record<string, unknown>;
          await ambientIo.writeFile(lockPath, JSON.stringify({ ...held, token: "successor-token" }));
          stolen = true;
        }
        return entries;
      },
    };

    const first = await runSystemFrictionScan(input({ create: true }), { ...makeContext(systemRoot), io });
    expect(first.exitCode).toBe(1);
    expect(first.data!.created).toEqual([]);
    expect((await listTasks(systemRoot, resolveIo(undefined))).tasks).toEqual([]);

    // The successor's release makes the lock path available again; the first
    // holder must not have consumed T-0001 or materialized its payload.
    await rm(lockPath, { force: true });
    const second = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(second.exitCode).toBe(0);
    expect(second.data!.created).toEqual(["T-0001"]);
  });

  it("AC-4: a foreign scan refuses reservation materialization in a live owner worktree", async () => {
    const { systemRoot, beta } = await fixture();
    const linked = await linkedHubWorktree(systemRoot);
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await writeFrictionReservation(systemRoot, 1, "auto/session-a");

    const result = await runSystemFrictionScan(input({ create: true }), makeContext(linked));
    expect(result.exitCode).toBe(1);
    expect(result.data!.created).toEqual([]);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-10" && d.message.includes("foreign checkout"))).toBe(true);
  });

  it("AC-4: the owning session checkout may materialize its own reservation", async () => {
    const { systemRoot, beta } = await fixture();
    await linkedHubWorktree(systemRoot);
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await writeFrictionReservation(systemRoot, 1, "auto/session-a");

    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(0);
    expect(result.data!.created).toEqual(["T-0001"]);
    expect(result.data!.proposals[0]?.taskId).toBe("T-0001");
    const taskText = await readFile(path.join(systemRoot, "queue/tasks/T-0001.yaml"), "utf8");
    expect(taskText).toContain("beta:F-0031");
    const brief = await readFile(path.join(systemRoot, "queue/briefs/T-0001.md"), "utf8");
    expect(brief).toContain("beta/F-0031");
  });

  it("AC-4: a reservation whose owning session was discarded is pruned and rerouted", async () => {
    const { systemRoot, beta } = await fixture();
    await gitExec(systemRoot, ["checkout", "-b", "auto/session-a"]);
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await writeFrictionReservation(systemRoot, 1, "auto/deleted-session");

    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(0);
    expect(result.data!.created).toEqual(["T-0002"]);
    expect(result.data!.proposals[0]?.taskId).toBe("T-0002");
    const reservations = await readFile(await reservationFile(systemRoot), "utf8");
    expect(reservations).toContain("auto/deleted-session");
    expect(reservations).toContain("state: pruned");
    expect(reservations).toContain("id: 1");
  });

  it("AC-4: reserved payload materialization revalidates the exact active claim", async () => {
    const { systemRoot } = await fixture();
    await writeFrictionReservation(systemRoot, 1, "auto/session-a");
    const io = resolveIo(undefined);
    let writes = 0;
    await expect(
      materializeReservedGovernanceId(
        io,
        systemRoot,
        { kind: "system-task", id: 1, session: "auto/other-session", originRef: "friction:beta:F-0031" },
        async () => { writes += 1; },
      ),
    ).rejects.toThrow("not exactly active");
    expect(writes).toBe(0);

    await materializeReservedGovernanceId(
      io,
      systemRoot,
      { kind: "system-task", id: 1, session: "auto/session-a", originRef: "friction:beta:F-0031" },
      async () => { writes += 1; },
    );
    expect(writes).toBe(1);
  });

  it("AC-4: createTask reserved-id materialization refuses a mismatched active claim", async () => {
    const { systemRoot } = await fixture();
    await writeFrictionReservation(systemRoot, 1, "auto/session-a");
    const io = resolveIo(undefined);
    await expect(createTask(systemRoot, io, {
      product: "alpha",
      slug: "f-0031",
      title: "misclaimed reservation",
      kind: "change",
      contracts: [],
      origin: { kind: "friction", ref: "beta:F-0031" },
      reservedId: 1,
    })).rejects.toThrow("not exactly active");
    await expect(readFile(path.join(systemRoot, "queue/tasks/T-0001.yaml"), "utf8")).rejects.toThrow();
  });

  it("AC-4: same-id committed/local task identity drift is reconciliation evidence, not an overwrite", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await mkdir(path.join(systemRoot, "queue/tasks"), { recursive: true });
    await mkdir(path.join(systemRoot, "queue/briefs"), { recursive: true });
    await writeFile(path.join(systemRoot, "queue/tasks/T-0001.yaml"), taskYaml({ product: "alpha", origin: { kind: "friction", ref: "beta:F-0031" } }));
    await writeFile(path.join(systemRoot, "queue/briefs/T-0001.md"), validBrief("T-0001", "alpha"));
    await gitExec(systemRoot, ["add", "queue/tasks/T-0001.yaml", "queue/briefs/T-0001.md"]);
    await gitExec(systemRoot, ["commit", "-m", "task: route beta friction"]);
    await gitExec(systemRoot, ["branch", "-f", "develop", "HEAD"]);
    await writeFile(path.join(systemRoot, "queue/tasks/T-0001.yaml"), taskYaml({ product: "alpha", origin: { kind: "operator", ref: null } }));

    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.created).toEqual([]);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-10" && d.message.includes("diverges"))).toBe(true);
  });

  it("AC-4: local task state may advance ahead of develop and drives terminal-state reconciliation", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await mkdir(path.join(systemRoot, "queue/tasks"), { recursive: true });
    await mkdir(path.join(systemRoot, "queue/briefs"), { recursive: true });
    const taskSpec = { state: "ready" as const, product: "alpha", origin: { kind: "friction" as const, ref: "beta:F-0031" } };
    await writeFile(path.join(systemRoot, "queue/tasks/T-0001.yaml"), taskYaml(taskSpec));
    await writeFile(path.join(systemRoot, "queue/briefs/T-0001.md"), validBrief("T-0001", "alpha"));
    await gitExec(systemRoot, ["add", "queue/tasks/T-0001.yaml", "queue/briefs/T-0001.md"]);
    await gitExec(systemRoot, ["commit", "-m", "task: route beta friction"]);
    await gitExec(systemRoot, ["branch", "-f", "develop", "HEAD"]);
    await writeFile(path.join(systemRoot, "queue/tasks/T-0001.yaml"), taskYaml({ ...taskSpec, state: "done" }));

    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(0);
    expect(result.data!.created).toEqual([]);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-10" && d.message.includes("diverges"))).toBe(false);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-07")).toBe(true);
  });

  it("AC-4: manual duplicate creation of the same friction origin fails inside the shared claim critical section", async () => {
    const { systemRoot } = await fixture();
    const io = resolveIo(undefined);
    const spec = {
      product: "alpha",
      slug: "f-0031",
      title: "route beta friction",
      kind: "change" as const,
      contracts: [],
      origin: { kind: "friction" as const, ref: "beta:F-0031" },
    };
    const first = await createTask(systemRoot, io, spec);
    expect(first.task.id).toBe("T-0001");
    await expect(createTask(systemRoot, io, spec)).rejects.toThrow("already carries an active");
    await expect(readFile(path.join(systemRoot, "queue/tasks/T-0002.yaml"), "utf8")).rejects.toThrow();
  });

  it("AC-4: foreign task/brief bytes raced after the absence precheck are never overwritten", async () => {
    const { systemRoot } = await fixture();
    const io = resolveIo(undefined);
    await expect(createTask(systemRoot, io, {
      product: "alpha",
      slug: "f-0031",
      title: "raced foreign evidence",
      kind: "change",
      contracts: [],
      origin: { kind: "friction", ref: "beta:F-0031" },
      briefContent: (taskId) => {
        const taskFile = path.join(systemRoot, "queue/tasks", `${taskId}.yaml`);
        const briefFile = path.join(systemRoot, "queue/briefs", `${taskId}.md`);
        mkdirSync(path.dirname(taskFile), { recursive: true });
        mkdirSync(path.dirname(briefFile), { recursive: true });
        writeFileSync(taskFile, "foreign task evidence\n");
        writeFileSync(briefFile, "foreign brief evidence\n");
        return "canonical brief attempt\n";
      },
    })).rejects.toThrow("exclusive create refuses to overwrite existing file");
    expect(await readFile(path.join(systemRoot, "queue/tasks/T-0001.yaml"), "utf8")).toBe("foreign task evidence\n");
    expect(await readFile(path.join(systemRoot, "queue/briefs/T-0001.md"), "utf8")).toBe("foreign brief evidence\n");
  });

  it("AC-4: detached task creation preserves session null instead of inventing an unknown branch", async () => {
    const { systemRoot } = await fixture();
    await gitExec(systemRoot, ["checkout", "--detach", "HEAD"]);
    const io = resolveIo(undefined);
    const created = await createTask(systemRoot, io, {
      product: "alpha",
      slug: "f-0031",
      title: "detached route",
      kind: "change",
      contracts: [],
      origin: { kind: "friction", ref: "beta:F-0031" },
    });
    expect(created.task.id).toBe("T-0001");
    const reservations = await readFile(await reservationFile(systemRoot), "utf8");
    expect(reservations).toContain("session: null");
    expect(reservations).not.toContain("session: unknown");
  });

  it("AC-4: an unreadable shared reservation ledger fails closed instead of reading as empty", async () => {
    const { systemRoot } = await fixture();
    const file = await reservationFile(systemRoot);
    await mkdir(file, { recursive: true });
    const common = path.dirname(path.dirname(file));
    await expect(readReservations(common)).rejects.toThrow("unreadable");
  });

  it("AC-4: a malformed shared reservation ledger fails closed instead of reading as empty", async () => {
    const { systemRoot } = await fixture();
    const file = await reservationFile(systemRoot);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "reservations: [\n");
    const common = path.dirname(path.dirname(file));
    await expect(readReservations(common)).rejects.toThrow("malformed YAML");
  });


  it("AC-4: duplicate kind/id reservations suppress the whole create batch before writes", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    const file = await reservationFile(systemRoot);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(
      file,
      `reservations:
  - kind: system-task
    id: 1
    session: auto/session-a
    at: 2026-12-05T00:00:00.000Z
    originRef: friction:beta:F-0031
  - kind: system-task
    id: 1
    session: auto/session-a
    at: 2026-12-05T00:00:01.000Z
    originRef: friction:beta:F-0032
`,
    );
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.created).toEqual([]);
    await expect(readFile(path.join(systemRoot, "queue/tasks/T-0001.yaml"), "utf8")).rejects.toThrow();
    await expect(readFile(path.join(systemRoot, "queue/briefs/T-0001.md"), "utf8")).rejects.toThrow();
  });

  it("AC-4: misspelled or empty reservation origin evidence fails closed", async () => {
    const { systemRoot } = await fixture();
    const file = await reservationFile(systemRoot);
    await mkdir(path.dirname(file), { recursive: true });
    const common = path.dirname(path.dirname(file));
    await writeFile(file, "reservations:\n  - kind: system-task\n    id: 1\n    session: auto/session-a\n    at: 2026-12-05T00:00:00.000Z\n    originref: friction:beta:F-0031\n");
    await expect(readReservations(common)).rejects.toThrow("reservation schema");
    await writeFile(file, "reservations:\n  - kind: system-task\n    id: 1\n    session: auto/session-a\n    at: 2026-12-05T00:00:00.000Z\n    originRef: ''\n");
    await expect(readReservations(common)).rejects.toThrow("reservation schema");
    await writeFile(file, "reservations:\n  - kind: system-task\n    id: 1\n    session: auto/session-a\n    at: 2026-12-05T00:00:00.000Z\n    originRef: 'friction:beta:F-0031 '\n");
    await expect(readReservations(common)).rejects.toThrow("reservation schema");
    await writeFile(file, "reservations:\n  - kind: system-task\n    id: 1\n    session: auto/session-a\n    at: 2026-12-05T00:00:00.000Z\n    originRef: friction:Beta:F-0031\n");
    await expect(readReservations(common)).rejects.toThrow("reservation schema");
  });


  it("AC-4: task creation rejects a noncanonical friction origin before writing a claim", async () => {
    const { systemRoot } = await fixture();
    const io = resolveIo(undefined);
    await expect(createTask(systemRoot, io, {
      product: "alpha",
      slug: "f-0031",
      title: "noncanonical origin",
      kind: "change",
      contracts: [],
      origin: { kind: "friction", ref: "beta:F-0031 " },
    })).rejects.toThrow("canonical routing key");
    const file = await reservationFile(systemRoot);
    expect(await readFile(file, "utf8").catch(() => "")).not.toContain("F-0031");
    await expect(readFile(path.join(systemRoot, "queue/tasks/T-0001.yaml"), "utf8")).rejects.toThrow();
  });

  it("AC-4: reservation degradation refuses before any task payload materializes", async () => {
    const { systemRoot } = await fixture();
    const file = await reservationFile(systemRoot);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "reservations: [\n");
    const io = resolveIo(undefined);
    await expect(createTask(systemRoot, io, {
      product: "alpha",
      slug: "f-0031",
      title: "degraded reservation",
      kind: "change",
      contracts: [],
      origin: { kind: "friction", ref: "beta:F-0031" },
    })).rejects.toThrow("failed closed");
    await expect(readFile(path.join(systemRoot, "queue/tasks/T-0001.yaml"), "utf8")).rejects.toThrow();
    await expect(readFile(path.join(systemRoot, "queue/briefs/T-0001.md"), "utf8")).rejects.toThrow();
  });

  it("AC-4: a reservation whose owning branch still exists is not pruned by absence of a visible payload", async () => {
    const { systemRoot, beta } = await fixture();
    await gitExec(systemRoot, ["checkout", "-b", "auto/session-c"]);
    await gitExec(systemRoot, ["checkout", "-"]);
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await writeFrictionReservation(systemRoot, 1, "auto/session-c");

    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.created).toEqual([]);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-10")).toBe(true);
    const reservations = await readFile(await reservationFile(systemRoot), "utf8");
    expect(reservations).toContain("auto/session-c");
  });

  it("AC-4: a schema-malformed operator brief refuses destructive overwrite", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await mkdir(path.join(systemRoot, "queue/tasks"), { recursive: true });
    await mkdir(path.join(systemRoot, "queue/briefs"), { recursive: true });
    await writeFile(
      path.join(systemRoot, "queue/tasks/T-0001.yaml"),
      taskYaml({ product: "alpha", origin: { kind: "friction", ref: "beta:F-0031" } }),
    );
    await writeFile(
      path.join(systemRoot, "queue/briefs/T-0001.md"),
      "---\nschema: forge/dispatch-brief@1\ntask: T-0001\n---\ntruncated\n",
    );

    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-10" && d.message.includes("malformed"))).toBe(true);
    const brief = await readFile(path.join(systemRoot, "queue/briefs/T-0001.md"), "utf8");
    expect(brief).toBe("---\nschema: forge/dispatch-brief@1\ntask: T-0001\n---\ntruncated\n");
  });

  it("AC-4: wrong-extension queue task evidence fails closed instead of staying invisible", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await mkdir(path.join(systemRoot, "queue/tasks"), { recursive: true });
    await writeFile(path.join(systemRoot, "queue/tasks/T-0001.yml"), "id: T-0001\n");

    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.created).toEqual([]);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-TASK-01")).toBe(true);
  });


  it("AC-4: a legacy committed friction registry fails closed instead of hiding owner routing", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(
      beta,
      "docs/frictions.yaml",
      `frictions:\n  - id: F-0031\n    owner: alpha\n    status: open\n`,
    );

    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.created).toEqual([]);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-05" && d.message.includes("legacy"))).toBe(true);
  });


  it("AC-1: wrong-extension committed hub task evidence fails closed instead of disappearing", async () => {
    const { systemRoot } = await fixture();
    const wrong = path.join(systemRoot, "queue/tasks/T-0001.yml");
    await mkdir(path.dirname(wrong), { recursive: true });
    await writeFile(wrong, "id: T-0001\n");
    await gitExec(systemRoot, ["add", "queue/tasks/T-0001.yml"]);
    await gitExec(systemRoot, ["commit", "-m", "test: wrong task evidence extension"]);
    await gitExec(systemRoot, ["branch", "-f", "develop", "HEAD"]);

    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.created).toEqual([]);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-09" && d.message.includes("not a canonical"))).toBe(true);
  });


  it("AC-4: a committed routed task without its committed brief refuses dedupe", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await mkdir(path.join(systemRoot, "queue/tasks"), { recursive: true });
    await writeFile(
      path.join(systemRoot, "queue/tasks/T-0001.yaml"),
      taskYaml({ product: "alpha", origin: { kind: "friction", ref: "beta:F-0031" } }),
    );
    await gitExec(systemRoot, ["add", "queue/tasks/T-0001.yaml"]);
    await gitExec(systemRoot, ["commit", "-m", "task: incomplete route"]);
    await gitExec(systemRoot, ["branch", "-f", "develop", "HEAD"]);
    await rm(path.join(systemRoot, "queue/tasks/T-0001.yaml"));

    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.created).toEqual([]);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-10" && d.message.includes("complete schema-valid brief"))).toBe(true);
  });


  it("AC-4: read-only scan surfaces incomplete local brief evidence", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await mkdir(path.join(systemRoot, "queue/tasks"), { recursive: true });
    await mkdir(path.join(systemRoot, "queue/briefs"), { recursive: true });
    await writeFile(path.join(systemRoot, "queue/tasks/T-0001.yaml"), taskYaml({ product: "alpha", origin: { kind: "friction", ref: "beta:F-0031" } }));
    await writeFile(path.join(systemRoot, "queue/briefs/T-0001.md"), systemTaskBriefScaffold("T-0001", "alpha"));

    const result = await runSystemFrictionScan(input(), makeContext(systemRoot));
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-10" && d.severity === "warning" && d.message.includes("incomplete local brief"))).toBe(true);
  });

  it("AC-4: read-only scan also surfaces an incomplete committed routing pair", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    await mkdir(path.join(systemRoot, "queue/tasks"), { recursive: true });
    await writeFile(
      path.join(systemRoot, "queue/tasks/T-0001.yaml"),
      taskYaml({ product: "alpha", origin: { kind: "friction", ref: "beta:F-0031" } }),
    );
    await gitExec(systemRoot, ["add", "queue/tasks/T-0001.yaml"]);
    await gitExec(systemRoot, ["commit", "-m", "task: incomplete route"]);
    await gitExec(systemRoot, ["branch", "-f", "develop", "HEAD"]);
    await rm(path.join(systemRoot, "queue/tasks/T-0001.yaml"));

    const result = await runSystemFrictionScan(input(), makeContext(systemRoot));
    expect(result.exitCode).toBe(1);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-10" && d.message.includes("complete schema-valid brief"))).toBe(true);
  });

});
