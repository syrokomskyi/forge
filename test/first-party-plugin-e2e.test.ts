/*
<MODULE_CONTRACT>
<purpose>
WP-5 proof-of-contract: the first-party forge-typescript plugin loads through the
v10 SDK loader and its commands execute against SDK ports — the same species path
any consumer plugin takes. Zero core special-casing.
</purpose>
<CHANGE_SUMMARY><item>WP-5: first-party e2e proof.</item></CHANGE_SUMMARY>
*/
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { loadPlugin } from "../src/sdk/loader.ts";
import { resolveSpawnPlan } from "../src/utils/spawn.ts";


function execPnpm(args: string[], cwd: string): void {
  const plan = resolveSpawnPlan("pnpm", args);
  const result = spawnSync(plan.command, plan.args, { cwd, stdio: "ignore", windowsVerbatimArguments: plan.verbatim });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`pnpm exited ${String(result.status)}`);
}

const MONOREPO_ROOT = join(__dirname, "..", "..", "..");
const PLUGIN_ENTRY = "packages/forge-typescript";
const PLUGIN_ENTRY_ABS = join(MONOREPO_ROOT, PLUGIN_ENTRY);
// Resolution runs from a neutral consumer root: the authoring repository's
// managed-product declaration points at the operator machine's control plane,
// which CI runners do not carry. The e2e subject is plugin loading/execution,
// while project-local discovery semantics have their own focused suites.
const NEUTRAL_CONSUMER_ROOT = mkdtempSync(join(tmpdir(), "forge-first-party-consumer-"));
afterAll(() => rmSync(NEUTRAL_CONSUMER_ROOT, { recursive: true, force: true }));
// Monorepo-context suite: the assertions address sibling packages or
// monorepo-root state that does not exist in the extracted standalone layout.
// The discriminating property is the pnpm workspace root marker — positional
// or basename checks fail for clones living under a packages/-shaped path.
const isMonorepoLayout = existsSync(join(MONOREPO_ROOT, "pnpm-workspace.yaml"));

describe.skipIf(!isMonorepoLayout)("first-party plugin end-to-end (WP-5 proof-of-contract)", () => {
  it("forge-typescript loads through the standard loader and executes commands", async () => {
    // Ensure dist is current — the plugin ships compiled output per RFC-1648.
    execPnpm(["exec", "tsc", "-p", "tsconfig.build.json"], join(MONOREPO_ROOT, PLUGIN_ENTRY));

    const loaded = await loadPlugin(PLUGIN_ENTRY_ABS, NEUTRAL_CONSUMER_ROOT, { workspaceRoot: MONOREPO_ROOT });
    expect(loaded.manifest.id).toBe("forge-typescript");
    expect(loaded.commands.length).toBeGreaterThanOrEqual(4);

    const ids = loaded.commands.map((c) => c.id).sort();
    expect(ids).toContain("ts.tsconfig.validate");
    expect(ids).toContain("ts.phantom.deps.validate");

    // Execute tsconfig validation against the monorepo itself — real workspace, real verdict.
    const tsconfigCmd = loaded.commands.find((c) => c.id === "ts.tsconfig.validate")!;
    const result = await tsconfigCmd.run(loaded.ctx, {});
    expect(["pass", "fail"]).toContain(result.status);
    // The monorepo root has no tsconfig.base.json — honest verdict is fail with TS-001 attribution.
    if (result.status === "fail") {
      expect(result.violations?.some((v) => v.ruleId === "TS-001")).toBe(true);
    }
  });

  it("capability enforcement binds first-party plugins identically — no special-casing", async () => {
    const loaded = await loadPlugin(PLUGIN_ENTRY_ABS, NEUTRAL_CONSUMER_ROOT, { workspaceRoot: MONOREPO_ROOT });
    // network not declared in the manifest — refused at the port.
    await expect(loaded.ctx.network.fetch("https://example.com")).rejects.toThrow(/capability violation/);
    // gitMutation not granted — mutating ops refused.
    await expect(loaded.ctx.git.exec(["commit", "-m", "x"])).rejects.toThrow(/capability violation/);
    // filesystem read granted — read works.
    await expect(loaded.ctx.workspace.exists("packages")).resolves.toBe(true);
  });

  it("all four first-party plugins load through the standard loader", async () => {
    for (const entry of ["packages/forge-typescript", "packages/forge-astro", "packages/forge-system", "packages/forge-repo-extract"]) {
      execPnpm(["exec", "tsc", "-p", "tsconfig.build.json"], join(MONOREPO_ROOT, entry));
      const loaded = await loadPlugin(join(MONOREPO_ROOT, entry), NEUTRAL_CONSUMER_ROOT, { workspaceRoot: MONOREPO_ROOT });
      expect(loaded.commands.length).toBeGreaterThanOrEqual(2);
      expect(loaded.manifest.forgeRange).toBeTruthy();
      // every command honors the CommandModule contract shape
      for (const cmd of loaded.commands) {
        expect(typeof cmd.id).toBe("string");
        expect(typeof cmd.run).toBe("function");
        expect(["repo", "workspace", "system"]).toContain(cmd.scope);
      }
      if (loaded.manifest.id === "forge-system") {
        const mapValidate = loaded.commands.find((cmd) => cmd.id === "system.map.validate");
        expect(mapValidate).toBeTruthy();
        const verdict = await mapValidate!.run(loaded.ctx, {});
        expect(verdict.status).toBe("fail");
        expect(verdict.violations?.some((v) => v.ruleId === "SYSTEM-01")).toBe(true);
      }
    }
  });
});
