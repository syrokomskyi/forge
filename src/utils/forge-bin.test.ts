import { describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

import { createForgeChildEnv, forgePackageRoot, resolveForgeInvocation } from "./forge-bin.ts";

describe("resolveForgeInvocation (RFC-0077)", () => {
  const rooted = (p: string) => resolve(p);
  const base = { workspaceRoot: rooted("/biz/products/app"), execPath: "/usr/bin/node" };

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
      moduleDir: rooted("/pkg/dist/src/utils"),
      packageRoot: () => rooted("/pkg"),
      exists: (p) => p === rooted("/pkg/bin/cli.js"),
    });
    expect(r).toEqual({ command: "/usr/bin/node", prefixArgs: [rooted("/pkg/bin/cli.js")], source: "package" });
  });

  test("ancestor node_modules/.bin/forge — never a product-local path", () => {
    const r = resolveForgeInvocation({
      ...base,
      env: {},
      argv: [],
      moduleDir: null,
      exists: (p) => p === rooted("/biz/node_modules/.bin/forge"),
    });
    expect(r).toEqual({ command: rooted("/biz/node_modules/.bin/forge"), prefixArgs: [], source: "ancestor" });
  });

  test("falls back to the workspace path when nothing resolves", () => {
    const r = resolveForgeInvocation({ ...base, env: {}, argv: [], moduleDir: null, exists: () => false });
    expect(r.source).toBe("workspace");
    expect(r.command).toBe(rooted("/biz/products/app/node_modules/.bin/forge"));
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

describe("createForgeChildEnv (RFC-0078)", () => {
  // A fake forge cli that records its argv and cwd — stands in for the governing runtime.
  function fakeCli(): string {
    const dir = mkdtempSync(join(tmpdir(), "forge-child-fake-"));
    const cli = join(dir, "cli it's.mjs");
    writeFileSync(
      cli,
      `import { writeFileSync } from "node:fs";\nwriteFileSync("argv.json", JSON.stringify(process.argv.slice(2)));\n`,
    );
    return cli;
  }

  test("a bare `forge` in a shell child runs the resolved invocation", () => {
    const cli = fakeCli();
    const cwd = mkdtempSync(join(tmpdir(), "forge-child-cwd-"));
    const child = createForgeChildEnv({
      workspaceRoot: cwd,
      baseEnv: { ...process.env, FORGE_BIN: undefined },
      invocation: { command: process.execPath, prefixArgs: [cli], source: "argv" },
    });
    try {
      const expectedShim = process.platform === "win32" ? "forge.cmd" : "forge";
      expect(child.env["FORGE_BIN"]).toBe(join(dirname(child.env["FORGE_BIN"]!), expectedShim));
      expect(child.env["PATH"]!.split(delimiter)[0]).toBe(dirname(child.env["FORGE_BIN"]!));
      const r = spawnSync("forge mission.validate --mission m-1", { cwd, env: child.env, shell: true });
      expect(r.status).toBe(0);
      expect(JSON.parse(readFileSync(join(cwd, "argv.json"), "utf8"))).toEqual(["mission.validate", "--mission", "m-1"]);
      // On POSIX FORGE_BIN is itself directly executable. Windows batch shims
      // require the platform shell; portable callers route through the spawn seam.
      if (process.platform === "win32") {
        expect(existsSync(join(dirname(child.env["FORGE_BIN"]!), "forge"))).toBe(true);
      }
      const direct = spawnSync(child.env["FORGE_BIN"]!, ["x.y"], { cwd, env: child.env, shell: process.platform === "win32" });
      expect(direct.status).toBe(0);
      expect(JSON.parse(readFileSync(join(cwd, "argv.json"), "utf8"))).toEqual(["x.y"]);
    } finally {
      child.dispose();
    }
    expect(existsSync(dirname(child.env["FORGE_BIN"]!))).toBe(false);
  });

  test("an unresolvable workspace guess is not shimmed", () => {
    const child = createForgeChildEnv({
      workspaceRoot: "/nonexistent/app",
      baseEnv: { PATH: "/usr/bin" },
      invocation: { command: "/nonexistent/app/node_modules/.bin/forge", prefixArgs: [], source: "workspace" },
    });
    expect(child.invocation).toBeNull();
    expect(child.env).toEqual({ PATH: "/usr/bin" });
    child.dispose();
  });
});
