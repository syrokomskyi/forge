/*
<MODULE_CONTRACT>
<purpose>RFC-0043 business creation integration tests — in-place control-plane creation, first managed product, journaled success, and failure atomicity at the registration boundary.</purpose>
<non-goals>
  <item>No adoption/extraction coverage — dedicated lifecycle tests own that.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runBusinessCreate, runBusinessProjectCreate } from "../business/lifecycle.ts";
import { loadBusinessManifest, loadBusinessRoster, loadManagedProductManifest } from "../business/manifest.ts";
import { makeBusinessContext, writeMinimalBusiness } from "./helpers/business-test.ts";
import { ambientIo } from "../utils/io.ts";
import type { ExecOptions, ExecResult } from "../types.ts";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "business-create-test-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
}, 180000);

test("business.create creates a git control plane and first managed product without product-local Forge", async () => {
  const businessRoot = path.join(tempDir, "business");
  await mkdir(businessRoot, { recursive: true });
  const result = await runBusinessCreate(
    { argv: [], flags: { "first-product": "alpha", profile: "forge-shell" } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode, JSON.stringify(result.data)).toBe(0);
  expect(result.data?.status).toBe("pass");

  const manifest = await loadBusinessManifest(businessRoot);
  expect(manifest?.role).toBe("business-control-plane");
  expect(manifest?.mode).toBe("direct");
  expect(existsSync(path.join(businessRoot, ".git"))).toBe(true);
  expect(existsSync(path.join(businessRoot, "system", "products.yaml"))).toBe(true);

  const productRoot = path.join(businessRoot, "products", "alpha");
  const managed = await loadManagedProductManifest(productRoot);
  expect(managed?.id).toBe("alpha");
  expect(managed?.mode).toBe("session");
  expect(existsSync(path.join(productRoot, ".git"))).toBe(true);

  const pkg = JSON.parse(await readFile(path.join(productRoot, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  expect(pkg.dependencies?.["@warpgogol/forge"]).toBeUndefined();
  expect(pkg.devDependencies?.["@warpgogol/forge"]).toBeUndefined();
  expect(existsSync(path.join(productRoot, "node_modules", ".bin", "forge"))).toBe(false);

  expect(existsSync(path.join(productRoot, ".github"))).toBe(false);
  const nextSteps = await readFile(path.join(productRoot, "NEXT_STEPS.md"), "utf8");
  expect(nextSteps).toContain("managed product");
  expect(nextSteps).not.toContain("/forge-bootstrap");
  expect(nextSteps).not.toContain("flow.install");
  expect(nextSteps).not.toContain("pnpm exec forge");
  const planTemplate = await readFile(path.join(productRoot, "docs/plans/plan-0000-template.md"), "utf8");
  expect(planTemplate).not.toContain("pnpm exec forge");
  expect(planTemplate).toContain("../../node_modules/.bin/forge");

  const roster = await loadBusinessRoster(businessRoot);
  expect(roster.products.map((p) => p.id)).toEqual(["alpha"]);
}, 180000);


test("managed product scaffolding does not install product-local Forge authority", async () => {
  const businessRoot = path.join(tempDir, "business-managed-install");
  await mkdir(businessRoot, { recursive: true });
  const execCalls: Array<{ command: string; args: string[]; cwd: string | undefined }> = [];
  const recordingIo = {
    ...ambientIo,
    exec: async (command: string, args: string[], opts?: ExecOptions): Promise<ExecResult> => {
      execCalls.push({ command, args, cwd: opts?.cwd });
      if (command === "pnpm" || command === "npm") return { exitCode: 0, stdout: "", stderr: "" };
      return ambientIo.exec(command, args, opts);
    },
  };

  const result = await runBusinessCreate(
    { argv: [], flags: { "first-product": "alpha", profile: "forge-shell" } },
    { ...makeBusinessContext(businessRoot), io: recordingIo },
  );
  expect(result.exitCode, JSON.stringify(result.data)).toBe(0);

  const productRoot = path.join(businessRoot, "products", "alpha");
  const rootDependencyMutations = execCalls.filter(
    (call) => call.cwd === businessRoot && call.command === "pnpm" && call.args[0] === "add",
  );
  const productDependencyMutations = execCalls.filter(
    (call) => call.cwd === productRoot && call.command === "pnpm" && call.args[0] === "add",
  );
  const installsForgeRuntime = (args: string[]) =>
    args.some((arg) => arg === "@warpgogol/forge" || arg.startsWith("@warpgogol/forge@"));

  expect(rootDependencyMutations.some((call) => installsForgeRuntime(call.args))).toBe(true);
  expect(productDependencyMutations.length).toBeGreaterThan(0);
  expect(productDependencyMutations.some((call) => installsForgeRuntime(call.args))).toBe(false);
  expect(productDependencyMutations.some((call) => call.args.includes("prettier"))).toBe(true);
}, 180000);

test("business.project.create registers a second managed product", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const result = await runBusinessProjectCreate(
    { argv: [], flags: { id: "beta", profile: "forge-shell" } },
    makeBusinessContext(tempDir),
  );
  expect(result.exitCode).toBe(0);
  const roster = await loadBusinessRoster(tempDir);
  expect(roster.products.map((p) => p.id).sort()).toEqual(["alpha", "beta"]);
  expect((await loadManagedProductManifest(path.join(tempDir, "products", "beta")))?.id).toBe("beta");
}, 180000);

test("business.create dry-run writes nothing", async () => {
  const context = { ...makeBusinessContext(tempDir), dryRun: true };
  const result = await runBusinessCreate(
    { argv: [], flags: { "first-product": "alpha", profile: "forge-shell", "dry-run": true } },
    context,
  );
  expect(result.exitCode).toBe(0);
  expect(existsSync(path.join(tempDir, "forge.yaml"))).toBe(false);
  expect(existsSync(path.join(tempDir, "products"))).toBe(false);
});

test("creation failure leaves a journal and no registered partial product", async () => {
  await writeMinimalBusiness(tempDir, []);
  const productRoot = path.join(tempDir, "products", "alpha");
  await mkdir(productRoot, { recursive: true });
  await writeFile(path.join(productRoot, "occupied"), "x", "utf8");
  const result = await runBusinessProjectCreate(
    { argv: [], flags: { id: "alpha", profile: "forge-shell" } },
    makeBusinessContext(tempDir),
  );
  expect(result.exitCode).toBe(1);
  expect(result.data?.diagnostics[0]?.ruleId).toBe("BIZ-CREATE-03");
  const roster = await loadBusinessRoster(tempDir);
  expect(roster.products).toHaveLength(0);
  const operationsDir = path.join(tempDir, ".git", "forge", "business-operations");
  expect(existsSync(operationsDir)).toBe(true);
});
