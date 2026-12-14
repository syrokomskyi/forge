/*
<MODULE_CONTRACT><purpose>Exercise implementation approval against real Git history and integrate preview/apply.</purpose>
<non-goals><item>No review verdict fabrication; accepted controls test the approval gate independently.</item></non-goals></MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0414: draft implementation refusal and accepted/authoring controls.</item></CHANGE_SUMMARY>
*/
import { mkdir, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ambientIo } from "../../../src/utils/io.ts";
import { evaluateImplementationApproval } from "../../rfc/implementation-approval-gate.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rmrfSettled(dir); });
async function fixture(status: string, subject: string, code = true, adr = false, baselineRecord = false) {
  const repo = await initRepo({prefix: "approval-"}); dirs.push(repo);
  await writeFile(join(repo, "forge.yaml"), "schema: forge/workspace@1\n");
  await gitExec(repo, ["add", "forge.yaml"]);
  await gitExec(repo, ["commit", "-m", "configure fixture"]);
  if (baselineRecord) {
    await mkdir(join(repo, "docs/rfcs"), {recursive: true});
    await writeFile(join(repo, "docs/rfcs/rfc-9999-fixture.md"), "---\nid: RFC-9999\nstatus: draft\n---\nfixture\n");
    await gitExec(repo, ["add", "."]); await gitExec(repo, ["commit", "-m", "author draft"]);
  }
  const originalBase = (await gitExec(repo, ["rev-parse", "HEAD"])).stdout.trim();
  await gitExec(repo, ["branch", "develop", "HEAD"]);
  await gitExec(repo, ["switch", "develop"]);
  const session = await openFlowBranch(repo, ambientIo, {kind: "session", slug: "approval", owner: null, brief: null, dryRun: false});
  expect(session.worktree, JSON.stringify(session.diagnostics)).not.toBeNull();
  const wt = session.worktree!; dirs.push(wt);
  const folder = adr ? "docs/adrs" : "docs/rfcs";
  await mkdir(join(wt, folder), {recursive: true});
  const id = adr ? "ADR-9999" : "RFC-9999";
  await writeFile(join(wt, folder, `${id.toLowerCase()}-fixture.md`), `---\nid: ${id}\nstatus: ${status}\n---\nfixture\n`);
  if (code) await writeFile(join(wt, "implementation.ts"), "export const value = 1;\n");
  await gitExec(wt, ["add", "."]);
  const result = await gitExec(wt, ["commit", "-m", subject]);
  expect(result.exitCode).toBe(0);
  return {repo, wt, branch: session.branch!, originalBase};
}
it("refuses the original draft implementation in preview and apply before moving develop", async () => {
  const {repo, wt, branch} = await fixture("draft", "implement: RFC-9999");
  const before = (await gitExec(repo, ["rev-parse", "develop"])).stdout;
  for (const dryRun of [true, false]) {
    const result = await integrateFlowBranch(repo, ambientIo, {branch, dryRun});
    expect(result.integrated).toBe(false);
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ruleId: "FLOW-INT-26", message: expect.stringContaining("status is draft")}));
    expect((await gitExec(repo, ["rev-parse", "develop"])).stdout).toBe(before);
    expect(await ambientIo.exists(wt)).toBe(true);
  }
}, 30000);
it.each(["accepted", "implemented"])("allows an explicitly approved %s candidate", async (status) => {
  const {wt} = await fixture(status, "implement(core): RFC-9999");
  expect(await evaluateImplementationApproval({workspaceRoot: wt, base: "develop", head: "HEAD"})).toEqual([]);
});
it.each(["proposed", "rejected", "superseded"])("refuses %s local decisions", async (status) => {
  const {wt} = await fixture(status, "rfc: implement RFC-9999");
  expect(await evaluateImplementationApproval({workspaceRoot: wt, base: "develop", head: "HEAD"})).toHaveLength(1);
});
it("distinguishes real Implements trailers from prose and checks ADRs", async () => {
  const {wt} = await fixture("draft", "fix: behaviour\n\nImplements: ADR-9999", true, true);
  expect(await evaluateImplementationApproval({workspaceRoot: wt, base: "develop", head: "HEAD"})).toHaveLength(1);
  await gitExec(wt, ["commit", "--amend", "-m", "fix: ADR-9999 context\n\nThe prose says Implements: ADR-9999, without a trailer."]);
  expect(await evaluateImplementationApproval({workspaceRoot: wt, base: "develop", head: "HEAD"})).toEqual([]);
});
it("allows draft authoring and cross-product references without a local record", async () => {
  const {wt} = await fixture("draft", "implement: RFC-9999", false);
  expect(await evaluateImplementationApproval({workspaceRoot: wt, base: "develop", head: "HEAD"})).toEqual([]);
  await writeFile(join(wt, "implementation.ts"), "export {};\n");
  await gitExec(wt, ["add", "."]);
  await gitExec(wt, ["commit", "-m", "implement: RFC-9998"]);
  expect(await evaluateImplementationApproval({workspaceRoot: wt, base: "develop", head: "HEAD"})).toEqual([]);
});
it("reads committed approval, refusing malformed local records and unstaged acceptance", async () => {
  const {wt} = await fixture("draft", "implement: RFC-9999");
  const file = join(wt, "docs/rfcs/rfc-9999-fixture.md");
  await writeFile(file, "---\nid: RFC-9999\nstatus: accepted\n---\n");
  expect(await evaluateImplementationApproval({workspaceRoot: wt, base: "develop", head: "HEAD"})).toHaveLength(1);
  await writeFile(file, "---\nid: RFC-9999\nstatus: [\n---\n");
  await gitExec(wt, ["add", "."]); await gitExec(wt, ["commit", "-m", "docs: malformed decision"]);
  expect((await evaluateImplementationApproval({workspaceRoot: wt, base: "develop", head: "HEAD"}))[0]?.message).toContain("cannot read RFC-9999");
});

