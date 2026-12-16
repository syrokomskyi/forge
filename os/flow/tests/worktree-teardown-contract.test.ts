/*
<MODULE_CONTRACT>
<purpose>RFC-0034 AC-1..AC-9 — worktree teardown as a reported contract phase:
the integrate event is journaled before teardown, residents are stopped and
recorded, session memory and counters carry into the primary, leftover
directories are removed with FLOW-INT-30, the envelope exposes the outcome
object, and already-integrated reruns resume teardown instead of claiming a
clean bill.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0034: teardown contract acceptance probes</item></CHANGE_SUMMARY>
*/

import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { commonGitDir, readJournal } from "../registry.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const dirs: string[] = [];
const children: ChildProcess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill("SIGKILL"); } catch { /* fixture already exited */ }
    }
  }
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function governedRepo(ignore?: string): Promise<string> {
  const repo = await initRepo({ prefix: "teardown-contract-" });
  dirs.push(repo);
  await writeFile(join(repo, "forge.yaml"), 'schema: forge/config@1\nproject:\n  name: fixture\npaths: {}\nbindings:\n  schema: forge/bindings@1\n  commands: {}\n  paths:\n    reviewsDir: docs/reviews\n');
  // Append, never overwrite — initRepo's installFakePrimaryForge plants a
  // self-ignoring .gitignore covering node_modules/ and docs/.index/. The
  // file is force-added and committed because git worktree add materializes
  // only committed content: an uncommitted .gitignore never reaches the
  // session worktree, so worktree-local ignored state would read as dirt.
  if (ignore !== undefined) {
    const { appendFile } = await import("node:fs/promises");
    await appendFile(join(repo, ".gitignore"), ignore);
  }
  await gitExec(repo, ["add", "forge.yaml"]);
  await gitExec(repo, ["add", "-f", ".gitignore"]);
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
  await writeFile(join(opened.worktree!, "candidate.txt"), `${slug}\n`);
  await gitExec(opened.worktree!, ["add", "candidate.txt"]);
  expect((await gitExec(opened.worktree!, ["commit", "-m", "candidate"])).exitCode).toBe(0);
  return opened;
}

async function integrate(repo: string, branch: string) {
  return integrateFlowBranch(repo, ambientIo, { branch, dryRun: false, now: NOW });
}

async function resident(cwd: string): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    ["-e", "process.stdout.write('ready');setInterval(()=>{},1000)"],
    { cwd, stdio: ["ignore", "pipe", "pipe"] },
  );
  children.push(child);
  await once(child.stdout!, "data");
  return child;
}

