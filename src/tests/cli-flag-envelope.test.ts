/*
<MODULE_CONTRACT><purpose>Verify the actual CLI emits machine-readable failures for invalid flags.</purpose><non-goals><item>No product-owned ratchet policy.</item></non-goals></MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0419: flag errors cannot be mistaken for green JSON.</item></CHANGE_SUMMARY>
*/
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {join, resolve} from "node:path";
import {mkdtemp, mkdir, writeFile, readFile, rm, access} from "node:fs/promises";
import {tmpdir} from "node:os";
import { expect, it } from "vitest";

it("refuses root on the early agent-tools serve entry before starting a server", async () => {
  const run = await promisify(execFile)(process.execPath, [resolve("bin/cli.ts"), "agent-tools", "serve", "--root", "/unintended-workspace", "--json"], {timeout: 5000, env: {...process.env, NODE_OPTIONS: ""}})
    .catch((error) => ({stdout: String(error.stdout), code: error.code}));
  expect("code" in run && run.code).toBe(1);
  expect(JSON.parse(run.stdout)).toMatchObject({command: "agent-tools serve", status: "error", exitCode: 1, diagnostics: [{ruleId: "KERNEL-FLAG-01"}]});
}, 10000);

it("refuses an ignored workspace override before a mutating archive can touch cwd", async () => {
  const parent = await mkdtemp(join(tmpdir(), "forge-root-override-"));
  const cwd = join(parent, "caller"); const target = join(parent, "target");
  const rel = "docs/sessions/2000-01-01-00-00-00-fixture.md";
  try {
    for (const dir of [cwd, target]) { await mkdir(join(dir, "docs/sessions"), {recursive: true}); await writeFile(join(dir, rel), "---\nid: 2000-01-01-00-00-00-fixture\nstatus: closed\n---\nfixture\n"); }
    const run = await promisify(execFile)(process.execPath, [resolve("bin/cli.ts"), "docs.archive", "--root", target, "--json"], {cwd, env: {...process.env, NODE_OPTIONS: ""}})
      .catch((error) => ({stdout: String(error.stdout), code: error.code}));
    expect("code" in run && run.code).toBe(1);
    expect(JSON.parse(run.stdout).diagnostics).toContainEqual(expect.objectContaining({ruleId: "KERNEL-FLAG-01", severity: "error"}));
    for (const dir of [cwd, target]) { expect(await readFile(join(dir, rel), "utf8")).toContain("fixture"); await expect(access(join(dir, "docs/sessions/archive"))).rejects.toThrow(); }
  } finally { await rm(parent, {recursive: true, force: true}); }
}, 30000);

it("refuses an out-of-vocabulary flag before executing the lifecycle handler", async () => {
  const run = await promisify(execFile)(process.execPath, [resolve("bin/cli.ts"), "flow.open", "--kind", "invalid", "--slug", "enum-check", "--dry-run", "--json"], {env: {...process.env, NODE_OPTIONS: ""}})
    .catch((error) => ({stdout: String(error.stdout), code: error.code}));
  expect("code" in run && run.code).toBe(1);
  expect(JSON.parse(run.stdout)).toMatchObject({status: "error", exitCode: 1, diagnostics: [{ruleId: "KERNEL-FLAG-11"}]});
}, 30000);

it("reports an unknown command with a registered correction in JSON", async () => {
  const run = await promisify(execFile)(process.execPath, [resolve("bin/cli.ts"), "flow.integrat", "--json"], {env: {...process.env, NODE_OPTIONS: ""}})
    .catch((error) => ({stdout: String(error.stdout), code: error.code}));
  expect("code" in run && run.code).toBe(1);
  expect(JSON.parse(run.stdout)).toMatchObject({status: "error", exitCode: 1, diagnostics: [{ruleId: "KERNEL-CMD-01", didYouMeanCommand: "flow.integrate"}]});
}, 30000);

it("reports a missing string value in a failed JSON envelope", async () => {
  const cli = resolve("bin/cli.ts");
  const run = await promisify(execFile)(process.execPath, [cli, "flow.integrate", "--branch", "--json"], {env: {...process.env, NODE_OPTIONS: ""}})
    .catch((error) => ({stdout: String(error.stdout), code: error.code}));
  expect("code" in run && run.code).toBe(1);
  const output = JSON.parse(run.stdout);
  expect(output).toMatchObject({status: "error", exitCode: 1, diagnostics: [{ruleId: "KERNEL-FLAG-02", severity: "error"}]});
}, 30000);
