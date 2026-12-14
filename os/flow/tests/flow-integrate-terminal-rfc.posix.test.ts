/*
<MODULE_CONTRACT>
<purpose>RFC-0031 real-git flow.integrate regression coverage for terminal RFC lifecycle sealing.</purpose>
<non-goals><item>No generic flow.integrate topology coverage — flow-integrate.posix.test.ts owns it.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0031: initial terminal lifecycle integration regression tests</item>
  <item>RFC-0031: composite implementation/archive and terminal trailer regression coverage</item>
</CHANGE_SUMMARY>
*/

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-07T12:00:00Z");
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

function terminalRfc(status = "implemented", extra = ""): string {
  return `---\nid: RFC-9001\ntitle: "Terminal fixture"\nstatus: ${status}\nkind: architecture\nscope: workspace\ncreatedAt: 2026-01-01\nupdatedAt: 2026-01-02\nimplementedAt: 2026-01-02\nclosedAt:\nsupersededBy:\namends: []\namendedBy: []\nreviewers:\n  - human:operator\n${extra}---\n\n# RFC-9001\n\n## Acceptance criteria\n\n- [x] AC-1: fixed behavior\n\nStable terminal body.\n`;
}

async function repoWithTerminalRfc(): Promise<string> {
  const dir = await initRepo({ prefix: "flow-terminal-rfc-" });
  dirs.push(dir);
  await writeFile(join(dir, "forge.yaml"), 'schema: forge/config@1\nproject:\n  name: fixture\npaths: {}\nbindings:\n  schema: forge/bindings@1\n  commands: {}\n  paths:\n    reviewsDir: docs/reviews\n');
  await mkdir(join(dir, "docs/rfcs"), { recursive: true });
  await writeFile(join(dir, "docs/rfcs/rfc-9001-terminal-fixture.md"), terminalRfc());
  await gitExec(dir, ["add", "forge.yaml", "docs/rfcs/rfc-9001-terminal-fixture.md"]);
  await gitExec(dir, ["commit", "-m", "chore: terminal fixture"]);
  await gitExec(dir, ["branch", "develop", "HEAD"]);
  await gitExec(dir, ["switch", "develop"]);
  return dir;
}

async function openSession(repo: string, slug: string) {
  const data = await openFlowBranch(repo, ambientIo, { kind: "session", slug, brief: null, owner: null, dryRun: false, now: NOW });
  expect(data.diagnostics.filter((d) => d.ruleId !== "FLOW-OPEN-02")).toEqual([]);
  dirs.push(data.worktree!);
  return data;
}

async function commitFiles(worktree: string, files: Record<string, string>, message: string): Promise<void> {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(join(worktree, file.split("/").slice(0, -1).join("/")), { recursive: true });
    await writeFile(join(worktree, file), content);
  }
  await gitExec(worktree, ["add", ...Object.keys(files)]);
  const result = await gitExec(worktree, ["commit", "-m", message]);
  if (result.exitCode !== 0) throw new Error(result.stderr);
}

async function integrate(repo: string, branch: string) {
  return integrateFlowBranch(repo, ambientIo, { branch, dryRun: false, now: NOW });
}

async function lifecycleBranch(mutate: (worktree: string) => Promise<void>, slug: string, message = "docs: terminal lifecycle bookkeeping") {
  const repo = await repoWithTerminalRfc();
  const session = await openSession(repo, slug);
  await mutate(session.worktree!);
  await gitExec(session.worktree!, ["add", "docs/rfcs"]);
  await gitExec(session.worktree!, ["commit", "-m", message]);
  await commitFiles(session.worktree!, { "packages/demo/src/index.ts": "export const x = 1;\n" }, "chore: branch implementation surface");
  return { repo, branch: session.branch! };
}

