/*
<MODULE_CONTRACT>
<purpose>AC-9: collectFlowCheck reports FLOW-01 (stray branch), FLOW-02
(missing develop), FLOW-03 (guard not installed), FLOW-04 (owed back-merge)
and FLOW-05 (invalid marker) in governed repositories, and returns an exempt
verdict with no diagnostics for a valid forge.generated.yaml — all in
throwaway repos.</purpose>
<non-goals>
  <item>Not a contract source of truth — the implementation under test owns the behaviour.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1486: step 3 — flow.check handler tests</item>
  <item>RFC-1486: step 3 — flow.check with FLOW-01..05 + managed-block helpers</item>
  <item>RFC-1498: step 1 — FLOW-07 for stray auto branches

collectFlowStatus exposes unregisteredBranchesWithoutWorktree — local auto/* branch names with no registry entry and no worktree checkout anywhere (primary or linked), the shape a failed branch -D leaves behind. flow.check emits one FLOW-07 warning per stray regardless of age: the 72 h rule in FLOW-06 only covered staleness, so a fresh leftover went unreported. The fix hint names flow.status for inspection and flow.discard for teardown, and flags that a branch with unique commits needs a human decision. Tests AC-1 (fresh stray branch reports FLOW-07, not FLOW-06) and AC-2 (a registered session with a live worktree reports none).</item>
</CHANGE_SUMMARY>
*/

import { writeFile } from "node:fs/promises";
import { } from "node:fs/promises";
import { join } from "node:path";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { formatFlowBranch } from "../branch-name.ts";
import { collectFlowCheck } from "../handlers/flow-check.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, installGuard, MANAGED_BLOCK, rmrfSettled } from "./helpers.ts";
import { guardInvokeLine } from "../guard-files.ts";

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rmrfSettled(dir);
  }
});

async function governedRepo(): Promise<string> {
  const dir = await initRepo({ prefix: "flow-check-" });
  dirs.push(dir);
  await writeFile(join(dir, "forge.yaml"), 'schema: "forge/workspace@1"\n');
  return dir;
}

const VALID_MARKER = 'schema: forge/generated@1\ngenerator: "extract"\nsource: "werkstatt"\n';