it("inherits acceptance committed on develop when the session did not alter the RFC", async () => {
  const {repo, wt, branch} = await fixture("draft", "implement: RFC-9999", true, false, true);
  await writeFile(join(repo, "docs/rfcs/rfc-9999-fixture.md"), "---\nid: RFC-9999\nstatus: accepted\n---\nfixture\n");
  await gitExec(repo, ["add", "."]); await gitExec(repo, ["commit", "-m", "accept decision"]);
  expect(await evaluateImplementationApproval({workspaceRoot: wt, base: "develop", head: "HEAD"})).toEqual([]);
  const preview = await integrateFlowBranch(repo, ambientIo, {branch, dryRun: true});
  expect(preview.diagnostics.some((d) => d.ruleId === "FLOW-INT-26")).toBe(false);
});
it("does not turn a deleted local draft into an external reference", async () => {
  const {wt} = await fixture("draft", "implement: RFC-9999", true, false, true);
  await gitExec(wt, ["rm", "docs/rfcs/rfc-9999-fixture.md"]);
  await gitExec(wt, ["commit", "-m", "remove local decision"]);
  expect((await evaluateImplementationApproval({workspaceRoot: wt, base: "develop", head: "HEAD"}))[0]?.message).toContain("missing from the candidate");
});
it("continues enforcing implementation approval after a manual pre-merge", async () => {
  const {repo, wt, branch, originalBase} = await fixture("draft", "implement: RFC-9999");
  await gitExec(repo, ["merge", "--ff-only", branch]);
  expect(await evaluateImplementationApproval({workspaceRoot: wt, base: "develop", head: "HEAD", sessionBase: originalBase})).toHaveLength(1);
  const preview = await integrateFlowBranch(repo, ambientIo, {branch, dryRun: true});
  expect(preview.diagnostics[0]?.ruleId).toBe("FLOW-INT-26");
});
it.each([false, true])("retains a newly created then deleted local decision (pre-merged=%s)", async (preMerged) => {
  const {repo, wt, branch, originalBase} = await fixture("draft", "implement: RFC-9999");
  await gitExec(wt, ["rm", "docs/rfcs/rfc-9999-fixture.md"]);
  await gitExec(wt, ["commit", "-m", "remove newly authored decision"]);
  if (preMerged) await gitExec(repo, ["merge", "--ff-only", branch]);
  const result = await evaluateImplementationApproval({workspaceRoot: wt, base: "develop", head: "HEAD", sessionBase: originalBase});
  expect(result).toContainEqual(expect.objectContaining({ruleId: "FLOW-INT-26", message: expect.stringContaining("local decision is missing from the candidate")}));
});
it("retains local decisions created and deleted on a merged side branch", async () => {
  const {wt, branch} = await fixture("accepted", "fix: ordinary implementation");
  await gitExec(wt, ["switch", "-c", "approval-side"]);
  await writeFile(join(wt, "docs/rfcs/rfc-9998-side.md"), "---\nid: RFC-9998\nstatus: draft\n---\n");
  await writeFile(join(wt, "side.ts"), "export {};\n");
  await gitExec(wt, ["add", "."]); await gitExec(wt, ["commit", "-m", "implement: RFC-9998"]);
  await gitExec(wt, ["rm", "docs/rfcs/rfc-9998-side.md"]);
  await gitExec(wt, ["commit", "-m", "remove side decision"]);
  await gitExec(wt, ["switch", branch]);
  expect((await gitExec(wt, ["merge", "--no-ff", "approval-side", "-m", "merge side implementation"])).exitCode).toBe(0);
  const result = await evaluateImplementationApproval({workspaceRoot: wt, base: "develop", head: "HEAD"});
  expect(result).toContainEqual(expect.objectContaining({ruleId: "FLOW-INT-26", message: expect.stringContaining("RFC-9998")}));
});
it.each(["README.md", ".agents/skills/example/SKILL.md", ".forge/evidence.yaml"])("does not classify authoring-only %s as implementation", async (file) => {
  const {wt} = await fixture("draft", "docs: draft", false);
  await mkdir(join(wt, dirname(file)), {recursive: true});
  await writeFile(join(wt, file), "authoring");
  await gitExec(wt, ["add", "-f", file]); await gitExec(wt, ["commit", "-m", "implement: RFC-9999"]);
  expect(await evaluateImplementationApproval({workspaceRoot: wt, base: "develop", head: "HEAD"})).toEqual([]);
});

