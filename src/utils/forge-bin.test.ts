import { describe, expect, test } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { forgePackageRoot, resolveForgeInvocation } from "./forge-bin.ts";

describe("resolveForgeInvocation (RFC-0077)", () => {
  const base = { workspaceRoot: "/biz/products/app", execPath: "/usr/bin/node" };

  test("FORGE_BIN wins", () => {
    const r = resolveForgeInvocation({ ...base, env: { FORGE_BIN: "/x/forge" }, argv: [], exists: () => true });
    expect(r).toEqual({ command: "/x/forge", prefixArgs: [], source: "env" });
  });

  test("the running forge cli.js is re-run through node", () => {
    const cli = "/biz/node_modules/@warpgogol/forge/dist/bin/cli.js";
    const r = resolveForgeInvocation({ ...base, env: {}, argv: ["/usr/bin/node", cli], exists: (p) => p === cli });
    expect(r).toEqual({ command: "/usr/bin/node", prefixArgs: [cli], source: "argv" });
  });

  test("this package's own launcher when argv is not forge", () => {
    const r = resolveForgeInvocation({
      ...base,
      env: {},
      argv: ["/usr/bin/node", "/somewhere/vitest.mjs"],
      moduleDir: "/pkg/dist/src/utils",
      packageRoot: () => "/pkg",
      exists: (p) => p === "/pkg/bin/cli.js",
    });
    expect(r).toEqual({ command: "/usr/bin/node", prefixArgs: ["/pkg/bin/cli.js"], source: "package" });
  });

  test("ancestor node_modules/.bin/forge — never a product-local path", () => {
    const r = resolveForgeInvocation({
      ...base,
      env: {},
      argv: [],
      moduleDir: null,
      exists: (p) => p === "/biz/node_modules/.bin/forge",
    });
    expect(r).toEqual({ command: "/biz/node_modules/.bin/forge", prefixArgs: [], source: "ancestor" });
  });

  test("falls back to the workspace path when nothing resolves", () => {
    const r = resolveForgeInvocation({ ...base, env: {}, argv: [], moduleDir: null, exists: () => false });
    expect(r.source).toBe("workspace");
    expect(r.command).toBe("/biz/products/app/node_modules/.bin/forge");
  });

  test("forgePackageRoot finds this package from a nested dir", () => {
    const root = mkdtempSync(join(tmpdir(), "forge-bin-"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@warpgogol/forge" }));
    const nested = join(root, "dist", "src", "utils");
    mkdirSync(nested, { recursive: true });
    expect(forgePackageRoot(nested)).toBe(root);
    expect(forgePackageRoot(tmpdir())).toBeNull();
  });
});
