/*
<MODULE_CONTRACT>
<purpose>F-0202 probes for the half-applied integration scan: journal pairing
semantics (pending/unresolved, failed, healed-by-retry), physical-remnant
verification, and the completion-exclusion contract a teardown retry depends
on. The de-facto complete case — journal pending but no surviving remnant —
must never fabricate a fleet-wide blockade.</purpose>
<non-goals><item>FLOW-INT-32 preflight wiring is covered through the integrate handler's own surface.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0202: scan probes</item></CHANGE_SUMMARY>
*/

// @vitest-environment node

import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../src/utils/io.ts";
import { appendJournal } from "./registry.ts";
import { scanHalfAppliedTeardowns } from "./teardown-priority.ts";
import { flowWorktreePath } from "./worktree-path.ts";

const tmpdirs: string[] = [];
afterEach(() => {
  while (tmpdirs.length > 0) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

function makeRepo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "forge-tp-"));
  tmpdirs.push(root);
  execFileSync("git", ["init", "-q", "-b", "develop"], { cwd: root });
  execFileSync("git", ["config", "user.email", "tp@example.invalid"], { cwd: root });
  execFileSync("git", ["config", "user.name", "tp"], { cwd: root });
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "seed"], { cwd: root });
  return root;
}

const SHA = "a".repeat(40);
const BRANCH = "auto/session-261229-01-alpha";

async function journalPending(repo: string, branch = BRANCH, sha = SHA): Promise<void> {
  await appendJournal(ambientIo, path.join(repo, ".git"), {
    event: "integrate",
    branch,
    sha,
    detail: "integrated into develop",
    teardown: "pending",
    at: "2026-12-29T10:00:00.000Z",
  });
}

async function journalResolution(repo: string, outcome: "completed" | "failed", branch = BRANCH, sha = SHA): Promise<void> {
  await appendJournal(ambientIo, path.join(repo, ".git"), {
    event: "integrate-teardown",
    branch,
    sha,
    detail: outcome === "completed" ? "teardown completed" : "teardown failed",
    teardown: outcome,
    at: "2026-12-29T10:01:00.000Z",
  });
}

function plantBranch(repo: string, branch = BRANCH): void {
  execFileSync("git", ["branch", branch], { cwd: root0(repo) });
}
const root0 = (repo: string) => repo;

function plantWorktreeDir(repo: string, branch = BRANCH): string {
  const dir = flowWorktreePath(repo, branch);
  mkdirSync(dir, { recursive: true });
  tmpdirs.push(dir);
  return dir;
}

describe("scanHalfAppliedTeardowns (F-0202)", () => {
  it("an empty journal carries no half-applied integrations", async () => {
    const repo = makeRepo();
    expect(await scanHalfAppliedTeardowns(repo, path.join(repo, ".git"), ambientIo)).toEqual([]);
  });

  it("pending + completed resolution is healed", async () => {
    const repo = makeRepo();
    plantBranch(repo);
    await journalPending(repo);
    await journalResolution(repo, "completed");
    expect(await scanHalfAppliedTeardowns(repo, path.join(repo, ".git"), ambientIo)).toEqual([]);
  });

  it("pending without resolution and a surviving branch is unresolved half-applied", async () => {
    const repo = makeRepo();
    plantBranch(repo);
    await journalPending(repo);
    const found = await scanHalfAppliedTeardowns(repo, path.join(repo, ".git"), ambientIo);
    expect(found).toHaveLength(1);
    expect(found[0]!.branch).toBe(BRANCH);
    expect(found[0]!.state).toBe("unresolved");
    expect(found[0]!.remnants).toContain("session branch");
  });

  it("a failed resolution keeps the debt as failed", async () => {
    const repo = makeRepo();
    plantBranch(repo);
    await journalPending(repo);
    await journalResolution(repo, "failed");
    const found = await scanHalfAppliedTeardowns(repo, path.join(repo, ".git"), ambientIo);
    expect(found).toHaveLength(1);
    expect(found[0]!.state).toBe("failed");
  });

  it("a failed attempt healed by a later completed retry is clean", async () => {
    const repo = makeRepo();
    plantBranch(repo);
    await journalPending(repo);
    await journalResolution(repo, "failed");
    await journalResolution(repo, "completed");
    expect(await scanHalfAppliedTeardowns(repo, path.join(repo, ".git"), ambientIo)).toEqual([]);
  });

  it("the de-facto complete case never blocks: unresolved journal pending with no physical remnant", async () => {
    const repo = makeRepo();
    await journalPending(repo);
    // No branch, no worktree directory, no registry entry — the resolution
    // journal write was lost but the teardown physically completed.
    expect(await scanHalfAppliedTeardowns(repo, path.join(repo, ".git"), ambientIo)).toEqual([]);
  });

  it("a surviving worktree directory alone is sufficient remnant evidence", async () => {
    const repo = makeRepo();
    plantWorktreeDir(repo);
    await journalPending(repo);
    const found = await scanHalfAppliedTeardowns(repo, path.join(repo, ".git"), ambientIo);
    expect(found).toHaveLength(1);
    expect(found[0]!.remnants.some((r) => r.startsWith("worktree "))).toBe(true);
  });

  it("the completion-detection shape: target membership in the scan result, then foreign filtering", async () => {
    const repo = makeRepo();
    plantBranch(repo);
    plantBranch(repo, "auto/session-261229-01-beta");
    await journalPending(repo);
    await journalPending(repo, "auto/session-261229-01-beta");
    const all = await scanHalfAppliedTeardowns(repo, path.join(repo, ".git"), ambientIo);
    expect(all).toHaveLength(2);
    // The handler's completion semantics: a target in the scan never defers;
    // a fresh target defers to every other branch in it.
    expect(all.some((h) => h.branch === BRANCH)).toBe(true);
    expect(all.filter((h) => h.branch !== BRANCH).map((h) => h.branch)).toEqual(["auto/session-261229-01-beta"]);

  });
});
