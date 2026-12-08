/*
<MODULE_CONTRACT>
<purpose>RFC-0043 centralized runtime tests — managed products carry no npm Forge runtime while central validation/session targeting executes from the business root.</purpose>
<non-goals>
  <item>No adoption/extraction coverage.</item>
</non-goals>
</MODULE_CONTRACT>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runValidate } from "../../os/core/handlers/validate.ts";
import { runDoctor } from "../onboarding/doctor.ts";
import { resolveProductTarget } from "../business/targeting.ts";
import { productLocalForgeBinary } from "../business/trust-boundary.ts";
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
