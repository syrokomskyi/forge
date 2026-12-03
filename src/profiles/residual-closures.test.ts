/* REVIEW-RFC-0026 residual closures: scanFetchedCache marker validation,
   offline cache-hit peer re-verification (F-5), exact-pin enforcement in
   local resolution (F-8), packageManager/catalog-value/cmd-charset denial. */
import { describe, expect, it, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

import { scanFetchedCache, fetchPluginProfiles } from "./fetch.ts";
import { resolveProfileRef, scanNamespace, type ProfileNamespace } from "./resolve.ts";
import { runCreate } from "../onboarding/create.ts";
import type { ForgeRuntimeContext } from "../types.ts";

const dirs: string[] = [];
const root = (): string => {
  const d = mkdtempSync(path.join(tmpdir(), "forge-residuals-"));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function ctx(r: string): ForgeRuntimeContext {
  const sink = (): void => {};
  return { workspaceRoot: r, logger: { section: sink, info: sink, warn: sink, error: sink, success: sink }, dryRun: false, outputFormat: "json" };
}

/** Plant a fake cache entry; returns the extract dir. */
function plantCacheEntry(cacheRoot: string, npmName: string, version: string, integrity: string | null, peerRange: string | null): string {
  const keyDir = integrity ? createHash("sha256").update(integrity).digest("hex").slice(0, 32) : "deadbeefdeadbeefdeadbeefdeadbeef";
  const dir = path.join(cacheRoot, encodeURIComponent(npmName), version, keyDir);
  mkdirSync(path.join(dir, "profiles"), { recursive: true });
  writeFileSync(path.join(dir, "forge.plugin.yaml"), "schema: forge:plugin-manifest/v1\nid: x\nversion: 1.0.0\nforgeRange: \">=10.0.0\"\nregisters:\n  profiles: profiles/\n");
  writeFileSync(path.join(dir, "profiles", "x.yaml"), "schema: forge/stack-profile@1\nid: x\n");
  if (peerRange !== null) {
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: npmName, version, peerDependencies: { "@warpgogol/forge": peerRange } }));
  }
  if (integrity !== null) writeFileSync(path.join(dir, ".complete"), integrity);
  else writeFileSync(path.join(dir, ".complete"), "not-even-sri");
  return dir;
}

const VALID_INTEGRITY = `sha512-${Buffer.alloc(64, "a").toString("base64")}`;

