/* RFC-0026 AC-1: the plugin manifest schema accepts registers.profiles as a
   package-relative directory string and refuses malformed values fail-closed
   at load. */
import path from "node:path";

import { describe, expect, it } from "vitest";

import { loadPlugin } from "./loader.ts";
import { PluginLoadError } from "./types.ts";
import { scaffoldPlugin } from "../../test/helpers/plugin-fixture.ts";
import { mkTmp } from "../../test/helpers/queue-fixture.ts";

describe("plugin manifest registers.profiles (RFC-0026 AC-1)", () => {
  it("valid directory string is accepted and profilesDir is recorded", async () => {
    const root = mkTmp("forge-plug-profiles-ok-");
    scaffoldPlugin(root, {
      manifestExtra: "  profiles: profiles/\n",
      files: { "profiles/demo.yaml": "schema: forge/stack-profile@1\nid: demo\n" },
    });
    const loaded = await loadPlugin(root, root, { workspaceRoot: root });
    expect(loaded.profilesDir).toBe(path.join(root, "profiles"));
  });

  it("absent registers.profiles yields null profilesDir", async () => {
    const root = mkTmp("forge-plug-profiles-absent-");
    scaffoldPlugin(root);
    const loaded = await loadPlugin(root, root, { workspaceRoot: root });
    expect(loaded.profilesDir).toBeNull();
  });

  it("non-string registers.profiles refuses load fail-closed", async () => {
    const root = mkTmp("forge-plug-profiles-badtype-");
    scaffoldPlugin(root, { manifestExtra: "  profiles:\n    - profiles/\n" });
    await expect(loadPlugin(root, root, { workspaceRoot: root })).rejects.toSatisfy(
      (e) => e instanceof PluginLoadError && e.kind === "manifest-invalid",
    );
  });

  it("empty-string registers.profiles refuses load fail-closed", async () => {
    const root = mkTmp("forge-plug-profiles-empty-");
    scaffoldPlugin(root, { manifestExtra: '  profiles: ""\n' });
    await expect(loadPlugin(root, root, { workspaceRoot: root })).rejects.toSatisfy(
      (e) => e instanceof PluginLoadError && e.kind === "manifest-invalid",
    );
  });

  it("absolute-path registers.profiles refuses load fail-closed", async () => {
    const root = mkTmp("forge-plug-profiles-abs-");
    scaffoldPlugin(root, { manifestExtra: "  profiles: /etc/passwd\n" });
    await expect(loadPlugin(root, root, { workspaceRoot: root })).rejects.toSatisfy(
      (e) => e instanceof PluginLoadError && e.kind === "manifest-invalid",
    );
  });
});
