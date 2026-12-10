/*
<MODULE_CONTRACT>
<purpose>Shared RFC-0043 business fixture helpers — temporary roots, silent contexts, minimal manifest/roster writers, and git fixture initialization.</purpose>
<non-goals>
  <item>No production behavior — test fixtures only.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stringify as stringifyYaml } from "yaml";
import type { ForgeRuntimeContext } from "../../types.ts";

const execFileAsync = promisify(execFile);

export const silentLogger = {
  section: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  success: () => {},
};

export function forgePackageRoot(): string {
  return path.join(import.meta.dirname, "..", "..", "..");
}

export function makeBusinessContext(workspaceRoot: string): ForgeRuntimeContext {
  return {
    workspaceRoot,
    logger: silentLogger as never,
    dryRun: false,
    outputFormat: "json",
    forgeRoot: forgePackageRoot(),
  };
}

export async function writeMinimalBusiness(root: string, products: Array<{ id: string; profile?: string }> = []): Promise<void> {
  const runtimePackage = JSON.parse(await readFile(path.join(forgePackageRoot(), "package.json"), "utf8")) as { version?: string };
  const runtimeVersion = runtimePackage.version ?? "1.2.3";
  await mkdir(path.join(root, "system"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "business-fixture", version: "1.2.3" }, null, 2), "utf8");
  await writeFile(
    path.join(root, "forge.yaml"),
    stringifyYaml({
      schema: "forge/config@1",
      project: { name: "business-fixture", stack: [], packageManager: "pnpm" },
      paths: {
        rfcsDir: "docs/rfcs",
        adrsDir: "docs/adrs",
        plansDir: "docs/plans",
        auditsDir: "docs/audits",
        specsDir: "docs/specs",
        skillsDir: ".agents/skills",
        sessionsDir: "docs/sessions",
      },
      business: {
        schema: "forge/business@1",
        role: "business-control-plane",
        mode: "direct",
        forgeVersion: runtimeVersion,
        productsDir: "products",
        roster: "system/products.yaml",
      },
    }),
    "utf8",
  );
  await writeFile(
    path.join(root, "system", "products.yaml"),
    stringifyYaml({
      schema: "forge/business-roster@1",
      products: products.map((p) => ({
        id: p.id,
        path: `products/${p.id}`,
        remote: null,
        profile: p.profile ?? "forge-shell",
        status: "active",
      })),
    }),
    "utf8",
  );
  for (const product of products) {
    const rootForProduct = path.join(root, "products", product.id);
    await mkdir(rootForProduct, { recursive: true });
    await writeFile(
      path.join(rootForProduct, "forge.yaml"),
      stringifyYaml({
        schema: "forge/config@1",
        project: { name: product.id, stack: [], packageManager: "pnpm" },
        paths: {
          rfcsDir: "docs/rfcs",
          adrsDir: "docs/adrs",
          plansDir: "docs/plans",
          auditsDir: "docs/audits",
          specsDir: "docs/specs",
          skillsDir: ".agents/skills",
          sessionsDir: "docs/sessions",
        },
        profile: product.profile ?? "forge-shell",
        business: {
          schema: "forge/managed-product@1",
          role: "managed-product",
          mode: "session",
          id: product.id,
          profile: product.profile ?? "forge-shell",
          businessRoot: root,
          generatedAt: "2026-12-08T00:00:00.000Z",
        },
      }),
      "utf8",
    );
  }
}

export async function gitFixture(root: string, args: string[]): Promise<string> {
  const result = await execFileAsync("git", args, { cwd: root });
  return result.stdout;
}

export async function initGitRepo(root: string): Promise<void> {
  await mkdir(root, { recursive: true });
  await gitFixture(root, ["init", "--initial-branch=main"]);
  await gitFixture(root, ["config", "user.email", "fixture@example.test"]);
  await gitFixture(root, ["config", "user.name", "Fixture"]);
  await writeFile(path.join(root, "README.md"), "fixture\n", "utf8");
  await gitFixture(root, ["add", "README.md"]);
  await gitFixture(root, ["commit", "-m", "chore: fixture"]);
}

/** Write a file-form proof profile whose validation command records the subprocess cwd. */
export async function writeProofProfile(productRoot: string): Promise<string> {
  const profilePath = path.join(productRoot, "proof-profile.yaml");
  await writeFile(
    profilePath,
    stringifyYaml({
      schema: "forge/stack-profile@1",
      id: "business-proof",
      displayName: "Business Proof",
      detect: { anyOf: ["forge.yaml"] },
      workspace: { dirs: ["docs"], files: [] },
      install: [],
      artifacts: [
        {
          id: "proof",
          extensions: [".proof"],
          validate: { command: "node -e \"console.log(process.cwd())\"" },
        },
      ],
    }),
    "utf8",
  );
  const forgeYamlPath = path.join(productRoot, "forge.yaml");
  const { parse: parseYaml } = await import("yaml");
  const config = parseYaml(await readFile(forgeYamlPath, "utf8")) as Record<string, unknown>;
  config["profile"] = profilePath;
  await writeFile(forgeYamlPath, stringifyYaml(config), "utf8");
  return profilePath;
}