describe("collectFlowCheck", () => {
  it("reports FLOW-01 naming a stray local branch (AC-9)", async () => {
    const repo = await governedRepo();
    await gitExec(repo, ["branch", "develop"]);
    await gitExec(repo, ["branch", "introduce-axiom-system"]);
    const { diagnostics } = await collectFlowCheck(repo, ambientIo);
    const flow01 = diagnostics.filter((d) => d.ruleId === "FLOW-01");
    expect(flow01.length).toBe(1);
    expect(flow01[0]!.severity).toBe("error");
    expect(flow01[0]!.message).toContain("introduce-axiom-system");
    expect(flow01[0]!.fixHint).toContain("git branch -d introduce-axiom-system");
  });

  it("reports FLOW-02 when develop does not exist", async () => {
    const repo = await governedRepo();
    const { data, diagnostics } = await collectFlowCheck(repo, ambientIo);
    expect(diagnostics.some((d) => d.ruleId === "FLOW-02")).toBe(true);
    expect(data.branches.protected).toEqual(["main"]);
    expect(data.mainAheadOfDevelop).toBeNull();
  });

  it("reports FLOW-03 when the guard is not installed", async () => {
    const repo = await governedRepo();
    await gitExec(repo, ["branch", "develop"]);
    const { data, diagnostics } = await collectFlowCheck(repo, ambientIo);
    const flow03 = diagnostics.filter((d) => d.ruleId === "FLOW-03");
    expect(flow03.length).toBeGreaterThanOrEqual(2);
    expect(flow03.some((d) => d.message.includes("core.hooksPath"))).toBe(true);
    expect(flow03.some((d) => d.message.includes("pre-commit"))).toBe(true);
    expect(flow03.some((d) => d.message.includes("flow-guard.sh"))).toBe(true);
    expect(data.guardInstalled).toBe(false);
  });

  it("reports FLOW-04 as a warning when main is ahead of develop", async () => {
    const repo = await governedRepo();
    await gitExec(repo, ["branch", "develop"]);
    await writeFile(join(repo, "ahead.txt"), "ahead\n");
    await gitExec(repo, ["add", "ahead.txt"]);
    await gitExec(repo, ["commit", "-m", "on main"]);
    const { data, diagnostics } = await collectFlowCheck(repo, ambientIo);
    const flow04 = diagnostics.filter((d) => d.ruleId === "FLOW-04");
    expect(flow04.length).toBe(1);
    expect(flow04[0]!.severity).toBe("warning");
    expect(flow04[0]!.message).toContain("1 commit");
    expect(data.mainAheadOfDevelop).toBe(1);
  });

  it("reports FLOW-05 for a marker missing source (no exemption)", async () => {
    const repo = await governedRepo();
    await writeFile(
      join(repo, "forge.generated.yaml"),
      'schema: "forge/generated@1"\ngenerator: "extract"\n',
    );
    const { data, diagnostics } = await collectFlowCheck(repo, ambientIo);
    const flow05 = diagnostics.filter((d) => d.ruleId === "FLOW-05");
    expect(flow05.length).toBe(1);
    expect(flow05[0]!.severity).toBe("error");
    expect(flow05[0]!.message).toContain("source");
    expect(data.repoKind).toBe("governed");
    expect(data.exempt).toBe(false);
  });

  it("returns an exempt verdict with the parsed marker and no diagnostics", async () => {
    const repo = await initRepo({ prefix: "flow-check-exempt-" });
    dirs.push(repo);
    await writeFile(join(repo, "forge.generated.yaml"), VALID_MARKER);
    // Exemption evidence is authority-anchored on exactly the ref the hook
    // consults: the marker counts only as committed on develop — never as
    // working-tree, branch, or main-only content.
    await gitExec(repo, ["add", "forge.generated.yaml"]);
    await gitExec(repo, ["commit", "-m", "marker"]);
    await gitExec(repo, ["branch", "-f", "develop", "HEAD"]);
    const { data, diagnostics } = await collectFlowCheck(repo, ambientIo);
    expect(data.repoKind).toBe("exempt");
    expect(data.exempt).toBe(true);
    expect(data.marker).toEqual({
      schema: "forge/generated@1",
      generator: "extract",
      source: "werkstatt",
    });
    expect(diagnostics).toEqual([]);
  });

  it("reports an ungoverned repo without diagnostics", async () => {
    const repo = await initRepo({ prefix: "flow-check-ungoverned-" });
    dirs.push(repo);
    const { data, diagnostics } = await collectFlowCheck(repo, ambientIo);
    expect(data.repoKind).toBe("ungoverned");
    expect(diagnostics).toEqual([]);
  });

  it("passes clean on a fully adopted repository", async () => {
    const repo = await governedRepo();
    await gitExec(repo, ["branch", "develop"]);
    await gitExec(repo, ["switch", "develop"]);
    await installGuard(repo);
    // Land the hook files via the adoption path (FORGE_FLOW_OP=install).
    await gitExec(repo, ["add", "hooks/flow-guard.sh", "hooks/pre-commit"]);
    const adopt = await gitExec(
      repo,
      ["commit", "-m", "chore(flow): install the fixed branch model guard"],
      { FORGE_FLOW_OP: "install" },
    );
    expect(adopt.exitCode).toBe(0);
    const { data, diagnostics } = await collectFlowCheck(repo, ambientIo);
    expect(data.guardInstalled).toBe(true);
    expect(diagnostics).toEqual([]);
  });

  it("RFC-1498 AC-1: a stray auto branch reports FLOW-07 while younger than 72 h", async () => {
    const repo = await governedRepo();
    await gitExec(repo, ["branch", "develop", "HEAD"]);
    // No registry entry, no worktree — the shape a failed `branch -D` leaves.
    const stray = formatFlowBranch({
      kind: "session",
      date: new Date(),
      seq: 1,
      slug: "leftover",
    });
    await gitExec(repo, ["branch", stray, "develop"]);
    const { diagnostics } = await collectFlowCheck(repo, ambientIo);
    const flow07 = diagnostics.filter((d) => d.ruleId === "FLOW-07" && d.message.includes(stray));
    expect(flow07.length).toBe(1);
    expect(flow07[0]!.severity).toBe("warning");
    expect(flow07[0]!.message).toContain("no registry entry and no worktree");
    // And it is NOT FLOW-06 — the branch is fresh.
    expect(diagnostics.some((d) => d.ruleId === "FLOW-06")).toBe(false);
  }, 15_000);

  it("RFC-1498 AC-2: a registered session with a live worktree reports no FLOW-07", async () => {
    const repo = await governedRepo();
    await gitExec(repo, ["branch", "develop", "HEAD"]);
    await gitExec(repo, ["switch", "develop"]);
    const session = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "adopted",
      brief: null,
      owner: null,
      dryRun: false,
      now: new Date(),
    });
    dirs.push(session.worktree!);
    const { diagnostics } = await collectFlowCheck(repo, ambientIo);
    expect(diagnostics.some((d) => d.ruleId === "FLOW-07")).toBe(false);
  }, 15_000);

  it("detects a stale managed block inside hooks/pre-commit", async () => {
    const repo = await governedRepo();
    await gitExec(repo, ["branch", "develop"]);
    await installGuard(repo);
    // Corrupt the managed block: remove the invoke line.
    const preCommitPath = join(repo, "hooks", "pre-commit");
    const content = await ambientIo.readFile(preCommitPath);
    const corrupt = content.replace(
      `${guardInvokeLine("pre-commit")}\n`,
      "",
    );
    expect(corrupt).not.toContain("flow-guard.sh");
    await writeFile(preCommitPath, corrupt);
    const { diagnostics } = await collectFlowCheck(repo, ambientIo);
    expect(diagnostics.some((d) => d.ruleId === "FLOW-03")).toBe(true);
    // Sanity for the shared constant shape.
    expect(MANAGED_BLOCK).toContain(">>> forge flow guard");
  });
});

