/*
<MODULE_CONTRACT>
<purpose>RFC-0043 centralized runtime tests — managed products carry no npm Forge runtime while central validation/session targeting executes from the business root.</purpose>
<non-goals>
  <item>No adoption/extraction coverage.</item>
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
import { runValidate } from "../../os/core/handlers/validate.ts";
import { runBuild } from "../../os/core/handlers/build.ts";
import { runDev } from "../../os/core/handlers/dev.ts";
import { runDeterminismCheck } from "../../os/core/handlers/determinism-check.ts";
import { runAssetsList } from "../../os/core/handlers/assets-list.ts";
import { runAssetsCheck } from "../../os/core/handlers/assets-check.ts";
import { runReleasePrepare } from "../../os/core/handlers/release-prepare.ts";
import { runReleasePublish } from "../../os/core/handlers/release-publish.ts";
import { runDoctor } from "../onboarding/doctor.ts";
import { resolveProductTarget } from "../business/targeting.ts";
import { productLocalForgeBinary } from "../business/trust-boundary.ts";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { makeBusinessContext, writeMinimalBusiness } from "./helpers/business-test.ts";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "business-runtime-test-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

test("managed product has no npm Forge dependency or binary while root targeting resolves centrally", async () => {
  await mkdir(tempDir, { recursive: true });
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  await writeFile(path.join(productRoot, "package.json"), JSON.stringify({ name: "alpha", devDependencies: {} }), "utf8");

  const pkg = JSON.parse(await readFile(path.join(productRoot, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  expect(pkg.dependencies?.["@warpgogol/forge"]).toBeUndefined();
  expect(pkg.devDependencies?.["@warpgogol/forge"]).toBeUndefined();
  expect(productLocalForgeBinary(productRoot)).toBeNull();

  const target = await resolveProductTarget(tempDir, "alpha");
  expect(target.businessRoot).toBe(tempDir);
  expect(target.productRoot).toBe(productRoot);
});

test("central validate invocation reaches the managed product context rather than a product-local runtime", async () => {
  await mkdir(tempDir, { recursive: true });
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const result = await runValidate(
    { argv: [], flags: { product: "alpha", "dry-run": true } },
    makeBusinessContext(tempDir),
  );
  expect(result.data?.product).toBe("alpha");
  expect(result.data?.command).toBe("forge.validate");
  expect(existsSync(path.join(tempDir, "products", "alpha", "node_modules", ".bin", "forge"))).toBe(false);
});


test("doctor treats absent .agents/skills as correct in a managed product", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  const result = await runDoctor({ argv: [], flags: {} }, makeBusinessContext(productRoot));
  const check = result.data?.checks.find((candidate) => candidate.name === ".agents/skills/");
  expect(check?.status).toBe("pass");
  expect(check?.message).toContain("absent as expected");
});

async function removeTopLevelProfile(productRoot: string): Promise<Record<string, unknown>> {
  const forgeYamlPath = path.join(productRoot, "forge.yaml");
  const config = parseYaml(await readFile(forgeYamlPath, "utf8")) as Record<string, unknown>;
  delete config["profile"];
  await writeFile(forgeYamlPath, stringifyYaml(config), "utf8");
  return config;
}


test("doctor uses the executing authority forge root in a managed product", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  const result = await runDoctor({ argv: [], flags: {} }, makeBusinessContext(productRoot));

  const profileCheck = result.data?.checks.find((candidate) => candidate.name === "profile-id-known");
  expect(profileCheck?.status).toBe("pass");
  expect(profileCheck?.message).toContain("resolved");

  const versionCheck = result.data?.checks.find((candidate) => candidate.name === "forge-version-sync");
  expect(versionCheck?.status).toBe("pass");
  expect(versionCheck?.message).toContain("business-root Forge authority");
});

test("managed product business.profile resolves when standalone top-level profile is absent", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  await removeTopLevelProfile(productRoot);

  const result = await runValidate(
    { argv: [], flags: { product: "alpha", "dry-run": true } },
    makeBusinessContext(tempDir),
  );
  expect(result.data?.product).toBe("alpha");
  expect(result.data?.profileId).toBe("forge-shell");
});

test("managed product lifecycle resolution scans plugin-shipped profiles", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha", profile: "typescript" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  const config = await removeTopLevelProfile(productRoot);
  config["plugins"] = ["packages/pluginx"];
  await mkdir(path.join(productRoot, "packages", "pluginx", "profiles"), { recursive: true });
  await writeFile(
    path.join(productRoot, "packages", "pluginx", "forge.plugin.yaml"),
    stringifyYaml({
      schema: "forge:plugin-manifest/v1",
      id: "pluginx",
      version: "1.0.0",
      forgeRange: ">=11.0.0",
      registers: { profiles: "profiles/" },
    }),
    "utf8",
  );
  await writeFile(
    path.join(productRoot, "packages", "pluginx", "profiles", "typescript.yaml"),
    stringifyYaml({
      schema: "forge/stack-profile@1",
      id: "typescript",
      displayName: "TypeScript fixture",
      detect: { anyOf: ["tsconfig.json"] },
      workspace: { dirs: ["src"], files: [] },
      install: [],
    }),
    "utf8",
  );
  await writeFile(path.join(productRoot, "forge.yaml"), stringifyYaml(config), "utf8");

  const result = await runValidate(
    { argv: [], flags: { product: "alpha", "dry-run": true } },
    makeBusinessContext(tempDir),
  );
  expect(result.data?.product).toBe("alpha");
  expect(result.data?.profileId).toBe("typescript");
});


async function writeLifecycleProofProfile(productRoot: string): Promise<string> {
  const profilePath = path.join(productRoot, "lifecycle-proof.yaml");
  await writeFile(
    profilePath,
    stringifyYaml({
      schema: "forge/stack-profile@1",
      id: "lifecycle-proof",
      displayName: "Lifecycle proof",
      detect: { anyOf: ["forge.yaml"] },
      workspace: { dirs: ["src"], files: [] },
      install: [],
      artifacts: [
        {
          id: "app",
          extensions: [".ts"],
          produce: { command: "node -e \"console.log('build-proof')\"", output: "dist/app.js" },
        },
      ],
      devServer: { command: "node -e \"console.log('dev-proof')\"", port: 4321 },
    }),
    "utf8",
  );
  return profilePath;
}

test("forge.build and forge.dev honor central --product targeting", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  const config = await removeTopLevelProfile(productRoot);
  const profilePath = await writeLifecycleProofProfile(productRoot);
  const business = config["business"] as Record<string, unknown>;
  business["profile"] = profilePath;
  await writeFile(path.join(productRoot, "forge.yaml"), stringifyYaml(config), "utf8");

  const build = await runBuild(
    { argv: [], flags: { product: "alpha", "dry-run": true } },
    makeBusinessContext(tempDir),
  );
  expect(build.exitCode ?? 0).toBe(0);
  expect(build.data?.product).toBe("alpha");
  expect(build.data?.profileId).toBe("lifecycle-proof");
  expect(build.data?.artifacts[0]?.command).toContain("build-proof");

  const dev = await runDev(
    { argv: [], flags: { product: "alpha", "dry-run": true } },
    makeBusinessContext(tempDir),
  );
  expect(dev.exitCode ?? 0).toBe(0);
  expect(dev.data?.product).toBe("alpha");
  expect(dev.data?.profileId).toBe("lifecycle-proof");
  expect(dev.data?.devServerCommand).toContain("dev-proof");
});

test("forge.build refuses an untargeted direct business control plane", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const result = await runBuild(
    { argv: [], flags: { "dry-run": true } },
    makeBusinessContext(tempDir),
  );
  expect(result.exitCode).toBe(1);
  expect(result.summary).toContain("BIZ-TARGET-01");
});


test("all lifecycle commands refuse an untargeted direct business control plane", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const context = makeBusinessContext(tempDir);
  const runners = [
    ["forge.determinism.check", runDeterminismCheck],
    ["forge.assets.list", runAssetsList],
    ["forge.assets.check", runAssetsCheck],
    ["forge.release.prepare", runReleasePrepare],
    ["forge.release.publish", runReleasePublish],
  ] as const;

  for (const [name, run] of runners) {
    const result = await run({ argv: [], flags: { "dry-run": true } }, context);
    expect(result.exitCode, name).toBe(1);
    expect(result.summary, name).toContain("BIZ-TARGET-01");
  }
});

test("discovery parity: non-mapping forge.yaml documents mark uncertainty (round-4 containment)", async () => {
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  for (const [label, content] of [
    ["empty document", ""],
    ["scalar document", "just-a-string\n"],
    ["sequence document", "- alpha\n- beta\n"],
  ] as const) {
    await writeFile(path.join(tempDir, "forge.yaml"), content, "utf8");
    const nested = path.join(tempDir, "nested");
    await mkdir(nested, { recursive: true });
    const discovery = businessDiscoverySync(nested);
    expect(discovery.uncertain, label).toBe(true);
    expect(discovery.root, label).toBeNull();
  }
});

test("discovery parity: a clean mapping without a business key is the only non-business signal", async () => {
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  await writeFile(path.join(tempDir, "forge.yaml"), "schema: forge/config@1\nproject:\n  name: plain\n", "utf8");
  const nested = path.join(tempDir, "nested");
  await mkdir(nested, { recursive: true });
  const discovery = businessDiscoverySync(nested);
  expect(discovery.uncertain).toBe(false);
  expect(discovery.root).toBeNull();
});

test("discovery parity: a schema/role-matching but otherwise invalid business manifest is uncertain (O1 helper-pinning)", async () => {
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  // schema and role match a control plane exactly, but mode violates the
  // control-plane invariant — strict validation cannot prove the topology.
  await writeFile(
    path.join(tempDir, "forge.yaml"),
    [
      "schema: forge/config@1",
      "project:",
      "  name: broken-root",
      "  stack: []",
      "  packageManager: pnpm",
      "business:",
      "  schema: forge/business@1",
      "  role: business-control-plane",
      "  mode: session",
      "  forgeVersion: 1.2.3",
      "  productsDir: products",
      "  roster: system/products.yaml",
      "",
    ].join("\n"),
    "utf8",
  );
  const nested = path.join(tempDir, "nested");
  await mkdir(nested, { recursive: true });
  const discovery = businessDiscoverySync(nested);
  expect(discovery.uncertain).toBe(true);
  expect(discovery.root).toBeNull();
});

test("async discovery parity: a malformed intermediate declaration no longer hides an enclosing valid root (round-3)", async () => {
  const { findBusinessRoot } = await import("../business/manifest.ts");
  await writeMinimalBusiness(tempDir, []);
  // Malformed intermediate hub: business-shaped but unprovable, beneath the valid root.
  const hub = path.join(tempDir, "products", "hub");
  await mkdir(hub, { recursive: true });
  await writeFile(path.join(hub, "forge.yaml"), "- a\n- sequence\n", "utf8");
  const nested = path.join(hub, "deep");
  await mkdir(nested, { recursive: true });
  const root = await findBusinessRoot(nested);
  expect(root).toBe(tempDir);
});

test("orphaned managed declaration: valid managed-product manifest with NO proven control plane is uncertain, not clean (round-6 self-authority)", async () => {
  // A schema-valid managed-product declaration alone must not switch off
  // central authority — it asserts an enclosing root that does not exist here.
  const orphan = path.join(tempDir, "lone-product");
  await mkdir(orphan, { recursive: true });
  await writeFile(
    path.join(orphan, "forge.yaml"),
    "schema: forge/config@1\nbusiness:\n  schema: forge/managed-product@1\n  role: managed-product\n  mode: session\n  id: alpha\n  profile: system\n  businessRoot: ../../\n  generatedAt: 2026-12-09T00:00:00.000Z\n",
    "utf8",
  );
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  const discovery = businessDiscoverySync(orphan);
  expect(discovery.root).toBeNull();
  expect(discovery.uncertain).toBe(true);
});

test("discovery parity: a dangling forge.yaml symlink is uncertain evidence, not clean absence (round-6)", async () => {
  const { symlink } = await import("node:fs/promises");
  await symlink(path.join(tempDir, "no-such-target.yaml"), path.join(tempDir, "forge.yaml"));
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  const discovery = businessDiscoverySync(tempDir);
  expect(discovery.uncertain).toBe(true);
});

test("discovery parity: tagged YAML root documents (set/map/binary) are not plain mappings — uncertain (round-6)", async () => {
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  for (const [label, doc] of [
    ["set", "!!set {a, b}\n"],
    ["binary", "!!binary aGVsbG8=\n"],
  ] as const) {
    const sub = path.join(tempDir, `tagged-${label}`);
    await mkdir(sub, { recursive: true });
    await writeFile(path.join(sub, "forge.yaml"), doc, "utf8");
    expect(businessDiscoverySync(sub).uncertain, label).toBe(true);
  }
});

test("targeting fail-closed: uncertain discovery with no proven root yields typed BIZ-TARGET-05, not silent standalone treatment (round-3)", async () => {
  const { resolveProductTarget } = await import("../business/targeting.ts");
  // Non-mapping forge.yaml — malformed in both discovery implementations, no root anywhere.
  await writeFile(path.join(tempDir, "forge.yaml"), "- a\n- sequence\n", "utf8");
  const nested = path.join(tempDir, "deep");
  await mkdir(nested, { recursive: true });
  const resolution = await resolveProductTarget(nested, "alpha");
  expect(resolution.businessRoot).toBeNull();
  const diag = resolution.diagnostics.find((d) => d.ruleId === "BIZ-TARGET-07");
  expect(diag, JSON.stringify(resolution.diagnostics)).toBeDefined();
});

test("targeting stays clean for genuinely non-business workspaces (no false uncertainty)", async () => {
  const { resolveProductTarget } = await import("../business/targeting.ts");
  await writeFile(path.join(tempDir, "forge.yaml"), "schema: forge/config@1\nproject:\n  name: plain\n", "utf8");
  const resolution = await resolveProductTarget(tempDir, "alpha");
  expect(resolution.businessRoot).toBeNull();
  expect(resolution.diagnostics.find((d) => d.ruleId === "BIZ-TARGET-07")).toBeUndefined();
});
