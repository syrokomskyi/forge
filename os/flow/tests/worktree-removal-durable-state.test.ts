/*
<MODULE_CONTRACT>
<purpose>RFC-0035 AC-1..AC-9 — mission durable-state protection at shared worktree-removal call sites: open/unreadable/conflicting missions refuse WT-GATE-01, closed missions relocate to the primary checkout, overrides are explicit and journalled, and no-mission removal stays quiet.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0035: durable-state removal acceptance probes</item></CHANGE_SUMMARY>
*/

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { discardFlowBranch } from "../handlers/flow-discard.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { commonGitDir, readJournal } from "../registry.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function governedRepo(): Promise<string> {
  const repo = await initRepo({ prefix: "durable-state-" });
  dirs.push(repo);
  await writeFile(join(repo, "forge.yaml"), 'schema: forge/config@1\nproject:\n  name: fixture\npaths: {}\nbindings:\n  schema: forge/bindings@1\n  commands: {}\n  paths:\n    reviewsDir: docs/reviews\n');
  await gitExec(repo, ["add", "forge.yaml"]);
  await gitExec(repo, ["commit", "-m", "governed fixture"]);
  await gitExec(repo, ["branch", "develop", "HEAD"]);
  await gitExec(repo, ["switch", "develop"]);
  return repo;
}

async function openSession(repo: string, slug: string) {
  const opened = await openFlowBranch(repo, ambientIo, {
    kind: "session", slug, brief: null, owner: null, dryRun: false, now: NOW,
  });
  expect(opened.opened).toBe(true);
  dirs.push(opened.worktree!);
  await writeFile(join(opened.worktree!, ".gitignore"), "missions/\n");
  await writeFile(join(opened.worktree!, "candidate.txt"), `${slug}\n`);
  await gitExec(opened.worktree!, ["add", ".gitignore", "candidate.txt"]);
  expect((await gitExec(opened.worktree!, ["commit", "-m", "candidate"])).exitCode).toBe(0);
  return opened;
}

async function writeMission(root: string, id: string, state = "closed", manifest = true): Promise<void> {
  await mkdir(join(root, "missions", id), { recursive: true });
  if (manifest) await writeFile(join(root, "missions", id, "mission.yaml"), `state: ${state}\n`);
  await writeFile(join(root, "missions", id, "evidence.txt"), `${id} evidence\n`);
}

async function integrate(repo: string, branch: string, allow = false) {
  return integrateFlowBranch(repo, ambientIo, {
    branch, dryRun: false, now: NOW, allowDurableStateRemoval: allow,
  });
}

async function discard(repo: string, branch: string, allow = false) {
  return discardFlowBranch(repo, ambientIo, {
    branch,
    reason: "durable-state probe",
    dirty: false,
    dryRun: false,
    now: NOW,
    allowDurableStateRemoval: allow,
  });
}

