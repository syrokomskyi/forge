/*
<MODULE_CONTRACT>
<purpose>RFC-0043 AC-8 documentation tests — user-facing docs describe the business control-plane model and no longer teach the removed legacy creation path as normative.</purpose>
<non-goals>
  <item>No exhaustive historical-archive scan — active user-facing docs only.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { test, expect } from "vitest";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { forgePackageRoot } from "./helpers/business-test.ts";

async function doc(relative: string): Promise<string> {
  return readFile(path.join(forgePackageRoot(), "docs", relative), "utf8");
}

test("getting started teaches standalone and business creation without forge create", async () => {
  const text = await doc("getting-started.md");
  expect(text).toContain("project.create --profile");
  expect(text).toContain("business.create --first-product");
  expect(text).toContain("direct-mode only");
  expect(text).toContain("--product alpha");
  expect(text).not.toContain("forge@latest create --in-place");
});

test("CLI reference documents lifecycle commands, --product targeting, and removal of forge.create", async () => {
  const text = await doc("reference/cli.md");
  for (const command of [
    "project.create --profile",
    "business.create --first-product",
    "business.project.create --id",
    "business.project.adopt --id",
    "business.project.extract --id",
    "validate --product",
    "flow.open --kind session",
  ]) {
    expect(text).toContain(command);
  }
  expect(text).toContain("legacy undotted `forge create` command is removed");
  expect(text).not.toContain("forge create --in-place --profile <profile>");
});

test("system federation documentation marks system.* as optional plugin functionality", async () => {
  const text = await doc("reference/system-hub.md");
  expect(text).toContain("optional plugin functionality");
  expect(text).toContain("@warpgogol/forge-system");
  expect(text).toContain("not part of the default core command surface");
  expect(text).not.toContain("forge create --in-place --profile system");
});

test("trust-boundary documentation states the RFC-0043 root-owned authority rule", async () => {
  const text = await doc("reference/trust-boundary.md");
  expect(text).toContain("Business control-plane authority (RFC-0043)");
  expect(text).toContain("never authority-bearing");
  expect(text).toContain("cannot approve, integrate, sign, or push itself");
});
