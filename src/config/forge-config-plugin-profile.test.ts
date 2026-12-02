/*
<MODULE_CONTRACT>
<purpose>RFC-0026 wave 6: runtime profile resolution in loadForgeConfig scans the
workspace's installed plugin namespaces — the post-create steady state where the
profile resolves from the project's own pinned dependencies, never a fetch.</purpose>
<non-goals>
  <item>Not create-time resolution — that path lives in create.ts with its own probes.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0026 wave 6: fixture-plugin runtime resolution tests — qualified, bare, uninstalled-plugin, ambiguity-free ordering.</item>
</CHANGE_SUMMARY>
*/

import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadForgeConfig } from "./forge-config.ts";

const FORGE_ROOT = join(import.meta.dirname, "..", "..");

function writeFakePlugin(workspaceRoot: string, npmName: string, pluginId: string, profileId: string): void {
  const dir = join(workspaceRoot, "node_modules", ...npmName.split("/"));
  mkdirSync(join(dir, "profiles"), { recursive: true });
  writeFileSync(
    join(dir, "forge.plugin.yaml"),
    ["schema: forge:plugin-manifest/v1", `id: ${pluginId}`, "version: 1.0.0", 'forgeRange: ">=10.0.0"', "registers:", "  profiles: profiles/", ""].join("\n"),
  );
  writeFileSync(
    join(dir, "profiles", `${profileId}.yaml`),
    [
      "schema: forge/stack-profile@1",
      `id: ${profileId}`,
      `displayName: ${profileId}`,
      "detect:",
      "  anyOf: [fixture.marker]",
      "workspace:",
      "  dirs: [src]",
      "  files: []",
      "install: []",
      "",
    ].join("\n"),
  );
}

function writeForgeYaml(workspaceRoot: string, profileLine: string, plugins?: string[]): void {
  const lines = [
    "schema: forge/config@1",
    profileLine,
    "project:",
    "  name: test-ws",
    "  stack: [typescript]",
    "  packageManager: pnpm",
    "paths:",
    "  rfcsDir: docs/rfcs",
    "  adrsDir: docs/adrs",
    "  plansDir: docs/plans",
    "  auditsDir: docs/audits",
    "  specsDir: docs/specs",
    "  skillsDir: .agents/skills",
  ];
  if (plugins) {
    lines.push("plugins:");
    for (const p of plugins) lines.push(`  - "${p}"`);
  }
  writeFileSync(join(workspaceRoot, "forge.yaml"), lines.join("\n") + "\n");
}

describe("loadForgeConfig plugin-namespace profile resolution (RFC-0026 wave 6)", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "forge-cfg-prof-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("qualified ref resolves from the workspace's installed plugin", () => {
    writeFakePlugin(root, "@warpgogol/forge-fake", "forge-fake", "fake-stack");
    writeForgeYaml(root, "profile: forge-fake/fake-stack", ["@warpgogol/forge-fake"]);
    const config = loadForgeConfig(root, FORGE_ROOT);
    expect(config.profileResolution).toBe("resolved");
    expect(config.profile?.id).toBe("fake-stack");
  });

  it("bare id resolves through the installed plugin namespace", () => {
    writeFakePlugin(root, "@warpgogol/forge-fake", "forge-fake", "fake-stack");
    writeForgeYaml(root, "profile: fake-stack", ["@warpgogol/forge-fake"]);
    const config = loadForgeConfig(root, FORGE_ROOT);
    expect(config.profileResolution).toBe("resolved");
    expect(config.profile?.id).toBe("fake-stack");
  });

  it("core-resident forge-shell still resolves with no plugins installed", () => {
    writeForgeYaml(root, "profile: forge-shell");
    const config = loadForgeConfig(root, FORGE_ROOT);
    expect(config.profileResolution).toBe("resolved");
    expect(config.profile?.id).toBe("forge-shell");
  });

  it("uninstalled plugin resolves as unknown — runtime never fetches", () => {
    writeForgeYaml(root, "profile: forge-absent/absent-stack", ["@warpgogol/forge-absent"]);
    const config = loadForgeConfig(root, FORGE_ROOT);
    expect(config.profileResolution).toBe("unknown");
    expect(config.profile).toBeUndefined();
    expect(config.profileDeclaredId).toBe("forge-absent/absent-stack");
  });

  it("plugin carrying no profiles contributes nothing", () => {
    const dir = join(root, "node_modules", "@warpgogol", "forge-empty");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "forge.plugin.yaml"),
      ["schema: forge:plugin-manifest/v1", "id: forge-empty", "version: 1.0.0", 'forgeRange: ">=10.0.0"', ""].join("\n"),
    );
    writeForgeYaml(root, "profile: forge-empty/nothing", ["@warpgogol/forge-empty"]);
    const config = loadForgeConfig(root, FORGE_ROOT);
    expect(config.profileResolution).toBe("unknown");
  });
});
