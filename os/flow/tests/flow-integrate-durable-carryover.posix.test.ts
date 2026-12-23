/*
<MODULE_CONTRACT>
<purpose>F-0495/F-0065 — the generic durable-evidence carry-over preserves
non-mission ignored evidence into the primary checkout before teardown removal:
content files copy absence-checked (CAS verification), jsonl journals line-merge
without duplication, sources drop so the scan no longer blocks, and the swept
paths surface in the teardown report and journal.</purpose>
<non-goals><item>Mission relocation and task payload preservation are owned by their dedicated machinery and covered elsewhere.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0495: durable-evidence carry-over acceptance probes</item></CHANGE_SUMMARY>
*/

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function governedRepo(): Promise<string> {
  const repo = await initRepo({ prefix: "durable-carryover-" });
  dirs.push(repo);
  await writeFile(
    join(repo, "forge.yaml"),
    [
      "schema: forge/config@1",
      "project:",
      "  name: fixture",
      "paths: {}",
      "bindings:",
      "  schema: forge/bindings@1",
      "  commands: {}",
      "  paths:",
      "    reviewsDir: docs/reviews",
      "    durableEvidence:",
      "      - .werkstatt/artifacts",
      "      - storage/datasets",
      "",
    ].join("\n"),
  );
  const { appendFile } = await import("node:fs/promises");
  await appendFile(join(repo, ".gitignore"), ".werkstatt/\nstorage/\n.agents/jots/\n");
  await gitExec(repo, ["add", "forge.yaml"]);
  await gitExec(repo, ["add", "-f", ".gitignore"]);
  await gitExec(repo, ["commit", "-m", "governed fixture"]);
  await gitExec(repo, ["branch", "develop", "HEAD"]);
  await gitExec(repo, ["switch", "develop"]);
  return repo;
}

