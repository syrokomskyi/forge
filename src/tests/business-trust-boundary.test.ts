/*
<MODULE_CONTRACT>
<purpose>RFC-0043 trust-boundary tests — product-controlled input classification and product-local Forge override detection.</purpose>
<non-goals>
  <item>No subprocess sandbox implementation coverage.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  assertNoProductAuthorityOverride,
  classifyProductControlledInput,
  isPathInside,
  productLocalForgeBinary,
} from "../business/trust-boundary.ts";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "business-trust-test-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

test("product manifests are data-only and validation is evidence-only", () => {
  expect(classifyProductControlledInput("manifest-data")).toMatchObject({ authorityBearing: false, executable: false });
  expect(classifyProductControlledInput("validation-evidence")).toMatchObject({ authorityBearing: false, executable: true });
});

test("product hooks, shell strings, plugin overrides, and local Forge binaries are never authority-bearing", () => {
  for (const kind of ["hook", "shell-string", "plugin-override", "local-forge-binary"] as const) {
    expect(classifyProductControlledInput(kind)).toMatchObject({ authorityBearing: false, executable: false });
  }
});

test("product-local Forge binary detection fails closed as an authority override", async () => {
  const bin = path.join(tempDir, "node_modules", ".bin");
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, "forge"), "#!/bin/sh\n", "utf8");
  expect(productLocalForgeBinary(tempDir)).toBe(path.join(bin, "forge"));
  expect(() => assertNoProductAuthorityOverride(tempDir)).toThrow(/not authority-bearing/);
});

test("path containment rejects parent traversal", () => {
  expect(isPathInside(tempDir, path.join(tempDir, "products", "alpha"))).toBe(true);
  expect(isPathInside(tempDir, path.join(tempDir, "..", "outside"))).toBe(false);
});
