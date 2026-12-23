/*
<MODULE_CONTRACT>
<purpose>RFC-0043 context-targeting tests — argv re-entry shape, target existence checks, authority-closed plugin activation and central npm plugin resolution for managed products.</purpose>
<non-goals>
  <item>No command executor behavior — product commands own their semantics after re-entry.</item>
</non-goals>
<CHANGE_SUMMARY>
  <item>RFC-0045: dual-scope doctor regression coverage (CTP-10)</item>
</CHANGE_SUMMARY>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  readProductFlag,
  resolveContextProductTarget,
  stripProductFlag,
} from "../business/context-target.ts";
import { CONTROL_PLANE_COMMAND_TOPOLOGY } from "../business/command-topology.ts";
import { discoverPluginEntries, loadConsumerPlugins } from "../sdk/cli-bridge.ts";
import { loadPlugin, resolvePluginDir } from "../sdk/loader.ts";
import { scanWorkspaceNamespaces } from "../profiles/resolve.ts";
import {
  writeMinimalBusiness,
  forgePackageRoot,
} from "./helpers/business-test.ts";

const execFileAsync = promisify(execFile);

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function runCli(cwd: string, args: string[]): Promise<CliResult> {
  const cli = path.join(forgePackageRoot(), "bin", "cli.js");
  try {
    const result = await execFileAsync(process.execPath, [cli, ...args], { cwd });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: failure.code ?? 1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    };
  }
}

async function writePassingPublicSurface(productRoot: string): Promise<void> {
  await mkdir(path.join(productRoot, "docs", "concepts"), { recursive: true });
  await mkdir(path.join(productRoot, "docs", "reference"), { recursive: true });
  await writeFile(path.join(productRoot, "README.md"), "fixture product\n", "utf8");
  await writeFile(
    path.join(productRoot, "package.json"),
    JSON.stringify({ name: "fixture-product", engines: { node: ">=20" } }, null, 2),
    "utf8",
  );
  await writeFile(path.join(productRoot, "docs", "getting-started.md"), "# start\n", "utf8");
  await writeFile(path.join(productRoot, "docs", "concepts", "why-forge.md"), "# why\n", "utf8");
  await writeFile(path.join(productRoot, "docs", "reference", "cli.md"), "# cli\n", "utf8");
}

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "business-context-targeting-test-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

async function addPlugins(root: string, plugins: string[]): Promise<void> {
  const forgeYaml = path.join(root, "forge.yaml");
  const doc = parseYaml(await readFile(forgeYaml, "utf8")) as Record<string, unknown>;
  doc["plugins"] = plugins;
  await writeFile(forgeYaml, stringifyYaml(doc), "utf8");
}

test("readProductFlag accepts separate and inline forms and ignores positional text after --", () => {
  expect(readProductFlag(["--product", "alpha", "--json"])).toBe("alpha");
  expect(readProductFlag(["--product=beta"])).toBe("beta");
  expect(readProductFlag(["--", "--product", "gamma"])).toBeUndefined();
  expect(readProductFlag(["--product"])).toBeUndefined();
});

test("stripProductFlag removes separate and inline targeting forms without dropping other flags", () => {
  expect(
    stripProductFlag([
      "--product",
      "alpha",
      "--json",
      "--product=beta",
      "--artifact",
      "x",
      "--product",
    ]),
  ).toEqual(["--json", "--artifact", "x"]);
});

test("context product target resolves an existing roster checkout and refuses a missing product", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const hit = await resolveContextProductTarget(tempDir, "alpha", { forgeRoot: forgePackageRoot() });
  expect(hit.diagnostics).toEqual([]);
  expect(hit.productRoot).toBe(path.join(tempDir, "products", "alpha"));

  const missing = await resolveContextProductTarget(tempDir, "beta", { forgeRoot: forgePackageRoot() });
  expect(missing.diagnostics[0]?.ruleId).toBe("BIZ-TARGET-02");
});

test("context product target proves checkout existence before re-entry", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  await rm(path.join(tempDir, "products", "alpha"), { recursive: true, force: true });
  const missing = await resolveContextProductTarget(tempDir, "alpha", { forgeRoot: forgePackageRoot() });
  expect(missing.diagnostics[0]?.ruleId).toBe("BIZ-TARGET-06");
});

test("context-targeted batch covers product-shaped validation, status, and reviewed lifecycle surfaces", () => {
  const contextTargeted = Object.entries(CONTROL_PLANE_COMMAND_TOPOLOGY)
    .filter(([, topology]) => topology.controlPlane === "require-product" && topology.productTargeting === "context")
    .map(([name]) => name)
    .sort();
  expect(contextTargeted).toEqual([
    "astro.config.validate",
    "astro.content-collections.validate",
    "compass.audit.plan",
    "compass.audit.validate",
    "compass.docs.validate",
    "compass.validate",
    "flow.integrate",
    "forge.conformance.run",
    "forge.conformance.validate",
    "forge.package.health",
    "forge.port.validate",
    "forge.public-surface.validate",
    "motion.status",
    "repo.extract.plan.validate",
    "repo.extract.provenance.validate",
    "rfc.review.dispatch",
    "telemetry.export",
    "telemetry.migrate",
    "telemetry.rotate",
    "telemetry.validate",
    "ts.barrel.validate",
    "ts.import.boundaries.validate",
    "ts.package.exports.validate",
    "ts.phantom.deps.validate",
    "ts.strict.mode.validate",
    "ts.tsconfig.validate",
  ]);
});

test("dual-scope catalog classifies forge.doctor as allow + optional-context (CTP-10 regression)", () => {
  const doctorTopology = CONTROL_PLANE_COMMAND_TOPOLOGY["forge.doctor"];
  expect(doctorTopology?.controlPlane).toBe("allow");
  expect(doctorTopology?.productTargeting).toBe("optional-context");
});

test("dual-scope catalog classifies RFC-0091 friction boundary commands as optional-context", () => {
  for (const name of ["friction.jot", "friction.harvest.receipt", "friction.harvest.status"]) {
    const topology = CONTROL_PLANE_COMMAND_TOPOLOGY[name];
    expect(topology?.controlPlane, name).toBe("allow");
    expect(topology?.productTargeting, name).toBe("optional-context");
  }
});

test("CLI dual scope: doctor --product re-enters the product checkout instead of diagnosing the root (CTP-10 regression)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");

  const targeted = await runCli(tempDir, ["doctor", "--product", "alpha"]);
  expect(targeted.stdout).toContain(`Forge Doctor — ${productRoot}`);
  expect(targeted.stdout).not.toContain(`Forge Doctor — ${tempDir}\n`);

  const rootScoped = await runCli(tempDir, ["doctor"]);
  expect(rootScoped.stdout).toContain(`Forge Doctor — ${tempDir}`);

  // AC-3/OBS-1: root scope is byte-stable — a targeted run must not perturb
  // subsequent bare invocations, and the bare output repeats byte-identically.
  const bare1 = await runCli(tempDir, ["doctor"]);
  await runCli(tempDir, ["doctor", "--product", "alpha"]);
  const bare2 = await runCli(tempDir, ["doctor"]);
  expect(bare2.stdout).toBe(bare1.stdout);
}, 30000);

test("managed products activate only their own plugin entries; the authority closure does not activate itself product-wide", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  await addPlugins(tempDir, ["forge-typescript", "./root-plugin"]);
  await addPlugins(productRoot, ["packages/local-plugin"]);

  expect(discoverPluginEntries(productRoot)).toEqual(["packages/local-plugin"]);
});

test("npm plugin resolution uses only the business authority closure in a managed product", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  const centralPlugin = path.join(tempDir, "node_modules", "@warpgogol", "forge-typescript");
  await mkdir(centralPlugin, { recursive: true });
  await writeFile(path.join(centralPlugin, "package.json"), JSON.stringify({ name: "@warpgogol/forge-typescript" }), "utf8");

  expect(resolvePluginDir("forge-typescript", productRoot)).toBe(centralPlugin);
  expect(resolvePluginDir("@warpgogol/forge-typescript", productRoot)).toBe(centralPlugin);
});

test("npm plugin activation scopes runtimeClosure to the business authority node_modules in a managed product", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  const centralPlugin = path.join(tempDir, "node_modules", "@warpgogol", "forge-typescript");
  await mkdir(centralPlugin, { recursive: true });
  await writeFile(
    path.join(centralPlugin, "forge.plugin.yaml"),
    stringifyYaml({
      schema: "forge:plugin-manifest/v1",
      id: "forge-typescript",
      version: "1.0.0",
      forgeRange: ">=10.0.0",
      capabilities: { runtimeClosure: "read" },
      registers: {},
    }),
    "utf8",
  );
  await writeFile(
    path.join(centralPlugin, "package.json"),
    JSON.stringify({ name: "@warpgogol/forge-typescript", version: "1.0.0" }),
    "utf8",
  );
  await mkdir(path.join(tempDir, "node_modules", ".pnpm", "pin@1.0.0", "node_modules", "pin"), { recursive: true });
  await writeFile(path.join(tempDir, "node_modules", ".pnpm", "pin@1.0.0", "node_modules", "pin", "asset.txt"), "pinned bytes", "utf8");

  const loaded = await loadPlugin("forge-typescript", productRoot, { workspaceRoot: productRoot });
  expect(loaded.ctx.paths.runtimeClosureRoot?.()).toBe(path.join(tempDir, "node_modules"));
  expect(loaded.ctx.runtimeClosure).toBeDefined();
  await expect(
    loaded.ctx.runtimeClosure!.readFile(".pnpm/pin@1.0.0/node_modules/pin/asset.txt"),
  ).resolves.toBe("pinned bytes");
  await expect(
    loaded.ctx.runtimeClosure!.writeFile(".pnpm/pin@1.0.0/node_modules/pin/asset.txt", "tampered"),
  ).rejects.toThrow(/capability violation/);
});

test("plugin-shipped profile namespaces resolve through the business authority closure", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  const centralPlugin = path.join(tempDir, "node_modules", "@warpgogol", "forge-typescript");
  await mkdir(path.join(centralPlugin, "profiles"), { recursive: true });
  await writeFile(
    path.join(centralPlugin, "forge.plugin.yaml"),
    stringifyYaml({
      schema: "forge:plugin-manifest/v1",
      id: "forge-typescript",
      version: "1.0.0",
      forgeRange: ">=10.0.0",
      registers: { profiles: "profiles/" },
    }),
    "utf8",
  );
  await writeFile(
    path.join(centralPlugin, "package.json"),
    JSON.stringify({ name: "@warpgogol/forge-typescript", version: "1.0.0" }),
    "utf8",
  );
  await writeFile(
    path.join(centralPlugin, "profiles", "typescript.yaml"),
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

  const namespaces = scanWorkspaceNamespaces(productRoot, ["forge-typescript"]);
  expect(namespaces).toHaveLength(1);
  expect(namespaces[0]?.dir).toBe(path.join(centralPlugin, "profiles"));
  expect(namespaces[0]?.profiles.map((profile) => profile.id)).toContain("typescript");
});

test("CLI re-enters a product-local plugin command that declares context targeting", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  await addPlugins(productRoot, ["packages/local-plugin"]);
  const pluginDir = path.join(productRoot, "packages", "local-plugin");
  await mkdir(path.join(pluginDir, "dist"), { recursive: true });
  await writeFile(
    path.join(pluginDir, "forge.plugin.yaml"),
    stringifyYaml({
      schema: "forge:plugin-manifest/v1",
      id: "local-fixture",
      version: "0.1.0",
      forgeRange: ">=10.0.0",
      capabilities: { filesystem: "read" },
      registers: { commands: ["dist/local-check.js"] },
    }),
    "utf8",
  );
  await writeFile(
    path.join(pluginDir, "dist", "local-check.js"),
    `import { writeFileSync } from "node:fs";
    writeFileSync(process.cwd() + "/context-load-marker", "loaded");
    export default {
      id: "local.check",
      scope: "workspace",
      description: "local fixture check",
      topology: { controlPlane: "require-product", productTargeting: "context" },
      async run(ctx) {
        return { status: "pass", message: "local check", data: { root: ctx.paths.root() } };
      },
    };
`,
    "utf8",
  );

  const cli = path.join(forgePackageRoot(), "bin", "cli.js");
  const result = await execFileAsync(
    process.execPath,
    [cli, "local.check", "--product", "alpha", "--json"],
    { cwd: tempDir },
  );
  const output = JSON.parse(result.stdout) as { root?: string; exitCode?: number };
  expect(output.root).toBe(productRoot);
  expect(output.exitCode).toBe(0);
  expect(existsSync(path.join(productRoot, "context-load-marker"))).toBe(true);
  expect(existsSync(path.join(tempDir, "context-load-marker"))).toBe(false);
}, 30000);



test("CLI re-enters a product-local plugin command that declares optional-context targeting (RFC-0045 probe regression)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  await addPlugins(productRoot, ["packages/local-plugin"]);
  const pluginDir = path.join(productRoot, "packages", "local-plugin");
  await mkdir(path.join(pluginDir, "dist"), { recursive: true });
  await writeFile(
    path.join(pluginDir, "forge.plugin.yaml"),
    stringifyYaml({
      schema: "forge:plugin-manifest/v1",
      id: "local-fixture",
      version: "0.1.0",
      forgeRange: ">=10.0.0",
      capabilities: { filesystem: "read" },
      registers: { commands: ["dist/local-doctor.js"] },
    }),
    "utf8",
  );
  await writeFile(
    path.join(pluginDir, "dist", "local-doctor.js"),
    `import { writeFileSync } from "node:fs";
    writeFileSync(process.cwd() + "/optional-context-marker", "loaded");
    export default {
      id: "local.doctor",
      scope: "workspace",
      description: "local fixture dual-scope doctor",
      topology: { controlPlane: "allow", productTargeting: "optional-context" },
      async run(ctx) {
        return { status: "pass", message: "local doctor", data: { root: ctx.paths.root() } };
      },
    };
`,
    "utf8",
  );

  const cli = path.join(forgePackageRoot(), "bin", "cli.js");
  const targeted = await execFileAsync(
    process.execPath,
    [cli, "local.doctor", "--product", "alpha", "--json"],
    { cwd: tempDir },
  );
  const output = JSON.parse(targeted.stdout) as { root?: string };
  // A present --product must never be accepted cosmetically: execution
  // re-enters the product checkout exactly like catalogued dual-scope
  // commands.
  expect(output.root).toBe(productRoot);
  expect(existsSync(path.join(productRoot, "optional-context-marker"))).toBe(true);
  expect(existsSync(path.join(tempDir, "optional-context-marker"))).toBe(false);
}, 30000);

test("friction.jot --product re-enters the product journal rather than writing at the authority root", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");

  const jot = await runCli(tempDir, [
    "friction.jot",
    "--product",
    "alpha",
    "--writer",
    "tester",
    "--pain",
    "topology probe pain",
    "--jot-id",
    "J-topology",
    "--at",
    "2026-12-23T00:00:00Z",
    "--json",
  ]);
  expect(jot.code, jot.stderr).toBe(0);
  expect(existsSync(path.join(productRoot, ".agents", "jots", "tester.ndjson"))).toBe(true);
  expect(existsSync(path.join(tempDir, ".agents", "jots", "tester.ndjson"))).toBe(false);

  const targetedStatus = await runCli(tempDir, ["friction.harvest.status", "--product", "alpha", "--json"]);
  expect(targetedStatus.code, targetedStatus.stderr).toBe(0);
  expect((JSON.parse(targetedStatus.stdout) as { openJots?: number }).openJots).toBe(1);
  const rootStatus = await runCli(tempDir, ["friction.harvest.status", "--json"]);
  expect(rootStatus.code, rootStatus.stderr).toBe(0);
  expect((JSON.parse(rootStatus.stdout) as { openJots?: number }).openJots).toBe(0);
}, 30000);

test("CLI refuses a context-targeted command without --product before execution", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const result = await runCli(tempDir, ["public-surface.validate", "--json"]);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("BIZ-DISPATCH-01");
  expect(result.stderr).toContain("requires --product");
}, 30000);

test("CLI context targeting refuses an unknown roster product before re-entry", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const result = await runCli(tempDir, ["public-surface.validate", "--product", "beta", "--json"]);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("BIZ-TARGET-02");
  expect(result.stderr).toContain("unknown or inactive product");
}, 30000);

test("CLI re-enters a catalogued core validator inside the product checkout and strips --product", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  await writePassingPublicSurface(productRoot);

  const result = await runCli(tempDir, ["public-surface.validate", "--product", "alpha", "--json"]);
  expect(result.stderr).toBe("");
  expect(result.code).toBe(0);
  const output = JSON.parse(result.stdout) as { status?: string; command?: string };
  expect(output.command).toBe("forge.public-surface.validate");
  expect(output.status).toBe("pass");
}, 30000);

test("CLI fails closed for a product plugin command without context topology", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  await addPlugins(productRoot, ["packages/local-plugin"]);
  const pluginDir = path.join(productRoot, "packages", "local-plugin");
  await mkdir(path.join(pluginDir, "dist"), { recursive: true });
  await writeFile(
    path.join(pluginDir, "forge.plugin.yaml"),
    stringifyYaml({
      schema: "forge:plugin-manifest/v1",
      id: "local-fixture",
      version: "0.1.0",
      forgeRange: ">=10.0.0",
      capabilities: { filesystem: "read" },
      registers: { commands: ["dist/local-check.js"] },
    }),
    "utf8",
  );
  await writeFile(
    path.join(pluginDir, "dist", "local-check.js"),
    `import { writeFileSync } from "node:fs";
    export default {
      id: "local.unchecked",
      scope: "workspace",
      description: "local fixture without topology",
      async run() {
        writeFileSync(process.cwd() + "/unchecked-executed", "yes");
        return { status: "pass" };
      },
    };
`,
    "utf8",
  );

  const result = await runCli(tempDir, ["local.unchecked", "--product", "alpha", "--json"]);
  expect(result.code).toBe(1);
  expect(result.stderr).toBe("");
  const output = JSON.parse(result.stdout) as { diagnostics?: Array<{ message?: string }> };
  expect(output.diagnostics?.[0]?.message).toContain("Unknown command: local.unchecked");
  expect(existsSync(path.join(productRoot, "unchecked-executed"))).toBe(false);
}, 30000);

test("shorthand and scoped spellings of one authority plugin load as a single instance", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  await addPlugins(tempDir, ["probe-plugin"]);
  await addPlugins(productRoot, ["@warpgogol/probe-plugin", "probe-plugin"]);
  const pluginDir = path.join(tempDir, "node_modules", "@warpgogol", "probe-plugin");
  await mkdir(path.join(pluginDir, "dist"), { recursive: true });
  await writeFile(
    path.join(pluginDir, "forge.plugin.yaml"),
    stringifyYaml({
      schema: "forge:plugin-manifest/v1",
      id: "probe-plugin",
      version: "0.1.0",
      forgeRange: ">=10.0.0",
      capabilities: { filesystem: "read" },
      registers: { commands: ["dist/probe.js"] },
    }),
    "utf8",
  );
  await writeFile(
    path.join(pluginDir, "dist", "probe.js"),
    `export default { id: "probe.check", scope: "workspace", description: "probe", async run() { return { status: "pass" }; } };`,
    "utf8",
  );

  const loaded = await loadConsumerPlugins(productRoot, {});
  expect(loaded.report.failed).toEqual([]);
  expect(loaded.plugins.map((plugin) => plugin.manifest.id)).toEqual(["probe-plugin"]);
});


test("business authority closure refuses product npm plugins it does not allow", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  await addPlugins(tempDir, ["probe-plugin"]);
  await addPlugins(productRoot, ["unlisted-plugin"]);

  const loaded = await loadConsumerPlugins(productRoot, {});
  expect(loaded.plugins).toEqual([]);
  expect(loaded.report.failed).toEqual([
    {
      entry: "unlisted-plugin",
      error: "plugin entry is not allowed by the business authority closure",
    },
  ]);
});
