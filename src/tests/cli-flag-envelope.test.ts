/*
<MODULE_CONTRACT><purpose>Verify the actual CLI emits machine-readable failures for invalid flags.</purpose><non-goals><item>No product-owned ratchet policy.</item></non-goals></MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0419: flag errors cannot be mistaken for green JSON.</item></CHANGE_SUMMARY>
*/
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { expect, it } from "vitest";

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