describe("worktree removal durable state (RFC-0035)", () => {
  it("AC-1: an open mission refuses removal with WT-GATE-01 naming the mission id", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "open-mission-guard");
    await writeMission(session.worktree!, "m-open", "open");

    const data = await integrate(repo, session.branch!);

    expect(data.integrated).toBe(false);
    expect(data.diagnostics[0]?.ruleId).toBe("WT-GATE-01");
    expect(data.diagnostics[0]?.message).toContain("m-open");
    expect(await ambientIo.exists(join(session.worktree!, "missions/m-open/mission.yaml"))).toBe(true);
  }, 30_000);

  it("AC-2: a mission directory without readable mission.yaml refuses instead of being treated safe", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "unreadable-mission");
    await writeMission(session.worktree!, "m-missing", "closed", false);

    const data = await discard(repo, session.branch!);

    expect(data.discarded).toBe(false);
    expect(data.diagnostics[0]?.ruleId).toBe("WT-GATE-01");
    expect(data.diagnostics[0]?.message).toContain("no readable mission.yaml");
    expect(await ambientIo.exists(join(session.worktree!, "missions/m-missing/evidence.txt"))).toBe(true);
  }, 20_000);

  it("AC-3: a closed mission is moved into the primary checkout before integrate removes the worktree", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "closed-mission-relocate");
    await writeMission(session.worktree!, "m-closed", "closed");

    const data = await integrate(repo, session.branch!);

    expect(data.integrated, JSON.stringify(data.diagnostics)).toBe(true);
    expect(data.cleanedUp, JSON.stringify(data.diagnostics)).toBe(true);
    expect(await ambientIo.exists(join(repo, "missions/m-closed/mission.yaml"))).toBe(true);
    expect((await readFile(join(repo, "missions/m-closed/evidence.txt"), "utf8")).trim()).toBe("m-closed evidence");
    expect(data.teardown?.durableStateRelocated.some((item) => item.id === "m-closed")).toBe(true);
    const journal = await readJournal(ambientIo, await commonGitDir(ambientIo, repo));
    expect(journal.some((event) => event.event === "durable-state-relocated" && event.missions?.includes("m-closed"))).toBe(true);
  }, 30_000);

  it("AC-4: an existing primary mission target refuses and leaves both directories unchanged", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "mission-target-exists");
    await writeMission(session.worktree!, "m-conflict", "closed");
    await writeMission(repo, "m-conflict", "closed");
    await writeFile(join(repo, "missions/m-conflict/evidence.txt"), "primary copy\n");

    const data = await integrate(repo, session.branch!);

    expect(data.cleanedUp).toBe(false);
    expect(data.diagnostics.find((item) => item.ruleId === "WT-GATE-01")?.message).toContain("already exists");
    expect(await ambientIo.exists(join(session.worktree!, "missions/m-conflict/evidence.txt"))).toBe(true);
    expect((await readFile(join(repo, "missions/m-conflict/evidence.txt"), "utf8")).trim()).toBe("primary copy");
  }, 30_000);

  it("AC-5: the explicit override removes an open mission and journals durable-state-override", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "mission-override");
    await writeMission(session.worktree!, "m-override", "open");

    const data = await discard(repo, session.branch!, true);

    expect(data.discarded, JSON.stringify(data.diagnostics)).toBe(true);
    expect(data.diagnostics.some((item) => item.ruleId === "WT-GATE-01" && item.severity === "warning")).toBe(true);
    expect(await ambientIo.exists(join(session.worktree!, "missions/m-override"))).toBe(false);
    const journal = await readJournal(ambientIo, await commonGitDir(ambientIo, repo));
    expect(journal.some((event) => event.event === "durable-state-override" && event.missions?.includes("m-override"))).toBe(true);
  }, 20_000);

  it("AC-6/AC-7: no missions proceeds quietly, while discard refuses an open mission without override", async () => {
    const repo = await governedRepo();
    const clean = await openSession(repo, "no-missions");
    const cleanResult = await discard(repo, clean.branch!);
    expect(cleanResult.discarded, JSON.stringify(cleanResult.diagnostics)).toBe(true);
    expect(cleanResult.diagnostics.filter((item) => item.ruleId === "WT-GATE-01")).toEqual([]);

    const held = await openSession(repo, "discard-open-mission");
    await writeMission(held.worktree!, "m-held", "open");
    const refused = await discard(repo, held.branch!);
    expect(refused.discarded).toBe(false);
    expect(refused.diagnostics[0]?.ruleId).toBe("WT-GATE-01");
    expect(refused.diagnostics[0]?.message).toContain("m-held");
    expect(await ambientIo.exists(join(held.worktree!, "missions/m-held/mission.yaml"))).toBe(true);
  }, 25_000);

  it("F-0544: a session archive tree merges leaf-by-leaf into the primary archive at teardown", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "archive-tree-merge");
    await mkdir(join(session.worktree!, "missions/archive/aborted/m-aborted"), { recursive: true });
    await writeFile(join(session.worktree!, "missions/archive/aborted/m-aborted/mission.yaml"), "state: aborted\n");
    await writeFile(join(session.worktree!, "missions/archive/aborted/m-aborted/evidence.txt"), "aborted evidence\n");

    const data = await integrate(repo, session.branch!);

    expect(data.integrated, JSON.stringify(data.diagnostics)).toBe(true);
    expect(data.cleanedUp, JSON.stringify(data.diagnostics)).toBe(true);
    expect(await ambientIo.exists(join(repo, "missions/archive/aborted/m-aborted/mission.yaml"))).toBe(true);
    expect((await readFile(join(repo, "missions/archive/aborted/m-aborted/evidence.txt"), "utf8")).trim()).toBe("aborted evidence");
    expect(data.teardown?.durableStateRelocated.some((item) => item.id === "archive/aborted/m-aborted")).toBe(true);
  }, 30_000);

  it("F-0544: an archive leaf conflict refuses and leaves both copies unchanged", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "archive-leaf-conflict");
    await mkdir(join(session.worktree!, "missions/archive/aborted/m-dup"), { recursive: true });
    await writeFile(join(session.worktree!, "missions/archive/aborted/m-dup/mission.yaml"), "state: aborted\n");
    await mkdir(join(repo, "missions/archive/aborted/m-dup"), { recursive: true });
    await writeFile(join(repo, "missions/archive/aborted/m-dup/mission.yaml"), "state: aborted\n");
    await writeFile(join(repo, "missions/archive/aborted/m-dup/evidence.txt"), "primary copy\n");

    const data = await integrate(repo, session.branch!);

    expect(data.cleanedUp).toBe(false);
    expect(data.diagnostics.find((item) => item.ruleId === "WT-GATE-01")?.message).toContain("already exists");
    expect(await ambientIo.exists(join(session.worktree!, "missions/archive/aborted/m-dup/mission.yaml"))).toBe(true);
    expect((await readFile(join(repo, "missions/archive/aborted/m-dup/evidence.txt"), "utf8")).trim()).toBe("primary copy");
  }, 30_000);

  it("F-0544: a corrupt archive leaf (no mission.yaml) refuses as unreadable durable evidence", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "archive-leaf-corrupt");
    await mkdir(join(session.worktree!, "missions/archive/aborted/m-broken"), { recursive: true });
    await writeFile(join(session.worktree!, "missions/archive/aborted/m-broken/evidence.txt"), "orphaned\n");

    const data = await integrate(repo, session.branch!);

    // The corrupt leaf is teardown evidence, not integration content — the
    // merge lands and the removal guard refuses cleanup, matching the
    // production WT-GATE-01 semantics the archive-awareness repairs.
    expect(data.cleanedUp).toBe(false);
    expect(data.diagnostics.some((item) => item.ruleId === "WT-GATE-01" && item.message.includes("no readable mission.yaml"))).toBe(true);
    expect(await ambientIo.exists(join(session.worktree!, "missions/archive/aborted/m-broken/evidence.txt"))).toBe(true);
  }, 30_000);

  it("F-0544: an empty archive skeleton proceeds quietly", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "archive-empty-skeleton");
    await mkdir(join(session.worktree!, "missions/archive/aborted"), { recursive: true });

    const data = await discard(repo, session.branch!);

    expect(data.discarded, JSON.stringify(data.diagnostics)).toBe(true);
    expect(data.diagnostics.filter((item) => item.ruleId === "WT-GATE-01")).toEqual([]);
  }, 20_000);

  it("AC-8/AC-9: discard reaches the shared guard and the operator docs name the override", async () => {
    const discardSource = await readFile(join(process.cwd(), "os/flow/handlers/flow-discard.ts"), "utf8");
    expect(discardSource).toContain("assertDurableStateSafeToRemove");
    const docs = await readFile(join(process.cwd(), "../forge/docs/branch-model.md"), "utf8").catch(async () =>
      readFile(join(process.cwd(), "docs/branch-model.md"), "utf8"),
    );
    expect(docs).toContain("--allow-durable-state-removal");
  });
});
