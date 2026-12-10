/*
<MODULE_CONTRACT>
<purpose>RFC-0043 upgrade-authority tests — managed products refuse local upgrade authority and business-root upgrades advance the control-plane runtime declaration.</purpose>
<non-goals>
  <item>No generic upgrade behavior coverage — upgrade.test.ts owns that.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { runUpgrade } from "../onboarding/upgrade.ts";
import { makeBusinessContext, writeMinimalBusiness } from "./helpers/business-test.ts";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "business-upgrade-test-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

async function setupFakeForgeSource(root: string, version: string): Promise<void> {
  await mkdir(path.join(root, "packages", "forge", "skills", "fo", "fo-idea"), { recursive: true });
  await writeFile(path.join(root, "packages", "forge", "skills", "fo", "fo-idea", "SKILL.md"), "---\nname: fo-idea\n---\n# fo-idea\n", "utf8");
  await mkdir(path.join(root, "packages", "forge", "skills", "_shared"), { recursive: true });
  await writeFile(path.join(root, "packages", "forge", "skills", "_shared", "fo-pipeline-conventions.md"), "# Shared\n", "utf8");
  await mkdir(path.join(root, "packages", "forge", "profiles"), { recursive: true });
  await writeFile(path.join(root, "packages", "forge", "package.json"), JSON.stringify({ name: "@warpgogol/forge", version }), "utf8");
}

test("forge.upgrade refuses inside a managed product and directs authority to the business root", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  const result = await runUpgrade({ argv: [], flags: {} }, makeBusinessContext(productRoot));
  expect(result.exitCode).toBe(1);
  expect(result.summary).toContain("BIZ-UPGRADE-01");
  expect(result.summary).toContain("centrally governed");
  expect(result.nextSteps?.[0]?.action).toContain(tempDir);
});

test("business-root forge.upgrade advances business.forgeVersion with the root runtime", async () => {
  await writeMinimalBusiness(tempDir, []);
  await setupFakeForgeSource(tempDir, "10.17.0");
  const result = await runUpgrade({ argv: [], flags: {} }, { ...makeBusinessContext(tempDir), forgeRoot: undefined });
  expect(result.exitCode, result.summary).toBe(0);
  const parsed = parseYaml(await readFile(path.join(tempDir, "forge.yaml"), "utf8")) as {
    forge?: { syncedVersion?: string };
    business?: { forgeVersion?: string };
    policy?: unknown;
  };
  expect(parsed.forge?.syncedVersion).toBe("10.17.0");
  expect(parsed.business?.forgeVersion).toBe("10.17.0");
  expect(parsed.policy).toBeUndefined();
  expect(existsSync(path.join(tempDir, ".github", "workflows", "forge-policy.yml"))).toBe(false);
  expect(existsSync(path.join(tempDir, ".github", "CODEOWNERS"))).toBe(false);
}, 180000);

test("AC-6 evidence reproduction: upgrade at a business root creates no hooks, CI, or forbidden runtime-twin surfaces (version-change path)", async () => {
  await writeMinimalBusiness(tempDir, []);
  await setupFakeForgeSource(tempDir, "10.17.0");
  const result = await runUpgrade({ argv: [], flags: {} }, { ...makeBusinessContext(tempDir), forgeRoot: undefined });
  expect(result.exitCode, result.summary).toBe(0);

  // Topology-forbidden surfaces — the 2026-12-09 evidence: hooks/integration-gate.sh,
  // hooks/worktree-setup.sh, and .github/workflows residue existed at the Warpgogol
  // control-plane root from pre-guard upgrade runs.
  expect(existsSync(path.join(tempDir, "hooks"))).toBe(false);
  expect(existsSync(path.join(tempDir, "hooks", "integration-gate.sh"))).toBe(false);
  expect(existsSync(path.join(tempDir, "hooks", "worktree-setup.sh"))).toBe(false);
  expect(existsSync(path.join(tempDir, ".github"))).toBe(false);
  expect(existsSync(path.join(tempDir, ".github", "workflows", "forge-policy.yml"))).toBe(false);
  expect(existsSync(path.join(tempDir, ".github", "CODEOWNERS"))).toBe(false);
}, 180000);

test("AC-6 evidence reproduction: a version-noop upgrade at a business root creates no forbidden surfaces either", async () => {
  await writeMinimalBusiness(tempDir, []);
  await setupFakeForgeSource(tempDir, "10.17.0");
  // Pin syncedVersion to the source version so the run is version-noop.
  const forgeYamlPath = path.join(tempDir, "forge.yaml");
  const raw = await readFile(forgeYamlPath, "utf8");
  await writeFile(forgeYamlPath, raw.replace("forgeVersion:", "x-noop-anchor:").replace("schema: forge/config@1", "schema: forge/config@1\nforge:\n  syncedVersion: \"10.17.0\"").replace("x-noop-anchor:", "forgeVersion:"), "utf8");
  const result = await runUpgrade({ argv: [], flags: {} }, { ...makeBusinessContext(tempDir), forgeRoot: undefined });
  expect(result.exitCode, result.summary).toBe(0);
  expect(result.data?.status).toBe("noop");
  expect(existsSync(path.join(tempDir, "hooks"))).toBe(false);
  expect(existsSync(path.join(tempDir, ".github"))).toBe(false);
  const parsed = parseYaml(await readFile(forgeYamlPath, "utf8")) as { policy?: unknown };
  expect(parsed.policy).toBeUndefined();
}, 180000);

test("BIZ-UPGRADE-03: upgrade refuses inside business territory when the workspace is not the control-plane root", async () => {
  await writeMinimalBusiness(tempDir, []);
  const nested = path.join(tempDir, "experiments", "plain-product");
  await mkdir(nested, { recursive: true });
  await writeFile(path.join(nested, "forge.yaml"), "schema: forge/config@1\nproject:\n  name: plain\n  stack: []\n  packageManager: pnpm\n", "utf8");
  await writeFile(path.join(nested, "package.json"), JSON.stringify({ name: "plain" }), "utf8");
  const result = await runUpgrade({ argv: [], flags: {} }, { ...makeBusinessContext(nested), forgeRoot: undefined });
  expect(result.exitCode).toBe(1);
  expect(result.summary).toContain("BIZ-UPGRADE-03");
  expect(result.summary).toContain("not the control-plane root");
  expect(result.nextSteps?.[0]?.action).toContain(tempDir);
  // No authority scaffolding anywhere in the nested workspace.
  expect(existsSync(path.join(nested, "hooks"))).toBe(false);
  expect(existsSync(path.join(nested, ".github"))).toBe(false);
  expect(existsSync(path.join(nested, ".agents"))).toBe(false);
});

test("BIZ-UPGRADE-02: upgrade refuses fail-closed when business discovery is uncertain", async () => {
  await writeMinimalBusiness(tempDir, []);
  // Corrupt the control-plane declaration: schema/role match but mode is invalid,
  // so strict validation cannot prove the topology — discovery is uncertain.
  const forgeYamlPath = path.join(tempDir, "forge.yaml");
  const raw = await readFile(forgeYamlPath, "utf8");
  await writeFile(forgeYamlPath, raw.replace("mode: direct", "mode: session"), "utf8");
  const nested = path.join(tempDir, "experiments", "plain-product");
  await mkdir(nested, { recursive: true });
  await writeFile(path.join(nested, "forge.yaml"), "schema: forge/config@1\nproject:\n  name: plain\n  stack: []\n  packageManager: pnpm\n", "utf8");
  await writeFile(path.join(nested, "package.json"), JSON.stringify({ name: "plain" }), "utf8");
  const result = await runUpgrade({ argv: [], flags: {} }, { ...makeBusinessContext(nested), forgeRoot: undefined });
  expect(result.exitCode).toBe(1);
  expect(result.summary).toContain("BIZ-UPGRADE-02");
  expect(result.summary).toContain("uncertain");
  expect(existsSync(path.join(nested, "hooks"))).toBe(false);
  expect(existsSync(path.join(nested, ".github"))).toBe(false);
  expect(existsSync(path.join(nested, ".agents"))).toBe(false);
});

test("AC-6 runtime-twin pinning: the authority-bearing root keeps its machine-local twin while forbidden surfaces stay absent", async () => {
  await writeMinimalBusiness(tempDir, []);
  await setupFakeForgeSource(tempDir, "10.17.0");
  const result = await runUpgrade({ argv: [], flags: {} }, { ...makeBusinessContext(tempDir), forgeRoot: undefined });
  expect(result.exitCode, result.summary).toBe(0);
  // The control-plane root is authority-bearing: its ignored machine-local
  // .agents/skills twin is legitimate infrastructure (root AGENTS.md), so AC-6
  // forbids hooks/CI but not the twin at the root. Pin both sides explicitly.
  expect(existsSync(path.join(tempDir, ".agents", "skills"))).toBe(true);
  expect(existsSync(path.join(tempDir, "hooks"))).toBe(false);
  expect(existsSync(path.join(tempDir, ".github"))).toBe(false);
}, 180000);

test("standalone extraction parity: upgrade proceeds in a valid standalone-project workspace (round-1 F2)", async () => {
  await mkdir(tempDir, { recursive: true });
  await writeFile(
    path.join(tempDir, "forge.yaml"),
    [
      "schema: forge/config@1",
      "project:",
      "  name: extracted",
      "  stack: []",
      "  packageManager: pnpm",
      "business:",
      "  schema: forge/standalone-project@1",
      "  role: standalone-project",
      "  mode: session",
      "  generatedAt: '2026-12-09T00:00:00Z'",
      "  provenance:",
      "    businessRoot: /nonexistent",
      "    extractedAt: '2026-12-09T00:00:00Z'",
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(path.join(tempDir, "package.json"), JSON.stringify({ name: "extracted" }), "utf8");
  const result = await runUpgrade({ argv: [], flags: {} }, { ...makeBusinessContext(tempDir), forgeRoot: undefined });
  expect(result.summary).not.toContain("BIZ-UPGRADE-02");
  expect(result.summary).not.toContain("BIZ-UPGRADE-03");
}, 180000);

test("BIZ-UPGRADE-02: a malformed local managed-product declaration becomes a typed refusal, not a throw", async () => {
  await writeMinimalBusiness(tempDir, []);
  const productRoot = path.join(tempDir, "products", "alpha");
  await mkdir(productRoot, { recursive: true });
  await writeFile(
    path.join(productRoot, "forge.yaml"),
    "schema: forge/config@1\nproject:\n  name: alpha\nbusiness:\n  schema: forge/managed-product@1\n  role: managed-product\n",
    "utf8",
  );
  const result = await runUpgrade({ argv: [], flags: {} }, { ...makeBusinessContext(productRoot), forgeRoot: undefined });
  expect(result.exitCode).toBe(1);
  expect(result.summary).toContain("BIZ-UPGRADE-02");
}, 180000);

test("BIZ-UPGRADE-02: syntactically invalid YAML in a local manifest becomes a typed refusal, not a raw parser exception (round-2 F4)", async () => {
  await mkdir(tempDir, { recursive: true });
  await writeFile(path.join(tempDir, "forge.yaml"), "schema: forge/config@1\nproject: [unclosed\n  broken yaml{{{\n", "utf8");
  await writeFile(path.join(tempDir, "package.json"), JSON.stringify({ name: "broken" }), "utf8");
  const result = await runUpgrade({ argv: [], flags: {} }, { ...makeBusinessContext(tempDir), forgeRoot: undefined });
  expect(result.exitCode).toBe(1);
  expect(result.summary).toContain("BIZ-UPGRADE-02");
}, 180000);
