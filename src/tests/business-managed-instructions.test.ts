/*
<MODULE_CONTRACT>
<purpose>RFC-0043 managed instruction tests — generated product guidance is derived from managed metadata, stops standalone agents, and forbids product-local authority.</purpose>
<non-goals>
  <item>No full AGENTS.md generator golden coverage — existing generator tests own generic rendering.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runBusinessProjectCreate, managedProductInstructions } from "../business/lifecycle.ts";
import { loadManagedProductManifest } from "../business/manifest.ts";
import { makeBusinessContext, writeMinimalBusiness } from "./helpers/business-test.ts";
import { runAgentsGenerate } from "../onboarding/agents-generate.ts";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "business-instructions-test-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
}, 180000);

test("managed instructions contain the fixed standalone-stop rule and product authority prohibitions", () => {
  const text = managedProductInstructions("alpha", "/tmp/business");
  expect(text).toContain("Stop and ask the operator to open the business folder");
  expect(text).toContain("--product alpha");
  expect(text).toContain("one coherent product workstream");
  expect(text).toContain("multiple atomic commits");
  expect(text).toContain("business control plane itself uses direct mode");
  expect(text).toContain("Do not install `@warpgogol/forge`");
  expect(text).toContain("not treat product-local hooks or shell strings as governance authority");
});

test("created managed product instructions are generated from managed-product metadata", async () => {
  await mkdir(tempDir, { recursive: true });
  await writeMinimalBusiness(tempDir, []);
  const result = await runBusinessProjectCreate(
    { argv: [], flags: { id: "alpha", profile: "forge-shell" } },
    makeBusinessContext(tempDir),
  );
  expect(result.exitCode, JSON.stringify(result.data)).toBe(0);
  const productRoot = path.join(tempDir, "products", "alpha");
  const manifest = await loadManagedProductManifest(productRoot);
  expect(manifest?.schema).toBe("forge/managed-product@1");
  const instructions = await readFile(path.join(productRoot, "AGENTS.md"), "utf8");
  expect(instructions).toContain("Stop and ask the operator to open the business folder");
  expect(instructions).toContain(manifest!.id);
  expect(instructions).not.toContain("forge create --in-place");
}, 180000);

test("forge.agents.generate renders managed-product stop instructions instead of the generic routing surface", async () => {
  await mkdir(tempDir, { recursive: true });
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  const result = await runAgentsGenerate({ argv: [], flags: {} }, makeBusinessContext(productRoot));
  expect(result.exitCode, result.summary).toBe(0);
  const instructions = await readFile(path.join(productRoot, "AGENTS.md"), "utf8");
  expect(instructions).toContain("This repository is managed product `alpha`");
  expect(instructions).toContain("Stop and ask the operator to open the business folder");
  expect(instructions).toContain("forge validate --product alpha");
  expect(instructions).toContain("one coherent product workstream");
  expect(instructions).toContain("business control plane itself uses direct mode");
  expect(instructions).not.toContain("## Skills");
  expect(instructions).not.toContain("Every session starts with");
});

test("forge.agents.generate renders direct-mode topology for a business control plane", async () => {
  await mkdir(tempDir, { recursive: true });
  await writeMinimalBusiness(tempDir, []);
  const result = await runAgentsGenerate({ argv: [], flags: {} }, makeBusinessContext(tempDir));
  expect(result.exitCode, result.summary).toBe(0);
  const instructions = await readFile(path.join(tempDir, "AGENTS.md"), "utf8");
  expect(instructions).toContain("This repository is the business control plane");
  expect(instructions).toContain("direct mode");
  expect(instructions).toContain("--product <id>");
  expect(instructions).not.toContain("Every session starts with");
});

test("shared agent operating model branches lifecycle behavior by repository role", async () => {
  const operatingModel = await readFile(
    path.join(import.meta.dirname, "..", "..", "skills", "_shared", "agent-operating-model.md"),
    "utf8",
  );
  expect(operatingModel).toContain("## Forge topology role branch");
  expect(operatingModel).toContain("role: business-control-plane");
  expect(operatingModel).toContain("role: managed-product");
  expect(operatingModel).toContain("role: standalone-project");
  expect(operatingModel).toContain("--product <id>");
});
