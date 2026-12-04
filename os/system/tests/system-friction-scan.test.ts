/*
<MODULE_CONTRACT>
<purpose>Tests for system.friction.scan (RFC-0028): committed cross-product
frictions produce owner proposals, worktree-only records stay invisible,
--create deduplicates by friction origin, and unknown owners refuse routing.</purpose>
<non-goals><item>Friction schema vocabulary coverage lives in friction-add/validate tests.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0028: ownership-aware friction federation scan tests</item></CHANGE_SUMMARY>
*/

// @vitest-environment node

import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { resolveIo } from "../../../src/utils/io.ts";
import { gitExec } from "../../flow/tests/helpers.ts";
import { runSystemFrictionScan } from "../handlers/system-friction-scan.ts";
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
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(0);
    expect(result.data!.diagnostics.some((d) => d.ruleId === "SYSTEM-FRICTION-07")).toBe(true);
    expect(result.data!.created).toEqual([]);
  });

  it("AC-1: rescan repairs an interrupted scaffold brief instead of preserving it forever", async () => {
    const { systemRoot, beta } = await fixture();
    await commitFile(beta, "docs/frictions/F-0031.yaml", FRICTION("F-0031", "alpha"));
    const first = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(first.data!.created).toEqual(["T-0001"]);
    const io = resolveIo(undefined);
    await writeFile(
      path.join(systemRoot, "queue/briefs/T-0001.md"),
      `---
schema: forge/dispatch-brief@1
task: T-0001
product: alpha
goal: "TODO: describe the task goal"
acceptance: []
constraints: []
---
`,
    );

    const second = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(second.exitCode).toBe(0);
    const brief = await readBrief(systemRoot, io, "T-0001");
    expect(brief?.content).not.toContain("TODO: describe the task goal");
    expect(brief?.content).toContain("beta/F-0031");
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
    await gitExec(systemRoot, ["add", "queue/tasks/T-0001.yaml"]);
    await gitExec(systemRoot, ["commit", "-m", "task: route beta friction"]);
    await gitExec(systemRoot, ["branch", "-f", "develop", "HEAD"]);
    await rm(path.join(systemRoot, "queue/tasks/T-0001.yaml"));
    const result = await runSystemFrictionScan(input({ create: true }), makeContext(systemRoot));
    expect(result.exitCode).toBe(0);
    expect(result.data!.created).toEqual([]);
    expect(result.data!.proposals[0]?.taskId).toBe("T-0001");
  });
});
