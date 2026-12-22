/*
<MODULE_CONTRACT>
<purpose>POSIX-only governed-flow portion of RFC-0043 context targeting: flow.open/flow.integrate re-entry depends on verifier-backed branch evidence.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0090: the dry-run re-entry case expects the honest FLOW-INT-13/FLOW-INT-18 predictions of a fixture without an installed forge.</item>
  <item>RFC-0074: split governed-flow evidence re-entry out of the portable context-targeting suite.</item>
</CHANGE_SUMMARY>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  gitFixture,
  initGitRepo,
  makeBusinessContext,
  writeMinimalBusiness,
  forgePackageRoot,
} from "./helpers/business-test.ts";
import { runFlowOpen } from "../../os/flow/handlers/flow-open.ts";

const execFileAsync = promisify(execFile);

async function runCli(cwd: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const cli = path.join(forgePackageRoot(), "bin", "cli.js");
  try {
    const result = await execFileAsync(process.execPath, [cli, ...args], { cwd });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? 1, stdout: failure.stdout ?? "", stderr: failure.stderr ?? "" };
  }
}

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "business-context-flow-test-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

test("CLI re-enters flow.integrate inside the targeted product checkout", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  await initGitRepo(productRoot);
  await gitFixture(productRoot, ["add", "forge.yaml"]);
  await gitFixture(productRoot, ["commit", "-m", "chore: adopt forge fixture"]);
  await gitFixture(productRoot, ["checkout", "-b", "develop"]);
  const opened = await runFlowOpen(
    { argv: [], flags: { kind: "session", slug: "central-integrate", product: "alpha" } },
    makeBusinessContext(tempDir),
  );
  expect(opened.exitCode, JSON.stringify(opened.data?.diagnostics)).toBe(0);
  const branch = opened.data?.branch;
  expect(branch).toBeTruthy();

  const result = await runCli(tempDir, [
    "flow.integrate",
    "--product",
    "alpha",
    "--branch",
    branch!,
    "--dry-run",
    "--json",
  ]);

  expect(result.stderr).not.toContain("BIZ-DISPATCH-02");
  expect(result.stdout).toContain(branch!);
  // The re-entry reached the product's dry-run preflight. The fixture has no
  // installed forge binary, so the RFC-0090 predictive gates honestly refuse
  // exactly as the real run would (FLOW-INT-13 binding, FLOW-INT-18 gate);
  // every other gate passes.
  const report = JSON.parse(result.stdout) as { preflight?: { gates?: Array<{ gate: string; verdict: string; ruleId?: string }> } };
  const refused = (report.preflight?.gates ?? []).filter((g) => g.verdict === "refuse");
  expect(refused.map((g) => `${g.gate}:${g.ruleId}`).sort(), `${result.stderr}\n${result.stdout}`).toEqual([
    "content-validation:FLOW-INT-13",
    "correctness-static:FLOW-INT-18",
  ]);
}, 30000);