import { usesBusinessCentralGuard } from "../handlers/flow-check.ts";

describe("usesBusinessCentralGuard — conditional trust-boundary execution pins (round-7)", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "guard-pin-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("unproven topology (malformed intermediate beneath valid root) selects central, never repo-local", async () => {
    await writeFile(
      join(dir, "forge.yaml"),
      "schema: forge/config@1\nbusiness:\n  schema: forge/business@1\n  role: business-control-plane\n  mode: direct\n  forgeVersion: 11.0.0\n  productsDir: products\n  roster: system/business-products.yaml\n",
      "utf8",
    );
    const broken = join(dir, "products", "broken");
    await mkdir(broken, { recursive: true });
    await writeFile(join(broken, "forge.yaml"), "- not-a-mapping\n", "utf8");
    const nested = join(broken, "deep");
    await mkdir(nested, { recursive: true });
    await expect(usesBusinessCentralGuard(nested)).resolves.toBe(true);
  });

  it("genuinely standalone workspace selects repo-local hooks (no false positive)", async () => {
    await writeFile(join(dir, "forge.yaml"), "schema: forge/config@1\nproject:\n  name: plain\n", "utf8");
    await expect(usesBusinessCentralGuard(dir)).resolves.toBe(false);
  });

  it("unproven rootless topology (orphaned managed declaration) selects central", async () => {
    await writeFile(
      join(dir, "forge.yaml"),
      "schema: forge/config@1\nbusiness:\n  schema: forge/managed-product@1\n  role: managed-product\n  mode: session\n  id: alpha\n  profile: system\n  businessRoot: ../../\n  generatedAt: 2026-12-09T00:00:00.000Z\n",
      "utf8",
    );
    await expect(usesBusinessCentralGuard(dir)).resolves.toBe(true);
  });
});
