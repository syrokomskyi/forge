/*
<MODULE_CONTRACT>
<purpose>RFC-0043 upgrade-authority tests — managed products refuse local upgrade authority and business-root upgrades advance the control-plane runtime declaration.</purpose>
<non-goals>
  <item>No generic upgrade behavior coverage — upgrade.test.ts owns that.</item>
</non-goals>
</MODULE_CONTRACT>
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
