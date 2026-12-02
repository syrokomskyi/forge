/* RFC-0026 AC-3/AC-5/AC-7: typed refusals — incompatible plugin, ambiguous
   bare id, removed profile ids. Fetch paths exercise the fixture registry. */
import { describe, expect, it, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import path from "node:path";

import { runCreate } from "./create.ts";
import { startFixtureRegistry, type FixtureRegistry } from "./fixture-registry.ts";
import { fetchPluginProfiles } from "../profiles/fetch.ts";
import type { ForgeRuntimeContext } from "../types.ts";

const PLUGIN_FILES = {
  "forge.plugin.yaml":
    "schema: forge:plugin-manifest/v1\nid: forge-broken\nversion: 1.0.0\nforgeRange: \">=10.0.0\"\nregisters:\n  profiles: profiles/\n",
  "profiles/x.yaml": "schema: forge/stack-profile@1\nid: x\ndisplayName: X\ndetect:\n  anyOf:\n    - package.json\nworkspace:\n  dirs:\n    - src\n  files: []\n",
};

let tmpDir: string;
let registry: FixtureRegistry;
let savedRegistryEnv: string | undefined;

function ctx(root: string): ForgeRuntimeContext {
  const sink = (_msg: string, _details?: unknown): void => {};
  return { workspaceRoot: root, logger: { section: sink, info: sink, warn: sink, error: sink, success: sink }, dryRun: false, outputFormat: "json" };
}

beforeAll(async () => {
  registry = await startFixtureRegistry([
    { npmName: "@warpgogol/forge-broken", versions: [{ version: "1.0.0", files: PLUGIN_FILES, forgePeerRange: ">=99.0.0" }] },
  ]);
  savedRegistryEnv = process.env.npm_config_registry;
  process.env.npm_config_registry = registry.baseUrl;
});

afterAll(async () => {
  if (savedRegistryEnv === undefined) delete process.env.npm_config_registry;
  else process.env.npm_config_registry = savedRegistryEnv;
  await registry.close();
});

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "create-refusals-"));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("forge.create plugin-profile refusals (RFC-0026)", () => {
  it("AC-3: no compatible published version refuses CREATE-PROFILE-03 before any project file is written", async () => {
    const result = await runCreate({ argv: [], flags: { "in-place": true, profile: "forge-broken/x" } }, ctx(tmpDir));
    expect(result.exitCode).toBe(1);
    const violations = result.data?.violations ?? [];
    expect(violations.some((v) => v.ruleId === "CREATE-PROFILE-03")).toBe(true);
    const msg = result.data?.errors.join("\n") ?? "";
    expect(msg).toContain("99");
    // Zero project files — the refusal precedes even git init.
    const entries = await fs.readdir(tmpDir);
    expect(entries).toEqual([]);
  });

  it("AC-7: removed ids refuse CREATE-PROFILE-01 carrying the removal reason", async () => {
    for (const id of ["knowledge", "godot-game", "phaser-game", "site-workshop"]) {
      const result = await runCreate({ argv: [], flags: { "in-place": true, profile: id } }, ctx(tmpDir));
      expect(result.exitCode).toBe(1);
      const violations = result.data?.violations ?? [];
      expect(violations.some((v) => v.ruleId === "CREATE-PROFILE-01"), `id: ${id}`).toBe(true);
      const msg = result.data?.errors.join("\n") ?? "";
      expect(msg).toContain("removed in the v10 triage");
    }
  });

  it("AC-5: a bare id colliding across two fetched plugin namespaces refuses CREATE-PROFILE-02 listing collisions", async () => {
    // Seed the shared cache: two fixture plugins both carrying profile "shared".
    const collisionFiles = (id: string) => ({
      "forge.plugin.yaml": `schema: forge:plugin-manifest/v1\nid: ${id}\nversion: 1.0.0\nforgeRange: ">=10.0.0"\nregisters:\n  profiles: profiles/\n`,
      "profiles/shared.yaml": "schema: forge/stack-profile@1\nid: shared\ndisplayName: Shared\ndetect:\n  anyOf:\n    - package.json\nworkspace:\n  dirs:\n    - src\n  files: []\n",
    });
    const collisionRegistry = await startFixtureRegistry([
      { npmName: "@warpgogol/plug-a", versions: [{ version: "1.0.0", files: collisionFiles("plug-a") }] },
      { npmName: "@warpgogol/plug-b", versions: [{ version: "1.0.0", files: collisionFiles("plug-b") }] },
    ]);
    const cacheHome = await fs.mkdtemp(path.join(os.tmpdir(), "ac5-cache-"));
    const savedXdg = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = cacheHome;
    try {
      const cacheRoot = path.join(cacheHome, "forge", "plugin-profiles");
      for (const id of ["plug-a", "plug-b"]) {
        const r = await fetchPluginProfiles(id, { registryBase: collisionRegistry.baseUrl, cliVersion: "10.13.3", versionPin: null, cacheRoot });
        expect(r.ok, `cache warm: ${id}`).toBe(true);
      }
      const result = await runCreate({ argv: [], flags: { "in-place": true, profile: "shared" } }, ctx(tmpDir));
      expect(result.exitCode).toBe(1);
      const violations = result.data?.violations ?? [];
      expect(violations.some((v) => v.ruleId === "CREATE-PROFILE-02")).toBe(true);
      const msg = result.data?.errors.join("\n") ?? "";
      expect(msg).toContain("plug-a/shared");
      expect(msg).toContain("plug-b/shared");
    } finally {
      if (savedXdg === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = savedXdg;
      await collisionRegistry.close();
      await fs.rm(cacheHome, { recursive: true, force: true });
    }
  });
});
