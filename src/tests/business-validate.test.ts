/*
<MODULE_CONTRACT>
<purpose>AC-7 (RFC-0045 phase 3): business.validate executes the validation
surfaces declared in the business manifest and aggregates them into one
verdict; a declared surface that cannot execute fails closed — a declaration
that cannot execute is itself a violation.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { afterEach, describe, expect, test } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

import { runBusinessValidate } from "../business/validate.ts";
import type { ForgeRuntimeContext } from "../types.ts";

let root: string;

const context = (): ForgeRuntimeContext => ({
  workspaceRoot: root,
  dryRun: false,
  logger: {
    info: () => {},
    warn: () => {},
    error: () => {},
    success: () => {},
    section: () => {},
    getEvents: () => [],
  } as never,
  outputFormat: "json",
  io: undefined as never,
});

const MANIFEST_NO_VALIDATION = `schema: forge/config@1
business:
  schema: forge/business@1
  role: business-control-plane
  mode: direct
  forgeVersion: 11.0.0
  productsDir: products
  roster: system/business-products.yaml
`;

const MANIFEST_WITH_VALIDATION = `schema: forge/config@1
business:
  schema: forge/business@1
  role: business-control-plane
  mode: direct
  forgeVersion: 11.0.0
  productsDir: products
  roster: system/business-products.yaml
  validation:
    surfaces:
      - id: passing-surface
        run: node scripts/pass.js
      - id: failing-surface
        run: node scripts/fail.js
`;

async function seed(forgeYaml: string) {
  root = await mkdtemp(join(tmpdir(), "bizval-"));
  execFileSync("git", ["init", "-b", "develop"], { cwd: root, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: root });
  await mkdir(join(root, "system"), { recursive: true });
  await mkdir(join(root, "scripts"), { recursive: true });
  await writeFile(join(root, "forge.yaml"), forgeYaml, "utf8");
  await writeFile(
    join(root, "system", "business-products.yaml"),
    "schema: forge/business-roster@1\nproducts: []\n",
    "utf8",
  );
  await writeFile(join(root, "scripts", "pass.js"), "process.exit(0);\n", "utf8");
  await writeFile(join(root, "scripts", "fail.js"), "process.exit(1);\n", "utf8");
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["commit", "-qm", "seed"], { cwd: root, stdio: "ignore" });
  return root;
}

describe("AC-7: business.validate executes declared surfaces and fails closed", () => {
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("a manifest without declared validation surfaces refuses typed — the gate cannot prove a vacuum", async () => {
    await seed(MANIFEST_NO_VALIDATION);
    const result = await runBusinessValidate({ flags: {} } as never, context());
    expect(result.exitCode).toBe(1);
    const diagnostics = (result.data as { diagnostics?: Array<{ ruleId?: string }> })?.diagnostics ?? [];
    expect(diagnostics.some((d) => d.ruleId === "BIZ-VAL-01"), JSON.stringify(result.data)).toBe(true);
  });

  test("all surfaces passing aggregate into a pass verdict with per-surface evidence", async () => {
    await seed(MANIFEST_WITH_VALIDATION.replace("      - id: failing-surface\n        run: node scripts/fail.js\n", ""));
    const result = await runBusinessValidate({ flags: {} } as never, context());
    expect(result.exitCode, JSON.stringify(result.data)).toBe(0);
    const surfaces = (result.data as { surfaces?: Array<{ id?: string; exitCode?: number }> })?.surfaces ?? [];
    expect(surfaces).toHaveLength(1);
    expect(surfaces[0]).toMatchObject({ id: "passing-surface", exitCode: 0 });
  });

  test("a failing surface fails the aggregated verdict and names the failing surface", async () => {
    await seed(MANIFEST_WITH_VALIDATION);
    const result = await runBusinessValidate({ flags: {} } as never, context());
    expect(result.exitCode).toBe(1);
    const surfaces = (result.data as { surfaces?: Array<{ id?: string; exitCode?: number }> })?.surfaces ?? [];
    expect(surfaces.find((s) => s.id === "failing-surface")?.exitCode).toBe(1);
    expect(surfaces.find((s) => s.id === "passing-surface")?.exitCode).toBe(0);
  });

  test("a declared surface whose artifact is missing fails closed as a declaration violation", async () => {
    await seed(
      MANIFEST_WITH_VALIDATION.replace(
        "      - id: failing-surface\n        run: node scripts/fail.js\n",
        "      - id: missing-surface\n        run: node scripts/does-not-exist.js\n",
      ),
    );
    const result = await runBusinessValidate({ flags: {} } as never, context());
    expect(result.exitCode).toBe(1);
    const surfaces = (result.data as { surfaces?: Array<{ id?: string; error?: string }> })?.surfaces ?? [];
    const missing = surfaces.find((s) => s.id === "missing-surface");
    expect(missing, JSON.stringify(result.data)).toBeTruthy();
  });

  test("outside business enforcement topology the command refuses typed", async () => {
    root = await mkdtemp(join(tmpdir(), "bizval-plain-"));
    execFileSync("git", ["init", "-b", "develop"], { cwd: root, stdio: "ignore" });
    const result = await runBusinessValidate({ flags: {} } as never, context());
    expect(result.exitCode).toBe(1);
  });
});
