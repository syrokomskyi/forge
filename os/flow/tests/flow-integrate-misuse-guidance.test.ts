/*
<MODULE_CONTRACT>
<purpose>RFC-0106 probes: the non-session-branch integration refusal names what
to do — open branches with exact invocations when sessions exist, an honest
nothing-is-open statement otherwise, the openBranches payload, and unchanged
refusal semantics (AC-1..AC-4).</purpose>
<non-goals>
  <item>No coverage of the already-integrated idempotence path — owned by the main integrate suites.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0106: actionable non-session-branch refusal probes</item></CHANGE_SUMMARY>
*/

import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-27T12:00:00Z");
const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function governedRepo(): Promise<string> {
  const dir = await initRepo({ prefix: "flow-misuse-guidance-" });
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

async function integrateDevelop(repo: string) {
  return integrateFlowBranch(repo, ambientIo, {
    branch: "develop",
    dryRun: false,
    now: NOW,
  });
}

describe("flow.integrate non-session-branch misuse guidance (RFC-0106)", () => {
  it("AC-1/AC-3: with an open session the fixHint names it with the exact invocation and the payload carries openBranches", async () => {
    const repo = await governedRepo();
    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "misuse-target",
      brief: null,
      owner: null,
      dryRun: false,
      now: NOW,
    });
    dirs.push(session.worktree!);

    const data = await integrateDevelop(repo);
    const diag = data.diagnostics.find((d) => d.ruleId === "FLOW-INT-06");
    expect(diag).toBeDefined();
    expect(diag!.fixHint).toContain(session.branch!);
    expect(diag!.fixHint).toContain(`forge flow.integrate --branch ${session.branch!}`);
    const payload = diag!.data as { openBranches?: string[] } | undefined;
    expect(payload?.openBranches).toContain(session.branch!);
  }, 30_000);

  it("AC-2: with no open session the message states nothing is open and names flow.status", async () => {
    const repo = await governedRepo();

    const data = await integrateDevelop(repo);
    const diag = data.diagnostics.find((d) => d.ruleId === "FLOW-INT-06");
    expect(diag).toBeDefined();
    expect(diag!.fixHint).toContain("no flow session is open");
    expect(diag!.fixHint).toContain("flow.status");
    const payload = diag!.data as { openBranches?: string[] } | undefined;
    expect(payload?.openBranches ?? []).toEqual([]);
  }, 30_000);

  it("AC-4: the refusal stays a refusal — same rule id, error severity, not integrated, no branch inference", async () => {
    const repo = await governedRepo();
    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "misuse-guard",
      brief: null,
      owner: null,
      dryRun: false,
      now: NOW,
    });
    dirs.push(session.worktree!);

    const data = await integrateDevelop(repo);
    expect(data.integrated).toBe(false);
    const diag = data.diagnostics.find((d) => d.ruleId === "FLOW-INT-06");
    expect(diag).toBeDefined();
    expect(diag!.severity).toBe("error");
    // No inference: the open session branch was never integrated on the caller's behalf.
    expect(data.branch).not.toBe(session.branch!);
  }, 30_000);
});