describe("flow.integrate terminal RFC sealing", () => {
  it("AC-1: accepts byte-identical implemented archive relocation as lifecycle bookkeeping", async () => {
    const { repo, branch } = await lifecycleBranch(async (wt) => {
      await mkdir(join(wt, "docs/rfcs/archive/implemented"), { recursive: true });
      await gitExec(wt, ["mv", "docs/rfcs/rfc-9001-terminal-fixture.md", "docs/rfcs/archive/implemented/rfc-9001-terminal-fixture.md"]);
    }, "archive-move");
    const data = await integrate(repo, branch);
    expect(data.diagnostics).toEqual([]);
    expect(data.integrated).toBe(true);
  }, 30_000);

  it("AC-2: accepts append-only amendedBy backreferences as lifecycle bookkeeping", async () => {
    const { repo, branch } = await lifecycleBranch(async (wt) => {
      await writeFile(join(wt, "docs/rfcs/rfc-9001-terminal-fixture.md"), terminalRfc().replace("amendedBy: []", "amendedBy:\n  - RFC-9002").replace("updatedAt: 2026-01-02", "updatedAt: 2026-01-03"));
    }, "backreference");
    const data = await integrate(repo, branch);
    expect(data.diagnostics).toEqual([]);
    expect(data.integrated).toBe(true);
  }, 30_000);

  it("AC-3: accepts directional implemented-to-superseded lifecycle closure", async () => {
    const { repo, branch } = await lifecycleBranch(async (wt) => {
      await writeFile(join(wt, "docs/rfcs/rfc-9001-terminal-fixture.md"), terminalRfc("superseded").replace("closedAt:", "closedAt: 2026-01-04").replace("supersededBy:", "supersededBy: RFC-9002").replace("updatedAt: 2026-01-02", "updatedAt: 2026-01-04"));
    }, "closure");
    const data = await integrate(repo, branch);
    expect(data.diagnostics).toEqual([]);
    expect(data.integrated).toBe(true);
  }, 30_000);

  it("AC-4: refuses terminal semantic mutation even when a later commit restores final bytes", async () => {
    const repo = await repoWithTerminalRfc();
    const session = await openSession(repo, "mutate-revert");
    const path = join(session.worktree!, "docs/rfcs/rfc-9001-terminal-fixture.md");
    const original = terminalRfc();
    await writeFile(path, original.replace("Stable terminal body.", "Semantically rewritten body."));
    await gitExec(session.worktree!, ["add", "docs/rfcs/rfc-9001-terminal-fixture.md"]);
    await gitExec(session.worktree!, ["commit", "-m", "docs: mutate terminal rfc"]);
    await writeFile(path, original);
    await gitExec(session.worktree!, ["add", "docs/rfcs/rfc-9001-terminal-fixture.md"]);
    await gitExec(session.worktree!, ["commit", "-m", "docs: restore terminal rfc"]);
    await commitFiles(session.worktree!, { "packages/demo/src/index.ts": "export const x = 1;\n" }, "chore: branch implementation surface");
    const mutationSha = (await gitExec(session.worktree!, ["rev-list", "--reverse", "develop..HEAD"])).stdout.split("\n").filter(Boolean)[0];
    const data = await integrate(repo, session.branch!);
    expect(data.integrated).toBe(false);
    expect(data.diagnostics[0]?.ruleId).toBe("FLOW-INT-22");
    const violation = (data.diagnostics[0] as { data?: { terminalRfcs?: Array<{ rfcId?: string; commit?: string; paths?: string[]; reason?: string }> } }).data?.terminalRfcs?.[0];
    expect(violation?.rfcId).toBe("RFC-9001");
    expect(violation?.commit).toBe(mutationSha);
    expect(violation?.paths).toContain("docs/rfcs/rfc-9001-terminal-fixture.md");
    expect(violation?.reason).toContain("outside lifecycle bookkeeping");
  }, 30_000);

  it("AC-5: refuses an explicit implement-subject claim against a terminal RFC", async () => {
    const repo = await repoWithTerminalRfc();
    const session = await openSession(repo, "terminal-claim");
    await commitFiles(session.worktree!, { "packages/demo/src/index.ts": "export const x = 1;\n" }, "implement: RFC-9001 — reimplementation");
    const claimSha = (await gitExec(session.worktree!, ["rev-parse", "HEAD"])).stdout.trim();
    const data = await integrate(repo, session.branch!);
    expect(data.integrated).toBe(false);
    expect(data.diagnostics[0]?.ruleId).toBe("FLOW-INT-22");
    const violation = (data.diagnostics[0] as { data?: { terminalRfcs?: Array<{ commit?: string }> } }).data?.terminalRfcs?.[0];
    expect(violation?.commit).toBe(claimSha);
  }, 30_000);

  it("AC-5: refuses an X-RFC trailer claim against a terminal RFC", async () => {
    const repo = await repoWithTerminalRfc();
    const session = await openSession(repo, "terminal-trailer-claim");
    await commitFiles(
      session.worktree!,
      { "packages/demo/src/index.ts": "export const x = 1;\n" },
      "feat: reimplementation without subject id\n\nX-RFC: RFC-9001",
    );
    const claimSha = (await gitExec(session.worktree!, ["rev-parse", "HEAD"])).stdout.trim();
    const data = await integrate(repo, session.branch!);
    expect(data.integrated).toBe(false);
    expect(data.diagnostics[0]?.ruleId).toBe("FLOW-INT-22");
    const violation = (data.diagnostics[0] as { data?: { terminalRfcs?: Array<{ commit?: string }> } }).data?.terminalRfcs?.[0];
    expect(violation?.commit).toBe(claimSha);
  }, 30_000);

  it("regression composite-first-implementation-archive: archival does not erase implementation evidence", async () => {
    const repo = await repoWithTerminalRfc();
    const accepted = `---\nid: RFC-9002\ntitle: "Composite fixture"\nstatus: accepted\nkind: architecture\nscope: workspace\ncreatedAt: 2026-01-01\nupdatedAt: 2026-01-02\nimplementedAt:\nclosedAt:\nsupersededBy:\namends: []\namendedBy: []\nreviewers:\n  - human:operator\n---\n\n# RFC-9002\n\n## Acceptance criteria\n\n- [ ] AC-1: fixed behavior\n\nComposite body.\n`;
    await writeFile(join(repo, "docs/rfcs/rfc-9002-composite-fixture.md"), accepted);
    await gitExec(repo, ["add", "docs/rfcs/rfc-9002-composite-fixture.md"]);
    await gitExec(repo, ["commit", "-m", "docs: accept composite fixture"]);

    const session = await openSession(repo, "composite-archive");
    const rfcPath = "docs/rfcs/rfc-9002-composite-fixture.md";
    const implemented = accepted
      .replace("status: accepted", "status: implemented")
      .replace("updatedAt: 2026-01-02", "updatedAt: 2026-01-03")
      .replace("implementedAt:", "implementedAt: 2026-01-03")
      .replace("- [ ] AC-1", "- [x] AC-1");
    await commitFiles(session.worktree!, {
      [rfcPath]: implemented,
      "packages/demo/src/index.ts": "export const x = 1;\n",
    }, "chore: composite implementation");
    await mkdir(join(session.worktree!, "docs/rfcs/archive/implemented"), { recursive: true });
    await gitExec(session.worktree!, ["mv", rfcPath, "docs/rfcs/archive/implemented/rfc-9002-composite-fixture.md"]);
    await gitExec(session.worktree!, ["commit", "-m", "docs: archive composite fixture"]);

    const data = await integrate(repo, session.branch!);
    expect(data.integrated).toBe(false);
    expect(data.diagnostics[0]?.ruleId).toBe("FLOW-INT-21");
  }, 30_000);

  it("AC-10: does not treat prose mention outside governance-claim positions as terminal reimplementation", async () => {
    const repo = await repoWithTerminalRfc();
    const session = await openSession(repo, "prose-mention");
    await commitFiles(
      session.worktree!,
      { "packages/demo/src/index.ts": "export const x = 1;\n" },
      "implement: seal the behavior RFC-9001 introduced\n\nNarrative context mentions RFC-9001.\nX-RFC: RFC-9001\n\nThis trailing prose keeps the X-RFC line outside the trailer block.",
    );
    const data = await integrate(repo, session.branch!);
    expect(data.diagnostics).toEqual([]);
    expect(data.integrated).toBe(true);
  }, 30_000);
});
