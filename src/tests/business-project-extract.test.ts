/*
<MODULE_CONTRACT>
<purpose>RFC-0043 extraction tests — physical inverse move, roster removal, standalone runtime restoration, provenance, and dry-run safety.</purpose>
<non-goals>
  <item>No adoption preflight coverage — adoption tests own that.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, readFile, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runBusinessProjectExtract } from "../business/lifecycle.ts";
import { loadBusinessRoster, loadStandaloneProjectManifest } from "../business/manifest.ts";
import { makeBusinessContext, writeMinimalBusiness } from "./helpers/business-test.ts";
import { advanceBusinessOperation, startBusinessOperation } from "../business/operation-journal.ts";

let tempDir: string;
let businessRoot: string;
let extractTarget: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "business-extract-test-"));
  businessRoot = path.join(tempDir, "business");
  extractTarget = path.join(tempDir, "extracted");
  await mkdir(businessRoot, { recursive: true });
  await writeMinimalBusiness(businessRoot, [{ id: "alpha" }]);
  await writeFile(
    path.join(businessRoot, "products", "alpha", "package.json"),
    JSON.stringify({ name: "alpha", devDependencies: {} }, null, 2),
    "utf8",
  );
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
}, 120_000);

test("extraction moves the product out, unregisters it, and restores standalone metadata/runtime dependency", async () => {
  const result = await runBusinessProjectExtract(
    { argv: [], flags: { id: "alpha", to: extractTarget } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode, JSON.stringify(result.data)).toBe(0);
  expect(existsSync(path.join(businessRoot, "products", "alpha"))).toBe(false);
  expect(existsSync(extractTarget)).toBe(true);
  const roster = await loadBusinessRoster(businessRoot);
  expect(roster.products).toEqual([]);
  const standalone = await loadStandaloneProjectManifest(extractTarget);
  expect(standalone?.role).toBe("standalone-project");
  expect(standalone?.provenance?.businessRoot).toBe(businessRoot);
  const pkg = JSON.parse(await readFile(path.join(extractTarget, "package.json"), "utf8")) as {
    devDependencies?: Record<string, string>;
  };
  expect(pkg.devDependencies?.["@warpgogol/forge"]).toMatch(/^\^?\d+\./);
  expect((await readFile(path.join(extractTarget, "AGENTS.md"), "utf8")).includes("standalone Forge project")).toBe(true);
});

test("extraction refuses an existing target before moving", async () => {
  await mkdir(extractTarget, { recursive: true });
  const result = await runBusinessProjectExtract(
    { argv: [], flags: { id: "alpha", to: extractTarget } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode).toBe(1);
  expect(result.data?.diagnostics[0]?.ruleId).toBe("BIZ-EXTRACT-01");
  expect(existsSync(path.join(businessRoot, "products", "alpha"))).toBe(true);
});

test("extraction refuses a target inside the business root", async () => {
  const result = await runBusinessProjectExtract(
    { argv: [], flags: { id: "alpha", to: path.join(businessRoot, "outside-products") } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode).toBe(1);
  expect(result.data?.diagnostics[0]?.message).toContain("outside the business root");
  expect(existsSync(path.join(businessRoot, "products", "alpha"))).toBe(true);
});


test("an interrupted post-move extraction resumes standalone restoration", async () => {
  const source = path.join(businessRoot, "products", "alpha");
  let operation = await startBusinessOperation({
    command: "business.project.extract",
    businessRoot,
    productId: "alpha",
    sourcePath: source,
    targetPath: extractTarget,
  });
  await rename(source, extractTarget);
  operation = await advanceBusinessOperation(operation, "source-moved", { movedPaths: [{ from: source, to: extractTarget }] });
  expect(operation.phase).toBe("source-moved");

  const result = await runBusinessProjectExtract(
    { argv: [], flags: { id: "alpha", to: extractTarget } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode, JSON.stringify(result.data)).toBe(0);
  expect(result.summary).toContain("resumed");
  expect((await loadBusinessRoster(businessRoot)).products).toEqual([]);
  expect((await loadStandaloneProjectManifest(extractTarget))?.role).toBe("standalone-project");
});

test("extraction dry-run does not move or unregister", async () => {
  const context = { ...makeBusinessContext(businessRoot), dryRun: true };
  const result = await runBusinessProjectExtract(
    { argv: [], flags: { id: "alpha", to: extractTarget, "dry-run": true } },
    context,
  );
  expect(result.exitCode).toBe(0);
  expect(existsSync(path.join(businessRoot, "products", "alpha"))).toBe(true);
  expect((await loadBusinessRoster(businessRoot)).products).toHaveLength(1);
});
