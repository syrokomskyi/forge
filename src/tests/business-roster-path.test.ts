/*
<MODULE_CONTRACT>
<purpose>RFC-0043 roster-path regression tests — a business roster may coexist with advanced federation data by moving to business.roster while lifecycle writes honor that configured path.</purpose>
<non-goals>
  <item>No system-federation schema validation — forge-system owns that contract.</item>
</non-goals>
<CHANGE_SUMMARY>
  <item>RFC-0043: repair vNext business roster-path coexistence coverage</item>
</CHANGE_SUMMARY>
</MODULE_CONTRACT>
*/

// Defect: wave8-forge-system-closure schema collision; pre-fix sha
// 11b7020fcbb836a89bb14c6355ef9683e472462a.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { runBusinessProjectAdopt } from "../business/lifecycle.ts";
import { loadBusinessRoster, writeBusinessRoster } from "../business/manifest.ts";
import { businessManifestSchema } from "../business/types.ts";
import { initGitRepo, makeBusinessContext } from "./helpers/business-test.ts";

const SYSTEM_PRODUCTS_YAML = `schema: forge/system-products@1
products:
  - id: federation-alpha
    remote: https://example.invalid/federation-alpha.git
    offers: []
`;

function businessManifest(roster: string): Record<string, unknown> {
  return {
    schema: "forge/business@1",
    role: "business-control-plane",
    mode: "direct",
    forgeVersion: "11.0.0",
    productsDir: "products",
    roster,
  };
}

async function writeBusinessFixture(root: string, roster: string): Promise<void> {
  await mkdir(path.join(root, "system"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "business-fixture" }), "utf8");
  await writeFile(
    path.join(root, "forge.yaml"),
    stringifyYaml({
      schema: "forge/config@1",
      project: { name: "business-fixture", stack: [], packageManager: "pnpm" },
      business: businessManifest(roster),
    }),
    "utf8",
  );
  await writeFile(path.join(root, "system", "products.yaml"), SYSTEM_PRODUCTS_YAML, "utf8");
}

test("business manifest accepts a custom roster path for federation coexistence", () => {
  expect(() => businessManifestSchema.parse(businessManifest("system/business-products.yaml"))).not.toThrow();
});

test("business manifest rejects roster paths that escape the control-plane root", () => {
  for (const roster of ["../products.yaml", "system/../products.yaml", "/tmp/products.yaml", "C:\\tmp\\products.yaml"]) {
    expect(() => businessManifestSchema.parse(businessManifest(roster)), roster).toThrow();
  }
});

test("business roster IO honors business.roster and leaves system/products.yaml to federation data", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "business-roster-path-"));
  try {
    await writeBusinessFixture(root, "system/business-products.yaml");
    await writeBusinessRoster(root, {
      schema: "forge/business-roster@1",
      products: [
        { id: "alpha", path: "products/alpha", remote: null, profile: "forge-shell", status: "active" },
      ],
    });

    expect(existsSync(path.join(root, "system", "business-products.yaml"))).toBe(true);
    await expect(readFile(path.join(root, "system", "products.yaml"), "utf8")).resolves.toBe(SYSTEM_PRODUCTS_YAML);
    const roster = await loadBusinessRoster(root);
    expect(roster.products.map((product) => product.id)).toEqual(["alpha"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("adoption registers the product at the custom business.roster path", async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), "business-roster-adopt-"));
  const businessRoot = path.join(tempDir, "business");
  const sourceRoot = path.join(tempDir, "source");
  try {
    await writeBusinessFixture(businessRoot, "system/business-products.yaml");
    await initGitRepo(sourceRoot);
    await writeFile(path.join(sourceRoot, "forge.yaml"), stringifyYaml({ schema: "forge/config@1", profile: "forge-shell" }), "utf8");
    execFileSync("git", ["add", "-A"], { cwd: sourceRoot });
    execFileSync("git", ["commit", "-m", "chore: add forge fixture"], { cwd: sourceRoot });

    const result = await runBusinessProjectAdopt(
      { argv: [], flags: { id: "alpha", from: sourceRoot } },
      makeBusinessContext(businessRoot),
    );

    expect(result.exitCode, JSON.stringify(result.data)).toBe(0);
    const customRosterPath = path.join(businessRoot, "system", "business-products.yaml");
    expect(existsSync(customRosterPath)).toBe(true);
    const roster = parseYaml(await readFile(customRosterPath, "utf8")) as {
      products?: Array<{ id?: string; path?: string }>;
    };
    expect(roster.products?.map((product) => product.id)).toEqual(["alpha"]);
    await expect(readFile(path.join(businessRoot, "system", "products.yaml"), "utf8")).resolves.toBe(SYSTEM_PRODUCTS_YAML);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