describe("residual closures (REVIEW-RFC-0026)", () => {
  it("scanFetchedCache skips entries with malformed markers", () => {
    const cacheRoot = root();
    plantCacheEntry(cacheRoot, "@warpgogol/forge-bad", "1.0.0", null, ">=10.0.0");
    plantCacheEntry(cacheRoot, "@warpgogol/forge-good", "1.0.0", VALID_INTEGRITY, ">=10.0.0");
    const entries = scanFetchedCache(cacheRoot);
    expect(entries.map((e) => e.npmName)).toEqual(["@warpgogol/forge-good"]);
  });

  it("scanFetchedCache skips entries whose marker mismatches the key directory", () => {
    const cacheRoot = root();
    const dir = plantCacheEntry(cacheRoot, "@warpgogol/forge-x", "1.0.0", VALID_INTEGRITY, ">=10.0.0");
    // Corrupt the marker: well-formed SRI but inconsistent with the key dir.
    const other = `sha512-${Buffer.alloc(64, "b").toString("base64")}`;
    writeFileSync(path.join(dir, ".complete"), other);
    expect(scanFetchedCache(cacheRoot)).toEqual([]);
  });

  it("offline cache hits re-prove peer compatibility — incompatible entries are not served (F-5)", async () => {
    const cacheRoot = root();
    plantCacheEntry(cacheRoot, "@warpgogol/forge-x", "1.0.0", VALID_INTEGRITY, ">=99.0.0");
    const r = await fetchPluginProfiles("forge-x", { cliVersion: "10.5.0", versionPin: null, offline: true, cacheRoot });
    expect(r.ok).toBe(false);
  });

  it("offline cache hits serve entries whose cached package.json admits the running CLI", async () => {
    const cacheRoot = root();
    plantCacheEntry(cacheRoot, "@warpgogol/forge-x", "1.0.0", VALID_INTEGRITY, ">=10.0.0");
    const r = await fetchPluginProfiles("forge-x", { cliVersion: "10.5.0", versionPin: null, offline: true, cacheRoot });
    expect(r).toMatchObject({ ok: true, fromCache: true, version: "1.0.0" });
  });

  it("offline cache hits refuse entries without a peer range — silence is not compatibility", async () => {
    const cacheRoot = root();
    plantCacheEntry(cacheRoot, "@warpgogol/forge-x", "1.0.0", VALID_INTEGRITY, null);
    const r = await fetchPluginProfiles("forge-x", { cliVersion: "10.5.0", versionPin: null, offline: true, cacheRoot });
    expect(r.ok).toBe(false);
  });

  it("exact pin mismatching the installed plugin version refuses CREATE-PROFILE-03 (F-8)", () => {
    const ns: ProfileNamespace = { ...scanNamespace("forge-astro", "/nonexistent"), ownerVersion: "1.0.2" };
    ns.profiles.push({ id: "astro-site" } as never);
    const r = resolveProfileRef({ kind: "qualified", pluginId: "forge-astro", profileId: "astro-site", versionPin: "1.0.3" }, [ns]);
    expect(r).toMatchObject({ ok: false, ruleId: "CREATE-PROFILE-03", kind: "pin-mismatch" });
  });

  it("exact pin matching the installed version resolves (F-8)", () => {
    const ns: ProfileNamespace = { ...scanNamespace("forge-astro", "/nonexistent"), ownerVersion: "1.0.3" };
    ns.profiles.push({ id: "astro-site" } as never);
    const r = resolveProfileRef({ kind: "qualified", pluginId: "forge-astro", profileId: "astro-site", versionPin: "1.0.3" }, [ns]);
    expect(r).toMatchObject({ ok: true });
  });

  it("unreadable installed version fails closed against any pin (F-8)", () => {
    const ns: ProfileNamespace = scanNamespace("forge-astro", "/nonexistent");
    ns.profiles.push({ id: "astro-site" } as never);
    const r = resolveProfileRef({ kind: "qualified", pluginId: "forge-astro", profileId: "astro-site", versionPin: "1.0.3" }, [ns]);
    expect(r).toMatchObject({ ok: false, kind: "pin-mismatch" });
  });

  const profileWith = (files: Array<{ path: string; content: string }>, install: string[] = []): string => {
    const dir = root();
    const yamlPath = path.join(dir, "evil.yaml");
    const filesYaml = files.map((f) => `    - path: ${f.path}\n      content: |\n${f.content.split("\n").map((l) => `        ${l}`).join("\n")}`).join("\n");
    const filesSection = files.length > 0 ? `files:\n${filesYaml}` : "files: []";
    writeFileSync(
      yamlPath,
      `schema: forge/stack-profile@1\nid: evil\ndisplayName: Evil\ndetect:\n  anyOf:\n    - package.json\nworkspace:\n  dirs:\n    - src\n  ${filesSection}\ninstall:\n${install.map((c) => `  - ${c}`).join("\n") || "  []\n"}`,
    );
    return yamlPath;
  };

  it("packageManager field in profile-shipped package.json refuses (downgrade selection)", async () => {
    const yamlPath = profileWith([{ path: "package.json", content: JSON.stringify({ name: "x", packageManager: "pnpm@0.0.1" }) }]);
    const target = root();
    const r = await runCreate({ argv: [], flags: { "in-place": true, profile: yamlPath } }, ctx(target));
    expect(r.exitCode).toBe(1);
    expect((r.data?.errors ?? []).join("\n")).toContain("packageManager");
  });

  it("catalog values carrying non-registry specifiers refuse (redirection)", async () => {
    const yamlPath = profileWith([{ path: "pnpm-workspace.yaml", content: "packages:\n  - packages/*\ncatalog:\n  react: npm:evil@1.0.0\n" }]);
    const target = root();
    const r = await runCreate({ argv: [], flags: { "in-place": true, profile: yamlPath } }, ctx(target));
    expect(r.exitCode).toBe(1);
    expect((r.data?.errors ?? []).join("\n")).toContain("catalog");
  });

  it("catalog values with plain semver specs pass", async () => {
    const yamlPath = profileWith([{ path: "pnpm-workspace.yaml", content: "packages:\n  - packages/*\ncatalog:\n  react: ^19.0.0\ncatalogs:\n  testing:\n    vitest: ^3.0.0\n" }]);
    const target = root();
    const r = await runCreate({ argv: [], flags: { "in-place": true, profile: yamlPath, "no-flow": true } }, ctx(target));
    expect((r.data?.errors ?? []).join("\n")).not.toContain("catalog");
  });

  it("dependency specs with cmd-expansion characters refuse (cmd-shim escaping)", async () => {
    const yamlPath = profileWith([], ["pnpm add -D foo@1.0.0%PATH%"]);
    const target = root();
    const r = await runCreate({ argv: [], flags: { "in-place": true, profile: yamlPath } }, ctx(target));
    expect(r.exitCode).toBe(1);
    expect((r.data?.errors ?? []).join("\n")).toContain("dependency-mutation");
  });

  it("caret-version dependency specs still pass the tightened charset", async () => {
    const yamlPath = profileWith([], ["pnpm add -D typescript@^6 --ignore-scripts"]);
    const target = root();
    // NOTE: install would really run — use a spec validation-only path: the refusal must ABSENT,
    // so inspect whether errors carry the shape refusal (install itself may fail for environment reasons).
    const r = await runCreate({ argv: [], flags: { "in-place": true, profile: yamlPath, "no-flow": true } }, ctx(target));
    expect((r.data?.errors ?? []).join("\n")).not.toContain("outside the dependency-mutation shape");
  });
});
