/*
<MODULE_CONTRACT>
<purpose>RFC-0043 product targeting tests — BIZ-TARGET refusals, roster resolution, path containment, and validate --product routing.</purpose>
<non-goals>
  <item>No lifecycle mutation coverage.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveProductTarget } from "../business/targeting.ts";
import { runValidate } from "../../os/core/handlers/validate.ts";
import { makeBusinessContext, writeMinimalBusiness, writeProofProfile } from "./helpers/business-test.ts";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "business-target-test-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

test("product-scoped targeting refuses missing --product with BIZ-TARGET-01", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const resolved = await resolveProductTarget(tempDir, undefined);
  expect(resolved.diagnostics[0]?.ruleId).toBe("BIZ-TARGET-01");
  expect(resolved.productRoot).toBeNull();
});

test("product targeting resolves an active roster product inside products/", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const resolved = await resolveProductTarget(tempDir, "alpha");
  expect(resolved.diagnostics).toEqual([]);
  expect(resolved.productRoot).toBe(path.join(tempDir, "products", "alpha"));
});

test("unknown product refuses with BIZ-TARGET-02", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const resolved = await resolveProductTarget(tempDir, "missing");
  expect(resolved.diagnostics[0]?.ruleId).toBe("BIZ-TARGET-02");
});

test("validate --product resolves the product profile through the central invocation", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  await writeProofProfile(path.join(tempDir, "products", "alpha"));
  const result = await runValidate(
    { argv: [], flags: { product: "alpha" } },
    makeBusinessContext(tempDir),
  );
  expect(result.exitCode, JSON.stringify(result.data)).toBe(0);
  expect(result.data?.product).toBe("alpha");
  expect(result.data?.profileId).toBe("business-proof");
  expect(result.data?.artifacts[0]?.passed).toBe(true);
  expect(result.data?.artifacts[0]?.stdout).toContain(path.join(tempDir, "products", "alpha"));
});

test("validate without --product at a business root refuses before validation", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const result = await runValidate({ argv: [], flags: {} }, makeBusinessContext(tempDir));
  expect(result.exitCode).toBe(1);
  expect(result.data?.diagnostics?.[0]?.ruleId).toBe("BIZ-TARGET-01");
  expect(result.data?.artifacts).toEqual([]);
});
