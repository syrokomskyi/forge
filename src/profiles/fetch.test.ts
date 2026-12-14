/* RFC-0026 wave 2b: fetch-on-bootstrap against the fixture registry — never live npm. */
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { fetchPluginProfiles, semverSatisfies } from "./fetch.ts";
import { startFixtureRegistry, type FixtureRegistry } from "../onboarding/fixture-registry.ts";

const PLUGIN_FILES = {
  "forge.plugin.yaml":
    "schema: forge:plugin-manifest/v1\nid: forge-astro\nversion: 1.4.0\nforgeRange: \">=10.0.0\"\nregisters:\n  profiles: profiles/\n",
  "profiles/astro-site.yaml": "schema: forge/stack-profile@1\nid: astro-site\n",
};

describe("fetchPluginProfiles (RFC-0026)", () => {
  let registry: FixtureRegistry;
  let cacheRoot: string;

  beforeAll(async () => {
    registry = await startFixtureRegistry([
      {
        npmName: "@warpgogol/forge-astro",
        versions: [
          { version: "1.2.0", files: PLUGIN_FILES, forgePeerRange: ">=10.0.0" },
          { version: "1.4.0", files: PLUGIN_FILES, forgePeerRange: ">=10.3.0" },
          { version: "2.0.0", files: PLUGIN_FILES, forgePeerRange: ">=11.0.0" },
        ],
      },
      {
        npmName: "@warpgogol/forge-broken",
        versions: [{ version: "1.0.0", files: PLUGIN_FILES, forgePeerRange: ">=99.0.0" }],
      },
    ]);
    cacheRoot = mkdtempSync(path.join(tmpdir(), "forge-fetch-cache-"));
  });

  afterAll(async () => {
    await registry.close();
    rmSync(cacheRoot, { recursive: true, force: true });
  });

  it("semverSatisfies covers caret, >=, exact", () => {
    expect(semverSatisfies("10.5.0", "^10.1.0")).toBe(true);
    expect(semverSatisfies("11.0.0", "^10.1.0")).toBe(false);
    expect(semverSatisfies("10.3.0", ">=10.1.0")).toBe(true);
    expect(semverSatisfies("10.1.0", "10.1.0")).toBe(true);
    expect(semverSatisfies("10.1.1", "10.1.0")).toBe(false);
    expect(semverSatisfies("11.4.3", "^10.1.0 || ^11.0.0")).toBe(true);
    expect(semverSatisfies("10.5.0", "^10.1.0 || ^11.0.0")).toBe(true);
    expect(semverSatisfies("12.0.0", "^10.1.0 || ^11.0.0")).toBe(false);
    expect(semverSatisfies("11.4.3", "^10.1.0 || >=11.0.0 <12.0.0")).toBe(false);
  });

  it("selects the highest version whose peer range admits the running CLI", async () => {
    const r = await fetchPluginProfiles("forge-astro", { registryBase: registry.baseUrl, cliVersion: "10.5.0", versionPin: null, cacheRoot });
    expect(r).toMatchObject({ ok: true, version: "1.4.0", npmName: "@warpgogol/forge-astro" });
    if (r.ok) expect(r.profilesDir).toContain("profiles");
  });

  it("refuses a packument whose content-length exceeds the cap (size-cap residual)", async () => {
    const overSized = async () =>
      new Response('{"versions":{}}', {
        status: 200,
        headers: { "content-length": String(40 * 1024 * 1024), "content-type": "application/json" },
      });
    const r = await fetchPluginProfiles("forge-astro", { registryBase: registry.baseUrl, cliVersion: "10.5.0", versionPin: null, cacheRoot, fetchFn: overSized as typeof fetch });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.refusal.kind).toBe("fetch-failed");
    if (!r.ok && r.refusal.kind === "fetch-failed") expect(r.refusal.cause).toContain("exceeds the");
  });

  it("refuses a tarball whose content-length exceeds the cap (size-cap residual)", async () => {
    const realFetch = fetch;
    const hybrid = async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith(".tgz")) {
        return new Response("tiny", { status: 200, headers: { "content-length": String(80 * 1024 * 1024) } });
      }
      return realFetch(url as never, init);
    };
    const freshCache = mkdtempSync(path.join(tmpdir(), "forge-fetch-cap-"));
    const r = await fetchPluginProfiles("forge-astro", { registryBase: registry.baseUrl, cliVersion: "10.5.0", versionPin: null, cacheRoot: freshCache, fetchFn: hybrid as typeof fetch });
    rmSync(freshCache, { recursive: true, force: true });
    expect(r.ok).toBe(false);
    if (!r.ok && r.refusal.kind === "fetch-failed") expect(r.refusal.cause).toContain("exceeds the");
  });

  it("refuses CREATE-PROFILE-03 when no published version admits the CLI", async () => {
    const r = await fetchPluginProfiles("forge-broken", { registryBase: registry.baseUrl, cliVersion: "10.5.0", versionPin: null, cacheRoot });
    expect(r).toMatchObject({ ok: false });
    if (!r.ok && r.refusal.ruleId === "CREATE-PROFILE-03") expect(r.refusal.requiredCli).toContain("99");
    else expect.unreachable("expected CREATE-PROFILE-03");
  });

  it("pinned incompatible version refuses CREATE-PROFILE-03", async () => {
    const r = await fetchPluginProfiles("forge-astro", { registryBase: registry.baseUrl, cliVersion: "10.5.0", versionPin: "2.0.0", cacheRoot });
    if (!r.ok && r.refusal.ruleId === "CREATE-PROFILE-03") expect(r.refusal.requiredCli).toBe(">=11.0.0");
    else expect.unreachable("expected CREATE-PROFILE-03");
  });

  it("serves a second fetch from the integrity-keyed cache", async () => {
    const r = await fetchPluginProfiles("forge-astro", { registryBase: registry.baseUrl, cliVersion: "10.5.0", versionPin: null, cacheRoot });
    expect(r).toMatchObject({ ok: true, version: "1.4.0" });
    // Offline now — the cache must serve without network.
    const offline = await fetchPluginProfiles("forge-astro", { registryBase: "http://127.0.0.1:1", cliVersion: "10.5.0", versionPin: "1.4.0", offline: true, cacheRoot });
    expect(offline).toMatchObject({ ok: true, fromCache: true, version: "1.4.0" });
  });

  it("offline cache miss refuses CREATE-PROFILE-05", async () => {
    const empty = mkdtempSync(path.join(tmpdir(), "forge-fetch-empty-"));
    const r = await fetchPluginProfiles("forge-astro", { cliVersion: "10.5.0", versionPin: null, offline: true, cacheRoot: empty });
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.refusal.ruleId).toBe("CREATE-PROFILE-05");
    rmSync(empty, { recursive: true, force: true });
  });

  it("unknown plugin refuses CREATE-PROFILE-04", async () => {
    const r = await fetchPluginProfiles("nonexistent-plugin", { registryBase: registry.baseUrl, cliVersion: "10.5.0", versionPin: null, cacheRoot });
    if (!r.ok) expect(r.refusal.ruleId).toBe("CREATE-PROFILE-04");
    else expect.unreachable("expected refusal");
  });
});
