/*
<MODULE_CONTRACT>
<purpose>RFC-0047 AC-6/AC-7/AC-8 — business.validate aggregates closed-world export diagnostics while still executing declared consumer surfaces.</purpose>
<non-goals><item>Test fixtures only; no production behavior.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0047: cover business.validate export integration</item><item>RFC-0047 review r1: cover export evidence on no-surfaces refusal</item><item>RFC-0047 review r2: cover WorkspaceIO mediation of export topology reads</item></CHANGE_SUMMARY>
*/

import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, test } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { runBusinessValidate } from "../business/validate.ts";
import type { ForgeRuntimeContext } from "../types.ts";
import { initGitRepo, writeMinimalBusiness } from "./helpers/business-test.ts";
import { ambientIo } from "../utils/io.ts";
import type { WorkspaceIO } from "../types.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function context(root: string): ForgeRuntimeContext {
  return { workspaceRoot: root, dryRun: false, logger: { info(){},warn(){},error(){},success(){},section(){},getEvents(){return []} } as never, outputFormat: "json", io: undefined as never };
}

async function fixture(mutate?: (root: string) => Promise<void>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "bizval-exp-"));
  dirs.push(root);
  execFileSync("git", ["init", "-b", "develop"], { cwd: root, stdio: "ignore" });
  await writeMinimalBusiness(root, [{ id: "forge" }]);
  const forgeYaml = path.join(root, "forge.yaml");
  const doc = parseYaml(await readFile(forgeYaml, "utf8")) as Record<string, unknown>;
  const business = doc["business"] as Record<string, unknown>;
  business["exportsDir"] = "exports";
  business["validation"] = { surfaces: [{ id: "passing", run: "node -e \"process.exit(0)\"" }] };
  await writeFile(forgeYaml, stringifyYaml(doc), "utf8");
  await writeFile(path.join(root, "system", "export-lines.yaml"), stringifyYaml({ schema: "forge/business-export-lines@1", lines: [{ id: "lib", packageName: "lib", remote: "git@example.test/lib.git" }] }), "utf8");
  const product = path.join(root, "products", "forge");
  await writeFile(path.join(product, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n", "utf8");
  await mkdir(path.join(product, "packages", "lib"), { recursive: true });
  await writeFile(path.join(product, "packages", "lib", "package.json"), JSON.stringify({ name: "lib", version: "1.0.0" }), "utf8");
  await writeFile(path.join(product, "packages", "lib", "extract.config.yaml"), "projectDir: packages/lib\ndestName: lib\ngit:\n  remote: git@example.test/lib.git\n", "utf8");
  if (mutate) await mutate(root);
  return root;
}

async function run(root: string) {
  return runBusinessValidate({ flags: {} } as never, context(root));
}

describe("RFC-0047 business.validate exports", () => {
  test("AC-6: undeclared physical entries and undeclared source claims fail the aggregate verdict", async () => {
    const root = await fixture(async (r) => {
      await mkdir(path.join(r, "exports", "stray"), { recursive: true });
      await writeFile(path.join(r, "products", "forge", "packages", "lib", "extract.config.yaml"), "projectDir: packages/lib\ndestName: stray-source\ngit:\n  remote: git@example.test/lib.git\n", "utf8");
    });
    const result = await run(root);
    expect(result.exitCode).toBe(1);
    const ids = result.data.diagnostics?.map((d) => d.ruleId) ?? [];
    expect(ids).toContain("BIZ-EXPORTS-04");
    expect(ids).toContain("BIZ-EXPORTS-09");
    expect(result.data.surfaces?.[0]?.exitCode).toBe(0);
  });

  test("AC-7: duplicate active claimants are an error", async () => {
    const root = await fixture(async (r) => {
      await mkdir(path.join(r, "products", "forge", "packages", "copy"), { recursive: true });
      await writeFile(path.join(r, "products", "forge", "packages", "copy", "package.json"), JSON.stringify({ name: "lib", version: "1.0.0" }), "utf8");
      await writeFile(path.join(r, "products", "forge", "packages", "copy", "extract.config.yaml"), "projectDir: packages/copy\ndestName: lib\ngit:\n  remote: git@example.test/lib.git\n", "utf8");
    });
    const result = await run(root);
    expect(result.exitCode).toBe(1);
    expect(result.data.diagnostics?.some((d) => d.ruleId === "BIZ-EXPORTS-03")).toBe(true);
  });

  test("AC-8: package or remote identity mismatch is BIZ-EXPORTS-08", async () => {
    const root = await fixture(async (r) => {
      await writeFile(path.join(r, "products", "forge", "packages", "lib", "extract.config.yaml"), "projectDir: packages/lib\ndestName: lib\ngit:\n  remote: git@example.test/other.git\n", "utf8");
    });
    const result = await run(root);
    expect(result.exitCode).toBe(1);
    expect(result.data.diagnostics?.some((d) => d.ruleId === "BIZ-EXPORTS-08")).toBe(true);
  });

  test("review r2: export topology reads and the git probe flow through context.io", async () => {
    const root = await fixture(async (r) => {
      await initGitRepo(path.join(r, "exports", "lib"));
    });
    const calls: string[] = [];
    const io: WorkspaceIO = {
      ...ambientIo,
      readFile: async (target) => {
        calls.push(`readFile:${target}`);
        return ambientIo.readFile(target);
      },
      readdir: async (target) => {
        calls.push(`readdir:${target}`);
        return ambientIo.readdir(target);
      },
      stat: async (target) => {
        calls.push(`stat:${target}`);
        return ambientIo.stat(target);
      },
      realpath: async (target) => {
        calls.push(`realpath:${target}`);
        return ambientIo.realpath(target);
      },
      exec: async (command, args, opts) => {
        calls.push(`exec:${command} ${args.join(" ")}`);
        return ambientIo.exec(command, args, opts);
      },
    };
    const ctx = context(root);
    ctx.io = io;
    const result = await runBusinessValidate({ flags: {} } as never, ctx);
    expect(result.exitCode, JSON.stringify(result.data.diagnostics)).toBe(0);
    const portableCalls = calls.map((c) => c.replaceAll("\\", "/"));
    expect(portableCalls.some((c) => c.startsWith("readFile:") && c.includes("system/export-lines.yaml"))).toBe(true);
    expect(portableCalls.some((c) => c.startsWith("readFile:") && c.includes("extract.config.yaml"))).toBe(true);
    expect(portableCalls.some((c) => c.startsWith("readdir:") && c.endsWith("/exports"))).toBe(true);
    expect(calls.some((c) => c.startsWith("exec:git") && c.includes("rev-parse"))).toBe(true);
  });

  test("review r1: the no-surfaces refusal still reports export topology and diagnostics", async () => {
    const root = await fixture(async (r) => {
      const forgeYaml = path.join(r, "forge.yaml");
      const doc = parseYaml(await readFile(forgeYaml, "utf8")) as Record<string, unknown>;
      delete (doc["business"] as Record<string, unknown>)["validation"];
      await writeFile(forgeYaml, stringifyYaml(doc), "utf8");
      await writeFile(path.join(r, "products", "forge", "packages", "lib", "extract.config.yaml"), "projectDir: packages/lib\ndestName: undeclared\ngit:\n  remote: git@example.test/lib.git\n", "utf8");
    });
    const result = await run(root);
    expect(result.exitCode).toBe(1);
    expect(result.data.status).toBe("blocked");
    expect(result.data.exports).toMatchObject({ status: "fail" });
    const ids = result.data.diagnostics?.map((d) => d.ruleId) ?? [];
    expect(ids).toContain("BIZ-VAL-01");
    expect(ids).toContain("BIZ-EXPORTS-09");
  });
});
