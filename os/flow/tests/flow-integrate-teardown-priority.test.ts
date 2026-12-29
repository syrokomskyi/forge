/*
<MODULE_CONTRACT>
<purpose>F-0202 wiring probes: FLOW-INT-32 — a fresh integration refuses fast
when a foreign branch carries a merged-but-uncleaned teardown debt, naming
the owed branch and the completion invocation; a run whose target is itself
the half-applied branch is completion work and never defers; no debt means
no FLOW-INT-32.</purpose>
<non-goals>
  <item>Scan pairing and remnant semantics are owned by os/flow/teardown-priority.test.ts.</item>
  <item>Full integration success paths stay with the main integrate suites.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0202: FLOW-INT-32 preflight wiring probes</item></CHANGE_SUMMARY>
*/

import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { appendJournal } from "../registry.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-27T12:00:00Z");
const SHA = "b".repeat(40);
const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function governedRepo(): Promise<string> {
  const dir = await initRepo({ prefix: "flow-teardown-priority-" });
  dirs.push(dir);
  await writeFile(
    join(dir, "forge.yaml"),
    'schema: forge/config@1\nproject:\n  name: fixture\npaths: {}\nbindings:\n  schema: forge/bindings@1\n  commands: {}\n  paths:\n    reviewsDir: docs/reviews\n',
  );
  await gitExec(dir, ["add", "forge.yaml"]);
  await gitExec(dir, ["commit", "-m", "chore: bind review evidence path"]);
  await gitExec(dir, ["branch", "develop", "HEAD"]);
  await gitExec(dir, ["switch", "develop"]);
  return dir;
}

async function openSession(repo: string, slug: string): Promise<string> {
  const session = await openFlowBranch(repo, ambientIo, {
    kind: "session",
    slug,
    brief: null,
    owner: null,
    dryRun: false,
    now: NOW,
  });
  if (session.worktree) dirs.push(session.worktree);
  return session.branch!;
}

async function journalTeardownDebt(repo: string, branch: string): Promise<void> {
  await appendJournal(ambientIo, join(repo, ".git"), {
    event: "integrate",
    branch,
    sha: SHA,
    detail: "integrated into develop",
    teardown: "pending",
    at: NOW.toISOString(),
  });
}

const integrate = (repo: string, branch: string) =>
  integrateFlowBranch(repo, ambientIo, { branch, dryRun: false, now: NOW });

describe("FLOW-INT-32 teardown-completion priority (F-0202)", () => {
  it("a fresh integration refuses fast when a foreign branch owes teardown completion", async () => {
    const repo = await governedRepo();
    const debtor = await openSession(repo, "debtor");
    const fresh = await openSession(repo, "fresh");
    await journalTeardownDebt(repo, debtor);

    const data = await integrate(repo, fresh);
    const diag = data.diagnostics.find((d) => d.ruleId === "FLOW-INT-32");
    expect(diag).toBeDefined();
    expect(diag!.severity).toBe("error");
    expect(diag!.message).toContain(debtor);
    expect(diag!.fixHint).toContain(`flow.integrate --branch ${debtor}`);
    expect(data.integrated).toBe(false);
  }, 30_000);

  it("a run whose target is itself half-applied is completion work and never defers", async () => {
    const repo = await governedRepo();
    const debtor = await openSession(repo, "debtor");
    const other = await openSession(repo, "other");
    await journalTeardownDebt(repo, debtor);
    await journalTeardownDebt(repo, other);

    // Two debts outstanding: integrating the debtor itself is completion
    // work — it must NOT defer to the other debt, or the two completions
    // would deadlock against each other.
    const data = await integrate(repo, debtor);
    expect(data.diagnostics.some((d) => d.ruleId === "FLOW-INT-32")).toBe(false);
  }, 30_000);

  it("no teardown debt means no FLOW-INT-32", async () => {
    const repo = await governedRepo();
    const fresh = await openSession(repo, "fresh");

    const data = await integrate(repo, fresh);
    expect(data.diagnostics.some((d) => d.ruleId === "FLOW-INT-32")).toBe(false);
  }, 30_000);
});
