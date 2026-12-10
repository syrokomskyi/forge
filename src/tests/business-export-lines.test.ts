/*
<MODULE_CONTRACT>
<purpose>RFC-0047 AC-3/AC-4/AC-5 — strict export-zone manifest/registry contracts and live/frozen derivation from active primary source claimants.</purpose>
<non-goals><item>Test fixtures only; no production behavior.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0047: cover export-line schema and derivation</item></CHANGE_SUMMARY>
*/

import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { ambientIo } from "../utils/io.ts";
import { evaluateExportLines, EXPORT_LINES_REGISTRY } from "../business/export-lines.ts";
import { businessExportLinesSchema, businessManifestSchema } from "../business/types.ts";
import { initGitRepo, writeMinimalBusiness } from "./helpers/business-test.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function fixture(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "biz-lines-"));
  dirs.push(root);
  await writeMinimalBusiness(root, [{ id: "forge" }, { id: "frozen-product" }]);
  const forgeYaml = path.join(root, "forge.yaml");
  const doc = parseYaml(await readFile(forgeYaml, "utf8")) as Record<string, unknown>;
  (doc["business"] as Record<string, unknown>)["exportsDir"] = "exports";
  await writeFile(forgeYaml, stringifyYaml(doc), "utf8");
  await writeFile(
    path.join(root, EXPORT_LINES_REGISTRY),
    stringifyYaml({
      schema: "forge/business-export-lines@1",
      lines: [
        { id: "lib", packageName: "lib", remote: "git@example.test/lib.git" },
        { id: "frozen", packageName: "frozen", remote: "git@example.test/frozen.git" },
      ],
    }),
    "utf8",
  );
  const product = path.join(root, "products", "forge");
  await writeFile(path.join(product, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n", "utf8");
  await mkdir(path.join(product, "packages", "lib"), { recursive: true });
  await writeFile(path.join(product, "packages", "lib", "package.json"), JSON.stringify({ name: "lib", version: "1.0.0" }), "utf8");
  await writeFile(
    path.join(product, "packages", "lib", "extract.config.yaml"),
    "standalone: true\nprojectDir: packages/lib\ndestName: lib\ngit:\n  remote: git@example.test/lib.git\n",
    "utf8",
  );
  return root;
}

describe("RFC-0047 export-line contracts", () => {
  test("AC-3: exportsDir admits exactly the literal exports as the only non-absent value", () => {
    const base = {
      schema: "forge/business@1",
      role: "business-control-plane",
      mode: "direct",
      forgeVersion: "11.0.0",
      productsDir: "products",
      roster: "system/products.yaml",
    };
    expect(businessManifestSchema.safeParse(base).success).toBe(true);
    expect(businessManifestSchema.safeParse({ ...base, exportsDir: "exports" }).success).toBe(true);
    expect(businessManifestSchema.safeParse({ ...base, exportsDir: "other" }).success).toBe(false);
    expect(businessManifestSchema.safeParse({ ...base, exportsDir: "../exports" }).success).toBe(false);
  });

  test("AC-4: registry is strict and rejects duplicates or stored lifecycle state", () => {
    const line = { id: "lib", packageName: "lib", remote: "git@example.test/lib.git" };
    expect(businessExportLinesSchema.safeParse({ schema: "forge/business-export-lines@1", lines: [line] }).success).toBe(true);
    expect(businessExportLinesSchema.safeParse({ schema: "forge/business-export-lines@1", lines: [{ ...line, state: "live" }] }).success).toBe(false);
    expect(businessExportLinesSchema.safeParse({ schema: "forge/business-export-lines@1", lines: [line, line] }).success).toBe(false);
    expect(businessExportLinesSchema.safeParse({ schema: "forge/business-export-lines@1", lines: [line], extra: true }).success).toBe(false);
  });

  test("AC-5: exactly one eligible active claimant is live; no claimant is frozen; physical repos classify honestly", async () => {
    const root = await fixture();
    await initGitRepo(path.join(root, "exports", "lib"));
    const evaluated = await evaluateExportLines(root, ambientIo);
    expect(evaluated.status, JSON.stringify(evaluated.diagnostics)).toBe("pass");
    const live = evaluated.lines.find((l) => l.id === "lib");
    const frozen = evaluated.lines.find((l) => l.id === "frozen");
    expect(live).toMatchObject({ state: "live", physical: "present-git-repo" });
    expect(live?.claimedBy).toEqual([{ product: "forge", projectDir: "packages/lib" }]);
    expect(frozen).toMatchObject({ state: "frozen", physical: "absent" });
  });
});
