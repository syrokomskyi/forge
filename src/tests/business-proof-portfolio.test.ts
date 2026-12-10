/*
<MODULE_CONTRACT>
<purpose>RFC-0043 AC-10 proof portfolio — clean temporary end-to-end evidence for business creation, product targeting, validation, session flow, instructions, adoption/refusal, extraction, runtime authority, and version refusal.</purpose>
<non-goals>
  <item>No Warpgogol-specific topology or migration behavior — fixtures are independent temporary repositories.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, readFile, writeFile, chmod } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
  runBusinessCreate,
  runBusinessProjectAdopt,
  runBusinessProjectCreate,
  runBusinessProjectExtract,
} from "../business/lifecycle.ts";
import { loadBusinessManifest, loadBusinessRoster, loadManagedProductManifest } from "../business/manifest.ts";
import { productLocalForgeBinary } from "../business/trust-boundary.ts";
import { authoritativeForgeBinaryForSync } from "../business/runtime.ts";
import { runValidate } from "../../os/core/handlers/validate.ts";
import { runFlowOpen } from "../../os/flow/handlers/flow-open.ts";
import {
  initGitRepo,
  makeBusinessContext,
  writeProofProfile,
  forgePackageRoot,
} from "./helpers/business-test.ts";

let tempDir: string;
let businessRoot: string;

function git(root: string, args: string[]): void {
  execFileSync("git", args, { cwd: root, stdio: "pipe" });
}

async function commitAndCreateDevelop(productRoot: string): Promise<void> {
  git(productRoot, ["config", "user.email", "proof@example.test"]);
  git(productRoot, ["config", "user.name", "Proof"]);
  git(productRoot, ["add", "-A"]);
  git(productRoot, ["commit", "-m", "chore: proof fixture"]);
  git(productRoot, ["checkout", "-b", "develop"]);
}

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "business-proof-"));
  businessRoot = path.join(tempDir, "business");
  await mkdir(businessRoot, { recursive: true });
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
}, 180000);

test("RFC-0043 proof portfolio runs in a clean temporary business", async () => {
  // 1. Create a control plane with first product alpha, then a second product beta.
  const created = await runBusinessCreate(
    { argv: [], flags: { "first-product": "alpha", profile: "forge-shell" } },
    makeBusinessContext(businessRoot),
  );
  expect(created.exitCode, JSON.stringify(created.data)).toBe(0);
  const createdBeta = await runBusinessProjectCreate(
    { argv: [], flags: { id: "beta", profile: "forge-shell" } },
    makeBusinessContext(businessRoot),
  );
  expect(createdBeta.exitCode, JSON.stringify(createdBeta.data)).toBe(0);

  const business = await loadBusinessManifest(businessRoot);
  expect(business).toMatchObject({ role: "business-control-plane", mode: "direct", productsDir: "products" });
  expect((await loadBusinessRoster(businessRoot)).products.map((p) => p.id).sort()).toEqual(["alpha", "beta"]);

  // 2. Central validation executes the product profile subprocess inside products/beta.
  const betaRoot = path.join(businessRoot, "products", "beta");
  await writeProofProfile(betaRoot);
  const validation = await runValidate(
    { argv: [], flags: { product: "beta" } },
    makeBusinessContext(businessRoot),
  );
  expect(validation.exitCode, JSON.stringify(validation.data)).toBe(0);
  expect(validation.data?.product).toBe("beta");
  expect(validation.data?.artifacts[0]?.stdout).toContain(betaRoot);

  // 3. The business root is direct-only; session mode is opened against the product repository.
  const direct = await runFlowOpen(
    { argv: [], flags: { kind: "session", slug: "proof" } },
    makeBusinessContext(businessRoot),
  );
  expect(direct.exitCode).toBe(1);
  expect(direct.data?.diagnostics[0]?.ruleId).toBe("BIZ-DIRECT-01");

  await commitAndCreateDevelop(betaRoot);
  const flow = await runFlowOpen(
    { argv: [], flags: { kind: "session", slug: "proof", product: "beta", "dry-run": true } },
    makeBusinessContext(businessRoot),
  );
  expect(flow.exitCode, JSON.stringify(flow.data?.diagnostics)).toBe(0);
  expect(flow.data?.worktree).toContain("beta@auto-session-");

  // 4. Managed products — including the special forge product id — do not carry a runtime artifact.
  const alphaRoot = path.join(businessRoot, "products", "alpha");
  for (const productRoot of [alphaRoot, betaRoot]) {
    const pkg = JSON.parse(await readFile(path.join(productRoot, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.["@warpgogol/forge"]).toBeUndefined();
    expect(pkg.devDependencies?.["@warpgogol/forge"]).toBeUndefined();
    expect(productLocalForgeBinary(productRoot)).toBeNull();
    expect((await loadManagedProductManifest(productRoot))?.mode).toBe("session");
  }
  const forgeProductRoot = path.join(businessRoot, "products", "forge");
  await mkdir(forgeProductRoot, { recursive: true });
  await writeFile(path.join(forgeProductRoot, "package.json"), JSON.stringify({ name: "forge-product" }), "utf8");
  expect(productLocalForgeBinary(forgeProductRoot)).toBeNull();

  // The special products/forge clone is governed by the root's npm-released
  // Forge, never by a self-hosted build artifact inside the product. The
  // fixture materializes the root binary as a thin executable launcher into
  // the exact npm package installed in this monorepo as forge-stable.
  const monorepoRoot = path.join(forgePackageRoot(), "..", "..");
  const stableCli = path.join(monorepoRoot, "node_modules", "forge-stable", "bin", "cli.js");
  const rootBin = path.join(businessRoot, "node_modules", ".bin", "forge");
  await mkdir(path.dirname(rootBin), { recursive: true });
  await writeFile(rootBin, `#!/bin/sh\nexec node ${JSON.stringify(stableCli)} "$@"\n`, "utf8");
  await chmod(rootBin, 0o755);
  expect(existsSync(stableCli)).toBe(true);
  expect(authoritativeForgeBinaryForSync(forgeProductRoot)).toBe(rootBin);
  expect(productLocalForgeBinary(forgeProductRoot)).toBeNull();
  const versionOutput = execFileSync(rootBin, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  expect(versionOutput).toMatch(/10\.13\.3|forge/i);

  // 5. Managed instructions stop standalone agents and point them back to the business root.
  const instructions = await readFile(path.join(betaRoot, "AGENTS.md"), "utf8");
  expect(instructions).toContain("Stop and ask the operator to open the business folder");
  expect(instructions).toContain("--product beta");

  // 6. Adoption refuses active autosessions before moving files.
  const dirtySource = path.join(tempDir, "dirty-source");
  await initGitRepo(dirtySource);
  await mkdir(path.join(dirtySource, ".git", "forge"), { recursive: true });
  await writeFile(
    path.join(dirtySource, ".git", "forge", "registry.yaml"),
    stringifyYaml({ schema: "forge/flow-registry@1", branches: [{ name: "auto/session-proof" }] }),
    "utf8",
  );
  const refusedAdopt = await runBusinessProjectAdopt(
    { argv: [], flags: { id: "gamma", from: dirtySource } },
    makeBusinessContext(businessRoot),
  );
  expect(refusedAdopt.exitCode).toBe(1);
  expect(refusedAdopt.data?.diagnostics[0]?.ruleId).toBe("BIZ-ADOPT-01");
  expect(existsSync(dirtySource)).toBe(true);

  // 7. Clean adoption moves and registers; extraction inverts it and restores standalone metadata.
  const cleanSource = path.join(tempDir, "clean-source");
  await initGitRepo(cleanSource);
  await writeFile(path.join(cleanSource, "package.json"), JSON.stringify({ name: "gamma", devDependencies: {} }, null, 2), "utf8");
  git(cleanSource, ["add", "package.json"]);
  git(cleanSource, ["commit", "-m", "chore: add package fixture"]);
  const adopted = await runBusinessProjectAdopt(
    { argv: [], flags: { id: "gamma", from: cleanSource } },
    makeBusinessContext(businessRoot),
  );
  expect(adopted.exitCode, JSON.stringify(adopted.data)).toBe(0);
  expect(existsSync(cleanSource)).toBe(false);
  expect((await loadBusinessRoster(businessRoot)).products.map((p) => p.id)).toContain("gamma");

  const extractedTo = path.join(tempDir, "gamma-extracted");
  const extracted = await runBusinessProjectExtract(
    { argv: [], flags: { id: "gamma", to: extractedTo } },
    makeBusinessContext(businessRoot),
  );
  expect(extracted.exitCode, JSON.stringify(extracted.data)).toBe(0);
  expect(existsSync(extractedTo)).toBe(true);
  expect((await loadBusinessRoster(businessRoot)).products.map((p) => p.id)).not.toContain("gamma");
  const extractedPkg = JSON.parse(await readFile(path.join(extractedTo, "package.json"), "utf8")) as {
    devDependencies?: Record<string, string>;
  };
  expect(extractedPkg.devDependencies?.["@warpgogol/forge"]).toBeDefined();

  // 8. Runtime-major mismatch refuses centrally before product execution.
  const forgeYamlPath = path.join(businessRoot, "forge.yaml");
  const config = parseYaml(await readFile(forgeYamlPath, "utf8")) as Record<string, unknown>;
  const businessBlock = config["business"] as Record<string, unknown>;
  businessBlock["forgeVersion"] = "999.0.0";
  config["business"] = businessBlock;
  await writeFile(forgeYamlPath, stringifyYaml(config), "utf8");
  const incompatible = await runValidate(
    { argv: [], flags: { product: "beta" } },
    makeBusinessContext(businessRoot),
  );
  expect(incompatible.exitCode).toBe(1);
  expect(incompatible.data?.diagnostics?.[0]?.ruleId).toBe("BIZ-TARGET-04");

  // 9. A lifecycle failure did not silently register a partial product outside the explicit gamma lifecycle.
  const finalRoster = await loadBusinessRoster(businessRoot);
  expect(finalRoster.products.map((p) => p.id).sort()).toEqual(["alpha", "beta"]);
}, 180000);
