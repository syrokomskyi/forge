/*
<MODULE_CONTRACT>
<purpose>RFC-0043 adoption tests — preflight refusals, clean physical adoption, runtime stripping, roster registration, and dry-run safety.</purpose>
<non-goals>
  <item>No extraction inverse coverage — extraction tests own that.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, readFile, rename, symlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { stringify as stringifyYaml } from "yaml";
import { runBusinessProjectAdopt } from "../business/lifecycle.ts";
import { loadBusinessRoster, loadManagedProductManifest } from "../business/manifest.ts";
import { initGitRepo, makeBusinessContext, writeMinimalBusiness } from "./helpers/business-test.ts";
import { advanceBusinessOperation, startBusinessOperation } from "../business/operation-journal.ts";

let tempDir: string;
let businessRoot: string;
let sourceRoot: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "business-adopt-test-"));
  businessRoot = path.join(tempDir, "business");
  sourceRoot = path.join(tempDir, "source");
  await mkdir(businessRoot, { recursive: true });
  await writeMinimalBusiness(businessRoot, []);
  await initGitRepo(sourceRoot);
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

test("adoption refuses an active Forge autosession before moving files", async () => {
  const registryDir = path.join(sourceRoot, ".git", "forge");
  await mkdir(registryDir, { recursive: true });
  await writeFile(
    path.join(registryDir, "registry.yaml"),
    stringifyYaml({ schema: "forge/flow-registry@1", branches: [{ name: "auto/session-x" }] }),
    "utf8",
  );
  const result = await runBusinessProjectAdopt(
    { argv: [], flags: { id: "alpha", from: sourceRoot } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode).toBe(1);
  expect(result.data?.diagnostics[0]?.ruleId).toBe("BIZ-ADOPT-01");
  expect(result.data?.diagnostics[0]?.message).toContain("autosessions");
  expect(existsSync(sourceRoot)).toBe(true);
  expect(existsSync(path.join(businessRoot, "products", "alpha"))).toBe(false);
});

test("adoption refuses dirty or untracked source state before moving files", async () => {
  await writeFile(path.join(sourceRoot, "dirty.txt"), "dirty", "utf8");
  const result = await runBusinessProjectAdopt(
    { argv: [], flags: { id: "alpha", from: sourceRoot } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode).toBe(1);
  expect(result.data?.diagnostics[0]?.message).toContain("dirty or untracked");
  expect(existsSync(sourceRoot)).toBe(true);
});

test("clean adoption moves the repository, strips runtime authority, and registers managed metadata", async () => {
  await mkdir(path.join(sourceRoot, "node_modules", ".bin"), { recursive: true });
  await writeFile(path.join(sourceRoot, "node_modules", ".bin", "forge"), "#!/bin/sh\n", "utf8");
  await writeFile(path.join(sourceRoot, "package.json"), JSON.stringify({ name: "source", devDependencies: { "@warpgogol/forge": "^10.0.0" } }), "utf8");
  await writeFile(path.join(sourceRoot, "forge.yaml"), stringifyYaml({ schema: "forge/config@1", profile: "forge-shell" }), "utf8");
  await initGitRepo(path.join(tempDir, "ignore"));
  // commit the runtime fixture files in source so the dirty preflight remains clean
  const { execFileSync } = await import("node:child_process");
  execFileSync("git", ["add", "-A"], { cwd: sourceRoot });
  execFileSync("git", ["commit", "-m", "chore: add runtime fixture"], { cwd: sourceRoot });

  const result = await runBusinessProjectAdopt(
    { argv: [], flags: { id: "alpha", from: sourceRoot } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode, JSON.stringify(result.data)).toBe(0);
  const target = path.join(businessRoot, "products", "alpha");
  expect(existsSync(sourceRoot)).toBe(false);
  expect(existsSync(target)).toBe(true);
  expect((await loadManagedProductManifest(target))?.id).toBe("alpha");
  const roster = await loadBusinessRoster(businessRoot);
  expect(roster.products[0]).toMatchObject({ id: "alpha", path: "products/alpha", profile: "forge-shell" });
  const pkg = JSON.parse(await readFile(path.join(target, "package.json"), "utf8")) as { devDependencies?: Record<string, string> };
  expect(pkg.devDependencies?.["@warpgogol/forge"]).toBeUndefined();
  expect(existsSync(path.join(target, "node_modules", ".bin", "forge"))).toBe(false);
});


test("adoption refuses symlinked source paths before moving files", async () => {
  const realSource = path.join(tempDir, "real-source");
  await initGitRepo(realSource);
  const linkedSource = path.join(tempDir, "linked-source");
  await symlink(realSource, linkedSource, "dir");
  const result = await runBusinessProjectAdopt(
    { argv: [], flags: { id: "alpha", from: linkedSource } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode).toBe(1);
  expect(result.data?.diagnostics[0]?.message).toContain("symlink");
  expect(existsSync(realSource)).toBe(true);
});

test("adoption refuses nested git submodules before moving files", async () => {
  await writeFile(path.join(sourceRoot, ".gitmodules"), "[submodule \"nested\"]\n\tpath = nested\n\turl = ../nested\n", "utf8");
  const result = await runBusinessProjectAdopt(
    { argv: [], flags: { id: "alpha", from: sourceRoot } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode).toBe(1);
  expect(result.data?.diagnostics[0]?.message).toContain("submodules");
  expect(existsSync(sourceRoot)).toBe(true);
});

test("an interrupted post-move adoption resumes registration instead of silently partial-registering", async () => {
  const target = path.join(businessRoot, "products", "alpha");
  await mkdir(path.dirname(target), { recursive: true });
  let operation = await startBusinessOperation({
    command: "business.project.adopt",
    businessRoot,
    productId: "alpha",
    sourcePath: sourceRoot,
    targetPath: target,
  });
  await rename(sourceRoot, target);
  operation = await advanceBusinessOperation(operation, "source-moved", { movedPaths: [{ from: sourceRoot, to: target }] });
  expect(operation.phase).toBe("source-moved");

  const result = await runBusinessProjectAdopt(
    { argv: [], flags: { id: "alpha", from: sourceRoot } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode, JSON.stringify(result.data)).toBe(0);
  expect(result.summary).toContain("resumed");
  const roster = await loadBusinessRoster(businessRoot);
  expect(roster.products.map((p) => p.id)).toEqual(["alpha"]);
  expect((await loadManagedProductManifest(target))?.id).toBe("alpha");
});

test("adoption dry-run does not move the source", async () => {
  const context = { ...makeBusinessContext(businessRoot), dryRun: true };
  const result = await runBusinessProjectAdopt(
    { argv: [], flags: { id: "alpha", from: sourceRoot, "dry-run": true } },
    context,
  );
  expect(result.exitCode).toBe(0);
  expect(existsSync(sourceRoot)).toBe(true);
  expect(existsSync(path.join(businessRoot, "products", "alpha"))).toBe(false);
});
