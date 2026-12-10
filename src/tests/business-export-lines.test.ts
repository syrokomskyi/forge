/*
<MODULE_CONTRACT>
<purpose>RFC-0047 AC-3/AC-4/AC-5 — strict export-zone manifest/registry contracts and live/frozen derivation from active primary source claimants.</purpose>
<non-goals><item>Test fixtures only; no production behavior.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0047: cover export-line schema and derivation</item><item>RFC-0047 review r1: cover safe ids, zone containment, scan failure, discovery failure</item><item>RFC-0047 review r2: cover symlink containment, per-entry scan failure, and destBase presence</item><item>RFC-0047 review r3: cover malformed lockDestination evidence</item><item>RFC-0047 review hardening: cover unreadable extraction-config destination preflight</item></CHANGE_SUMMARY>
*/

import { mkdtemp, mkdir, rm, rename, symlink, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { ambientIo } from "../utils/io.ts";
import { evaluateExportLines, resolveExportDestination, EXPORT_LINES_REGISTRY } from "../business/export-lines.ts";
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

  test("review r1: registry ids are constrained to safe single path segments", () => {
    const base = { id: "lib", packageName: "lib", remote: "git@example.test/lib.git" };
    const registry = (id: string) => ({ schema: "forge/business-export-lines@1", lines: [{ ...base, id }] });
    for (const id of ["lib", "forge-typescript", "x.y_z", "A1"]) {
      expect(businessExportLinesSchema.safeParse(registry(id)).success, id).toBe(true);
    }
    for (const id of ["../escape", "nested/escape", "nested\\escape", ".hidden", ".", "..", "white space"]) {
      expect(businessExportLinesSchema.safeParse(registry(id)).success, id).toBe(false);
    }
  });

  test("review r1: unsafe claimant destName is a validation error, not a publication path", async () => {
    const root = await fixture();
    await writeFile(
      path.join(root, "products", "forge", "packages", "lib", "extract.config.yaml"),
      "projectDir: packages/lib\ndestName: ../escape\ngit:\n  remote: git@example.test/lib.git\n",
      "utf8",
    );
    const evaluated = await evaluateExportLines(root, ambientIo);
    expect(evaluated.status).toBe("fail");
    expect(evaluated.diagnostics.some((d) => d.ruleId === "BIZ-EXPORTS-06" && d.message.includes("safe-segment"))).toBe(true);
    const resolved = await resolveExportDestination(path.join(root, "products", "forge"), ambientIo, {
      id: "lib",
      tagPrefix: "lib@",
      versionFile: null,
      paths: ["packages/lib"],
    });
    expect(resolved.mode).toBe("business");
    expect(resolved.dest).toBeNull();
    expect(resolved.error).toContain("safe single path segment");
  });

  test("review r1: a present but unreadable/non-directory zone fails closed instead of reading as absent", async () => {
    const root = await fixture();
    await writeFile(path.join(root, "exports"), "not a directory", "utf8");
    const evaluated = await evaluateExportLines(root, ambientIo);
    expect(evaluated.status).toBe("fail");
    expect(evaluated.diagnostics.some((d) => d.ruleId === "BIZ-EXPORTS-10")).toBe(true);
  });

  test("review r1: malformed active-product workspace discovery evidence is fail-closed", async () => {
    const root = await fixture();
    await writeFile(path.join(root, "products", "forge", "pnpm-workspace.yaml"), "packages: [not: valid", "utf8");
    const evaluated = await evaluateExportLines(root, ambientIo);
    expect(evaluated.status).toBe("fail");
    expect(evaluated.diagnostics.some((d) => d.ruleId === "FLOW-VER-02")).toBe(true);
  });


  test("review r1: a missing active product primary fails closed instead of deriving frozen lines", async () => {
    const root = await fixture();
    await rm(path.join(root, "products", "forge"), { recursive: true, force: true });
    const evaluated = await evaluateExportLines(root, ambientIo);
    expect(evaluated.status).toBe("fail");
    expect(evaluated.diagnostics.some((d) => d.ruleId === "BIZ-EXPORTS-11")).toBe(true);
    expect(evaluated.lines.find((l) => l.id === "lib")?.state).toBe("frozen");
  });


  test("review r2: malformed roster evidence fails closed instead of crashing derivation", async () => {
    const root = await fixture();
    await writeFile(path.join(root, "system", "products.yaml"), "schema: forge/business-roster@1\nproducts: [not: valid", "utf8");
    const evaluated = await evaluateExportLines(root, ambientIo);
    expect(evaluated.status).toBe("fail");
    expect(evaluated.diagnostics.some((d) => d.ruleId === "BIZ-EXPORTS-12")).toBe(true);
  });

  test("review r2: symlinked active-primary ancestors fail closed", async () => {
    const root = await fixture();
    await rename(path.join(root, "products"), path.join(root, "real-products"));
    await symlink(path.join(root, "real-products"), path.join(root, "products"), process.platform === "win32" ? "junction" : "dir");
    const evaluated = await evaluateExportLines(root, ambientIo);
    expect(evaluated.status).toBe("fail");
    expect(evaluated.diagnostics.some((d) => d.ruleId === "BIZ-EXPORTS-11" && d.message.includes("canonical root-contained path"))).toBe(true);
  });

  test("review r2: per-entry physical scan failures return structured diagnostics instead of throwing", async () => {
    const root = await fixture();
    await mkdir(path.join(root, "exports", "lib"), { recursive: true });
    const denied = Object.assign(new Error("denied"), { code: "EACCES" });
    const io = {
      ...ambientIo,
      stat: async (target: string) => {
        if (target === path.join(root, "exports", "lib")) throw denied;
        return ambientIo.stat(target);
      },
    };
    const evaluated = await evaluateExportLines(root, io);
    expect(evaluated.status).toBe("fail");
    expect(evaluated.diagnostics.some((d) => d.ruleId === "BIZ-EXPORTS-05" && d.lineId === "lib")).toBe(true);
    expect(evaluated.lines.find((l) => l.id === "lib")?.physical).toBe("present-invalid");
  });

  test("unreadable extraction config cannot fall back to legacy publication in business territory", async () => {
    const root = await fixture();
    const product = path.join(root, "products", "forge");
    const configPath = path.join(product, "packages", "lib", "extract.config.yaml");
    const denyingIo = {
      ...ambientIo,
      stat: async (target: string) => {
        if (path.resolve(target) === configPath) {
          const error = new Error("denied") as NodeJS.ErrnoException;
          error.code = "EACCES";
          throw error;
        }
        return ambientIo.stat(target);
      },
    };
    const resolved = await resolveExportDestination(product, denyingIo, {
      id: "lib",
      tagPrefix: "lib@",
      versionFile: null,
      paths: ["packages/lib"],
    });
    expect(resolved.mode).toBe("business");
    expect(resolved.dest).toBeNull();
    expect(resolved.error).toContain("cannot be proven readable");
  });

  test("review r3: non-boolean lockDestination is malformed legacy pinning evidence", async () => {
    const root = await fixture();
    await writeFile(
      path.join(root, "products", "forge", "packages", "lib", "extract.config.yaml"),
      "projectDir: packages/lib\ndestName: lib\nlockDestination: 1\ngit:\n  remote: git@example.test/lib.git\n",
      "utf8",
    );
    const evaluated = await evaluateExportLines(root, ambientIo);
    expect(evaluated.status).toBe("fail");
    expect(evaluated.diagnostics.some((d) => d.ruleId === "BIZ-EXPORTS-07" && d.message.includes("non-boolean lockDestination"))).toBe(true);
    const resolved = await resolveExportDestination(path.join(root, "products", "forge"), ambientIo, {
      id: "lib",
      tagPrefix: "lib@",
      versionFile: null,
      paths: ["packages/lib"],
    });
    expect(resolved.dest).toBeNull();
    expect(resolved.error).toContain("non-boolean lockDestination");
  });

  test("review r2: any declared destBase value is legacy pinning, even when non-string", async () => {
    const root = await fixture();
    await writeFile(
      path.join(root, "products", "forge", "packages", "lib", "extract.config.yaml"),
      "projectDir: packages/lib\ndestName: lib\ndestBase: 42\ngit:\n  remote: git@example.test/lib.git\n",
      "utf8",
    );
    const evaluated = await evaluateExportLines(root, ambientIo);
    expect(evaluated.status).toBe("fail");
    expect(evaluated.diagnostics.some((d) => d.ruleId === "BIZ-EXPORTS-07")).toBe(true);
    const resolved = await resolveExportDestination(path.join(root, "products", "forge"), ambientIo, {
      id: "lib",
      tagPrefix: "lib@",
      versionFile: null,
      paths: ["packages/lib"],
    });
    expect(resolved.dest).toBeNull();
    expect(resolved.error).toContain("legacy destination pinning");
  });
});
