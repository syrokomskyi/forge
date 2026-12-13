/*
<MODULE_CONTRACT>
<purpose>F-0029 ci.validate contract tests — explicit verifier-closure loading, non-authoritative read-only eligibility, closure dependency confinement, and project-local plugin refusal.</purpose>
<non-goals><item>No workflow-template or npm-publication test; those are rollout surfaces.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0029: initial suite.</item></CHANGE_SUMMARY>
*/

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ForgeCommandInput, ForgeRuntimeContext } from "../../../src/types.ts";
import { runCiValidate } from "./ci-validate.ts";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function tempdir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function write(root: string, rel: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
}

function consumer(pluginEntry = "forge-typescript"): string {
  const root = tempdir("ci-validate-consumer-");
  write(root, "forge.yaml", `schema: forge/config@1\nproject:\n  name: demo\nplugins:\n  - ${pluginEntry}\n`);
  return root;
}

function closure(commandBody: string, opts: { dependency?: boolean; localName?: string } = {}): string {
  const root = tempdir("ci-validate-closure-");
  const dependency = opts.dependency ?? true;
  write(root, "package.json", JSON.stringify({
    name: "closure-test",
    private: true,
    type: "module",
    dependencies: dependency ? { "@warpgogol/forge-typescript": "0.0.0-test" } : {},
  }, null, 2));
  const plugin = path.join(root, "node_modules/@warpgogol/forge-typescript");
  write(plugin, "forge.plugin.yaml", `schema: forge:plugin-manifest/v1
id: forge-typescript
version: 0.0.0-test
forgeRange: ">=10.0.0"
capabilities:
  filesystem: read
  network: false
  gitMutation: false
registers:
  commands:
    - dist/commands/demo.js
`);
  write(plugin, "dist/commands/demo.js", commandBody);
  return root;
}

function commandSource(extraMetadata = ""): string {
  return `export const command = {
  id: "demo.validate",
  scope: "workspace",
  description: "demo validator",
  ${extraMetadata}
  async run() { return { status: "pass" }; }
};
export default command;
`;
}

const inp = (flags: Record<string, unknown>): ForgeCommandInput => ({ argv: [], flags: flags as ForgeCommandInput["flags"] });
const ctx = (root: string): ForgeRuntimeContext => ({
  workspaceRoot: root,
  logger: { section: () => {}, info: () => {}, warn: () => {}, error: () => {}, success: () => {} },
  dryRun: false,
  outputFormat: "json",
});

const eligible = 'mutatesState: false, writes: [],';

describe("ci.validate (F-0029)", () => {
  it("executes a declared read-only validator from the explicit closure", async () => {
    const root = consumer();
    const close = closure(commandSource(eligible));
    const result = await runCiValidate(inp({ closure: close, command: ["demo.validate"] }), ctx(root));
    expect(result.exitCode).toBe(0);
    expect(result.data?.status).toBe("pass");
    expect(result.data?.results[0]?.plugin).toBe("forge-typescript");
  });

  it("refuses a plugin absent from the closure dependency manifest even when physically present", async () => {
    const root = consumer();
    const close = closure(commandSource(eligible), { dependency: false });
    const result = await runCiValidate(inp({ closure: close, command: ["demo.validate"] }), ctx(root));
    expect(result.exitCode).toBe(1);
    expect(result.data?.errors.join("\n")).toContain("not an npm dependency");
  });

  it("refuses commands not declared as non-mutating offline validators", async () => {
    const root = consumer();
    const close = closure(commandSource('mutatesState: true,'));
    const result = await runCiValidate(inp({ closure: close, command: ["demo.validate"] }), ctx(root));
    expect(result.exitCode).toBe(1);
    expect(result.data?.results[0]?.summary).toContain("not declared as a non-mutating offline validator");
  });

  it("refuses project-local plugin entries in verifier mode", async () => {
    const root = consumer("./plugins/demo");
    const close = closure(commandSource(eligible));
    const result = await runCiValidate(inp({ closure: close, command: ["demo.validate"] }), ctx(root));
    expect(result.exitCode).toBe(1);
    expect(result.data?.errors.join("\n")).toContain("project-local");
  });

  it("refuses a closure inside the product checkout", async () => {
    const root = consumer();
    const close = path.join(root, "closure");
    mkdirSync(close, { recursive: true });
    writeFileSync(path.join(close, "package.json"), "{}");
    const result = await runCiValidate(inp({ closure: close, command: ["demo.validate"] }), ctx(root));
    expect(result.exitCode).toBe(1);
    expect(result.data?.errors.join("\n")).toContain("outside the product checkout");
  });
});