describe("worktree teardown contract (RFC-0034)", () => {
  it("AC-1: the integrate event is journaled before teardown with teardown pending, even when teardown then fails", async () => {
    const repo = await governedRepo();
    await mkdir(join(repo, "hooks"));
    await writeFile(join(repo, "hooks/worktree-teardown.sh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await gitExec(repo, ["add", "hooks/worktree-teardown.sh"]);
    await gitExec(repo, ["commit", "-m", "failing teardown hook"]);
    const session = await openSession(repo, "journal-ordering");

    const data = await integrate(repo, session.branch!);

    expect(data.integrated).toBe(true);
    expect(data.cleanedUp).toBe(false);
    const journal = await readJournal(ambientIo, await commonGitDir(ambientIo, repo));
    const integrateEvent = journal.find((e) => e.event === "integrate" && e.branch === session.branch);
    const teardownEvent = journal.find((e) => e.event === "integrate-teardown" && e.branch === session.branch);
    // The merge is a journaled fact even though the hook refused teardown.
    expect(integrateEvent).toBeDefined();
    expect(integrateEvent?.teardown).toBe("pending");
    expect(teardownEvent).toBeDefined();
    expect(teardownEvent?.teardown).toBe("failed");
    expect(journal.indexOf(integrateEvent!)).toBeLessThan(journal.indexOf(teardownEvent!));
  }, 30_000);

  it("AC-2: a resident process is stopped before removal and its pid and command are recorded", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "resident-stop");
    const child = await resident(session.worktree!);

    const data = await integrate(repo, session.branch!);

    expect(data.integrated).toBe(true);
    expect(data.cleanedUp).toBe(true);
    expect(await ambientIo.exists(session.worktree!)).toBe(false);
    const record = data.teardown?.residentProcesses.find((item) => item.pid === child.pid);
    expect(record).toBeDefined();
    expect(record?.command.length).toBeGreaterThan(0);
    expect(record?.stopped).not.toBe(false);
    // The process really is dead — not just reported.
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    expect(data.diagnostics.some((d) => d.ruleId === "FLOW-INT-31" && d.severity === "warning")).toBe(true);
  }, 30_000);

  it("AC-3: a memory file absent from the primary is swept to the same relative path before removal", async () => {
    const repo = await governedRepo(".agents/\n");
    const session = await openSession(repo, "memory-sweep");
    await mkdir(join(session.worktree!, ".agents/memory/daily"), { recursive: true });
    await writeFile(join(session.worktree!, ".agents/memory/daily/2026-12-16.md"), "session note\n");

    const data = await integrate(repo, session.branch!);

    expect(data.cleanedUp).toBe(true);
    expect(await readFile(join(repo, ".agents/memory/daily/2026-12-16.md"), "utf8")).toBe("session note\n");
    expect(data.teardown?.memorySwept).toContain(".agents/memory/daily/2026-12-16.md");
  }, 30_000);

  it("AC-4: worktree counters.jsonl lines append into the primary file", async () => {
    const repo = await governedRepo();
    await mkdir(join(repo, "docs/.index/checks"), { recursive: true });
    await writeFile(join(repo, "docs/.index/checks/counters.jsonl"), '{"n":1}\n');
    const session = await openSession(repo, "counters-merge");
    await mkdir(join(session.worktree!, "docs/.index/checks"), { recursive: true });
    await writeFile(join(session.worktree!, "docs/.index/checks/counters.jsonl"), '{"n":1}\n{"n":2}\n');

    const data = await integrate(repo, session.branch!);

    expect(data.cleanedUp).toBe(true);
    expect(await readFile(join(repo, "docs/.index/checks/counters.jsonl"), "utf8")).toBe('{"n":1}\n{"n":2}\n');
    expect(data.teardown?.countersJournalMerged).toBe(true);
  }, 30_000);

  it("AC-5+AC-6+AC-9: an already-integrated rerun with a surviving directory resumes teardown, removes the leftover and warns FLOW-INT-30", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "leftover-resume");
    const first = await integrate(repo, session.branch!);
    expect(first.cleanedUp).toBe(true);
    expect(await ambientIo.exists(session.worktree!)).toBe(false);

    // Simulate the F-0021 leftover: the shell reappears unregistered with content.
    await mkdir(session.worktree!, { recursive: true });
    await writeFile(join(session.worktree!, "junk.txt"), "recreated shell\n");
    expect(await ambientIo.exists(session.worktree!)).toBe(true);

    const rerun = await integrate(repo, session.branch!);

    expect(rerun.disposition).toBe("already-integrated");
    // AC-5: the leftover directory is gone.
    expect(await ambientIo.exists(session.worktree!)).toBe(false);
    expect(rerun.cleanedUp).toBe(true);
    // AC-6: the FLOW-INT-30 warning names the path.
    const warning = rerun.diagnostics.find((d) => d.ruleId === "FLOW-INT-30");
    expect(warning?.severity).toBe("warning");
    expect(warning?.message).toContain(session.worktree!);
  }, 30_000);

  it("AC-7: the envelope teardown object carries residentProcesses, memorySwept, countersJournalMerged and directoryRemoved", async () => {
    const repo = await governedRepo();
    const session = await openSession(repo, "outcome-shape");

    const data = await integrate(repo, session.branch!);

    expect(data.cleanedUp).toBe(true);
    expect(data.teardown).toBeDefined();
    expect(Array.isArray(data.teardown?.residentProcesses)).toBe(true);
    expect(Array.isArray(data.teardown?.memorySwept)).toBe(true);
    expect(typeof data.teardown?.countersJournalMerged).toBe("boolean");
    expect(data.teardown?.directoryRemoved).toBe(true);
    // cleanedUp equals directoryRemoved by contract.
    expect(data.cleanedUp).toBe(data.teardown?.directoryRemoved);
  }, 30_000);

  it("AC-8: a memory file whose counterpart exists in the primary leaves the primary bytes unchanged", async () => {
    const repo = await governedRepo(".agents/\n");
    await mkdir(join(repo, ".agents/memory/daily"), { recursive: true });
    await writeFile(join(repo, ".agents/memory/daily/2026-12-16.md"), "primary version\n");
    const session = await openSession(repo, "memory-no-overwrite");
    await mkdir(join(session.worktree!, ".agents/memory/daily"), { recursive: true });
    await writeFile(join(session.worktree!, ".agents/memory/daily/2026-12-16.md"), "worktree version\n");

    const data = await integrate(repo, session.branch!);

    expect(data.cleanedUp).toBe(true);
    expect(await readFile(join(repo, ".agents/memory/daily/2026-12-16.md"), "utf8")).toBe("primary version\n");
    expect(data.teardown?.memorySwept ?? []).not.toContain(".agents/memory/daily/2026-12-16.md");
  }, 30_000);
});