describe("flow.integrate durable-evidence carry-over (F-0495)", () => {
  it("CAS-shaped objects copy absence-checked, jsonl line-merges, sources drop, report surfaces the sweep", async () => {
    const repo = await governedRepo();
    // Pre-seed the primary counterpart of the ledger with one line — the
    // merge must append only the missing line, never duplicate.
    await mkdir(join(repo, "storage/datasets/axiom-test-ledger"), { recursive: true });
    await writeFile(join(repo, "storage/datasets/axiom-test-ledger/ledger.jsonl"), '{"n":1}\n');

    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session", slug: "carryover", brief: null, owner: null, dryRun: false, now: NOW,
    });
    expect(session.opened).toBe(true);
    dirs.push(session.worktree!);
    await writeFile(join(session.worktree!, "candidate.txt"), "payload\n");
    await gitExec(session.worktree!, ["add", "candidate.txt"]);
    expect((await gitExec(session.worktree!, ["commit", "-m", "candidate"])).exitCode).toBe(0);

    // Ignored durable evidence in the session worktree: a CAS-shaped object
    // and a ledger that shares one line with the primary plus one new line.
    await mkdir(join(session.worktree!, ".werkstatt/artifacts/releases/sha256/ab"), { recursive: true });
    await writeFile(join(session.worktree!, ".werkstatt/artifacts/releases/sha256/ab/casobject"), "cas-bytes");
    await mkdir(join(session.worktree!, "storage/datasets/axiom-test-ledger"), { recursive: true });
    await writeFile(join(session.worktree!, "storage/datasets/axiom-test-ledger/ledger.jsonl"), '{"n":1}\n{"n":2}\n');

    const result = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!, dryRun: false, now: NOW,
    });

    expect(result.integrated, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.cleanedUp, JSON.stringify(result.diagnostics)).toBe(true);

    // The CAS object landed in the primary at the same repo-relative path.
    const cas = await readFile(join(repo, ".werkstatt/artifacts/releases/sha256/ab/casobject"), "utf8");
    expect(cas).toBe("cas-bytes");
    // The ledger line-merged: both lines exactly once, primary pre-seed kept.
    const ledger = (await readFile(join(repo, "storage/datasets/axiom-test-ledger/ledger.jsonl"), "utf8"))
      .split("\n").filter((line) => line.trim().length > 0);
    expect(ledger).toEqual(['{"n":1}', '{"n":2}']);
    // The report surfaces the swept paths.
    const swept = result.teardown?.durableEvidenceSwept ?? [];
    expect(swept.some((p) => p.includes("casobject")), JSON.stringify(result.teardown)).toBe(true);
    expect(swept.some((p) => p.includes("ledger.jsonl"))).toBe(true);
  }, 60_000);


  it(".agents/jots/ is built-in durable evidence: ndjson line-merges into the primary and teardown does not refuse it", async () => {
    const repo = await governedRepo();
    await mkdir(join(repo, ".agents/jots"), { recursive: true });
    await writeFile(join(repo, ".agents/jots/direct-main.ndjson"), '{"n":1}\n');

    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session", slug: "carryover-jots", brief: null, owner: null, dryRun: false, now: NOW,
    });
    expect(session.opened).toBe(true);
    dirs.push(session.worktree!);
    await writeFile(join(session.worktree!, "candidate.txt"), "payload\n");
    await gitExec(session.worktree!, ["add", "candidate.txt"]);
    expect((await gitExec(session.worktree!, ["commit", "-m", "candidate"])).exitCode).toBe(0);
    await mkdir(join(session.worktree!, ".agents/jots"), { recursive: true });
    await writeFile(join(session.worktree!, ".agents/jots/direct-main.ndjson"), '{"n":1}\n{"n":2}\n{"n":3}');

    const result = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!, dryRun: false, now: NOW,
    });

    expect(result.integrated, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.cleanedUp, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.diagnostics.some((d) => d.ruleId === "FLOW-INT-04" && d.message.includes(".agents/jots"))).toBe(false);
    const journal = (await readFile(join(repo, ".agents/jots/direct-main.ndjson"), "utf8"))
      .split("\n").filter((line) => line.trim().length > 0);
    expect(journal).toEqual(['{"n":1}', '{"n":2}']);
    expect(await readFile(join(repo, ".agents/jots/direct-main.ndjson"), "utf8")).not.toContain('{"n":3}');
    expect((result.teardown?.durableEvidenceSwept ?? []).some((p) => p.includes(".agents/jots/direct-main.ndjson"))).toBe(true);
  }, 60_000);

  it("an unrecognized ignored path still refuses — the fail-safe default is unchanged", async () => {
    const repo = await governedRepo();
    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session", slug: "carryover-protected", brief: null, owner: null, dryRun: false, now: NOW,
    });
    expect(session.opened).toBe(true);
    dirs.push(session.worktree!);
    await writeFile(join(session.worktree!, "candidate.txt"), "payload\n");
    await gitExec(session.worktree!, ["add", "candidate.txt"]);
    expect((await gitExec(session.worktree!, ["commit", "-m", "candidate"])).exitCode).toBe(0);
    // Undeclared, unrecognized ignored state — protected, must still refuse.
    await mkdir(join(session.worktree!, ".werkstatt/mystery"), { recursive: true });
    await writeFile(join(session.worktree!, ".werkstatt/mystery/blob.bin"), "payload");

    const result = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!, dryRun: false, now: NOW,
    });

    expect(result.cleanedUp).toBe(false);
    const refusal = result.diagnostics.find((d) => d.ruleId === "FLOW-INT-04");
    expect(refusal, JSON.stringify(result.diagnostics)).toBeDefined();
    expect(refusal!.message).toContain(".werkstatt/mystery");
  }, 60_000);

  it("a divergent primary counterpart refuses fail-closed and keeps the workpiece copy", async () => {
    const repo = await governedRepo();
    // Primary already carries DIFFERENT bytes at the evidence path — the
    // absence check alone would silently drop the workpiece copy.
    await mkdir(join(repo, "storage/datasets/axiom-test-ledger"), { recursive: true });
    await writeFile(join(repo, "storage/datasets/axiom-test-ledger/snapshot.bin"), "primary-bytes");

    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session", slug: "carryover-conflict", brief: null, owner: null, dryRun: false, now: NOW,
    });
    expect(session.opened).toBe(true);
    dirs.push(session.worktree!);
    await writeFile(join(session.worktree!, "candidate.txt"), "payload\n");
    await gitExec(session.worktree!, ["add", "candidate.txt"]);
    expect((await gitExec(session.worktree!, ["commit", "-m", "candidate"])).exitCode).toBe(0);
    await mkdir(join(session.worktree!, "storage/datasets/axiom-test-ledger"), { recursive: true });
    await writeFile(join(session.worktree!, "storage/datasets/axiom-test-ledger/snapshot.bin"), "workpiece-bytes");

    const result = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!, dryRun: false, now: NOW,
    });

    expect(result.cleanedUp).toBe(false);
    const refusal = result.diagnostics.find((d) => d.ruleId === "FLOW-INT-04");
    expect(refusal, JSON.stringify(result.diagnostics)).toBeDefined();
    expect(refusal!.message).toContain("evidence conflict");
    expect(refusal!.message).toContain("snapshot.bin");
    // Fail-closed: the workpiece copy survives untouched for manual preservation.
    const survivor = await readFile(join(session.worktree!, "storage/datasets/axiom-test-ledger/snapshot.bin"), "utf8");
    expect(survivor).toBe("workpiece-bytes");
  }, 60_000);

  it("the dry-run predicts the carry-over instead of a false teardown refusal", async () => {
    const repo = await governedRepo();
    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session", slug: "carryover-dryrun", brief: null, owner: null, dryRun: false, now: NOW,
    });
    expect(session.opened).toBe(true);
    dirs.push(session.worktree!);
    await writeFile(join(session.worktree!, "candidate.txt"), "payload\n");
    await gitExec(session.worktree!, ["add", "candidate.txt"]);
    expect((await gitExec(session.worktree!, ["commit", "-m", "candidate"])).exitCode).toBe(0);
    await mkdir(join(session.worktree!, "storage/datasets/axiom-test-ledger"), { recursive: true });
    await writeFile(join(session.worktree!, "storage/datasets/axiom-test-ledger/ledger.jsonl"), "{\"n\":1}\n");

    const result = await integrateFlowBranch(repo, ambientIo, {
      branch: session.branch!, dryRun: true, now: NOW,
    });

    const gate = result.preflight?.gates.find((g) => g.gate === "teardown-safety");
    expect(gate?.verdict, JSON.stringify(result.preflight?.gates)).toBe("pass");
    expect(gate?.message).toContain("carry over");
    // No predictive FLOW-INT-04 warning — durable evidence is not a predicted refuser.
    const predicted = result.diagnostics.filter(
      (d) => d.ruleId === "FLOW-INT-04" && (d.data as { predictive?: boolean } | undefined)?.predictive === true,
    );
    expect(predicted.length, JSON.stringify(result.diagnostics)).toBe(0);
  }, 60_000);
});