it("rechecks the frozen candidate when a writer adds a draft implementation during rebase", async () => {
  const {repo, wt, branch} = await fixture("accepted", "fix: ordinary implementation");
  const before = (await gitExec(repo, ["rev-parse", "develop"])).stdout;
  let injected = false;
  const io = {...ambientIo, exec: async (command: string, args: string[], opts?: Parameters<typeof ambientIo.exec>[2]) => {
    const result = await ambientIo.exec(command, args, opts);
    if (!injected && command === "git" && args.includes("rebase") && result.exitCode === 0) {
      injected = true;
      await writeFile(join(wt, "docs/rfcs/rfc-9998-late.md"), "---\nid: RFC-9998\nstatus: draft\n---\n");
      await writeFile(join(wt, "late.ts"), "export {};\n");
      await gitExec(wt, ["add", "."]); await gitExec(wt, ["commit", "-m", "implement: RFC-9998"]);
    }
    return result;
  }};
  const result = await integrateFlowBranch(repo, io, {branch, dryRun: false});
  expect(injected).toBe(true);
  expect(result.integrated).toBe(false);
  expect(result.diagnostics[0]?.ruleId).toBe("FLOW-INT-26");
  expect((await gitExec(repo, ["rev-parse", "develop"])).stdout).toBe(before);
}, 30000);
