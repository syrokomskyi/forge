/*
<MODULE_CONTRACT>
<purpose>RFC-0076 authority-cache inspection/GC tests: valid-entry recognition, conservative references, partial/quarantined cleanup, unknown-member preservation, lock blocking, and explicit apply-only deletion.</purpose>
<non-goals>
  <item>No authority-build coverage — base-authority.posix.test.ts owns construction and publication.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0076: initial authority-cache lifecycle inspection tests</item>
</CHANGE_SUMMARY>
*/

import { mkdir, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { ambientIo } from "../../../src/utils/io.ts";
import {
  AUTHORITY_PROVENANCE_FILE,
  authorityCacheRoot,
  deriveAuthorityCacheKey,
  hashAuthorityFileTree,
  type BaseAuthorityInputs,
  type BaseAuthorityProvenance,
} from "../base-authority.ts";
import { gcAuthorityCache, inspectAuthorityCache } from "../authority-cache.ts";
import { rmrfSettled } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
});

async function tempCommon(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "authority-cache-test-"));
  dirs.push(dir);
  return dir;
}

const BASE_INPUTS: BaseAuthorityInputs = {
  baseSha: "a".repeat(40),
  sourceTreeHash: "b".repeat(40),
  lockfileSha256: "1".repeat(64),
  manifestSha256: "2".repeat(64),
  nodeVersion: "v24.0.0-test",
  pnpmVersion: "11.20.0",
  platform: "linux",
  arch: "x64",
};

async function createValidEntry(root: string, inputs: BaseAuthorityInputs = BASE_INPUTS): Promise<{ key: string; path: string }> {
  const key = deriveAuthorityCacheKey(inputs);
  const path = join(root, key);
  await mkdir(join(path, "packages", "forge", "dist", "bin"), { recursive: true });
  await mkdir(join(path, "node_modules"), { recursive: true });
  await writeFile(join(path, "packages", "forge", "dist", "bin", "cli.js"), "console.log('fixture');\n");
  await writeFile(join(path, "node_modules", ".modules.yaml"), '{"storeDir":"/tmp/store","virtualStoreDir":".pnpm"}\n');
  const provenance: BaseAuthorityProvenance = {
    schema: "forge/base-authority@1",
    cacheKey: key,
    ...inputs,
    createdAt: "2026-12-13T00:00:00.000Z",
    cliPath: "packages/forge/dist/bin/cli.js",
    buildArtifactSha256: await hashAuthorityFileTree(join(path, "packages", "forge", "dist")),
    dependencyStore: {
      shape: "pnpm-symlinked-store",
      modulesYamlSha256: "0".repeat(64),
      storeDir: "/tmp/store",
      virtualStoreDir: ".pnpm",
    },
    smoke: {
      command: "node",
      args: ["packages/forge/dist/bin/cli.js", "--version"],
      exitCode: 0,
      outputTail: "fixture",
    },
  };
  // Fill the dependency metadata hash after the exact metadata bytes exist.
  const modulesRaw = await import("node:fs/promises").then((fs) => fs.readFile(join(path, "node_modules", ".modules.yaml"), "utf8"));
  provenance.dependencyStore.modulesYamlSha256 = (await import("node:crypto")).createHash("sha256").update(modulesRaw).digest("hex");
  await writeFile(join(path, AUTHORITY_PROVENANCE_FILE), stringifyYaml(provenance));
  return { key, path };
}

describe("authority cache inspection and GC", () => {
  it("classifies a valid entry and preserves it for active-session and current-base references", async () => {
    const common = await tempCommon();
    const root = authorityCacheRoot(common);
    const entry = await createValidEntry(root);

    const inspection = await inspectAuthorityCache(ambientIo, common, {
      activeSessions: [{ name: "auto/session-251213-01-test", baseSha: BASE_INPUTS.baseSha }],
      currentBaseSha: BASE_INPUTS.baseSha,
    });
    expect(inspection.entries).toHaveLength(1);
    expect(inspection.entries[0]).toMatchObject({
      kind: "entry",
      state: "valid",
      cacheKey: entry.key,
      baseSha: BASE_INPUTS.baseSha,
      provenanceValid: true,
      currentBase: true,
      gcEligible: false,
    });
    expect(inspection.entries[0]?.referencedBySessions).toEqual(["auto/session-251213-01-test"]);
  });

  it("plans but does not delete an unreferenced valid entry without apply", async () => {
    const common = await tempCommon();
    const root = authorityCacheRoot(common);
    const entry = await createValidEntry(root);

    const planned = await gcAuthorityCache(ambientIo, common, { apply: false });
    expect(planned.planned).toEqual([entry.path]);
    expect(planned.deleted).toEqual([]);
    expect(await readdir(root)).toContain(entry.key);

    const applied = await gcAuthorityCache(ambientIo, common, { apply: true });
    expect(applied.deleted).toEqual([entry.path]);
    expect(await readdir(root)).not.toContain(entry.key);
  });

  it("preserves the current integration base even when no session references it", async () => {
    const common = await tempCommon();
    const root = authorityCacheRoot(common);
    const entry = await createValidEntry(root);
    const result = await gcAuthorityCache(ambientIo, common, {
      apply: true,
      currentBaseSha: BASE_INPUTS.baseSha,
    });
    expect(result.deleted).toEqual([]);
    expect(await readdir(root)).toContain(entry.key);
  });

  it("collects partial construction and quarantined invalid directories but never unknown members", async () => {
    const common = await tempCommon();
    const root = authorityCacheRoot(common);
    const key = "3".repeat(64);
    const building = join(root, `.building-${key}-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa`);
    const invalid = join(root, `.invalid-${key}-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb`);
    const unknown = join(root, "operator-notes.txt");
    await mkdir(building, { recursive: true });
    await mkdir(invalid, { recursive: true });
    await writeFile(unknown, "do not collect\n");

    const inspection = await inspectAuthorityCache(ambientIo, common);
    expect(inspection.entries.find((entry) => entry.path === building)).toMatchObject({ kind: "building", state: "partial", gcEligible: true });
    expect(inspection.entries.find((entry) => entry.path === invalid)).toMatchObject({ kind: "invalid-quarantine", state: "quarantined", gcEligible: true });
    expect(inspection.entries.find((entry) => entry.path === unknown)).toMatchObject({ kind: "unknown", gcEligible: false });

    const result = await gcAuthorityCache(ambientIo, common, { apply: true });
    expect(result.deleted.sort()).toEqual([building, invalid].sort());
    expect((await readdir(root)).sort()).toEqual(["operator-notes.txt"]);
  });

  it("does not collect an entry while its construction lock is live", async () => {
    const common = await tempCommon();
    const root = authorityCacheRoot(common);
    const entry = await createValidEntry(root);
    await writeFile(
      join(root, `${entry.key}.lock`),
      JSON.stringify({ pid: process.pid, host: hostname(), at: new Date().toISOString(), token: "live-token" }),
    );

    const inspection = await inspectAuthorityCache(ambientIo, common);
    expect(inspection.entries[0]?.lock?.disposition).toBe("live");
    expect(inspection.entries[0]?.gcEligible).toBe(false);
    const result = await gcAuthorityCache(ambientIo, common, { apply: true });
    expect(result.deleted).toEqual([]);
    expect(await readdir(root)).toContain(entry.key);
    expect(await readdir(root)).toContain(`${entry.key}.lock`);
  });

  it("collects cache state behind a stale lock and removes lock residue", async () => {
    const common = await tempCommon();
    const root = authorityCacheRoot(common);
    const entry = await createValidEntry(root);
    const staleAt = new Date(Date.now() - 60 * 60_000).toISOString();
    await writeFile(
      join(root, `${entry.key}.lock`),
      JSON.stringify({ pid: process.pid, host: hostname(), at: staleAt, token: "stale-token" }),
    );
    await writeFile(join(root, `${entry.key}.lock.released.${"4".repeat(64)}`), "{}\n");

    const inspection = await inspectAuthorityCache(ambientIo, common);
    expect(inspection.entries[0]?.lock?.disposition).toBe("stale");
    expect(inspection.entries[0]?.gcEligible).toBe(true);
    const result = await gcAuthorityCache(ambientIo, common, { apply: true });
    expect(result.deleted).toEqual([entry.path]);
    expect((await readdir(root)).filter((name) => name.includes(".lock"))).toEqual([]);
  });

  it("treats artifact mutation as invalid and collects the reproducible entry", async () => {
    const common = await tempCommon();
    const root = authorityCacheRoot(common);
    const entry = await createValidEntry(root);
    await writeFile(join(entry.path, "packages", "forge", "dist", "bin", "cli.js"), "mutated();\n");

    const inspection = await inspectAuthorityCache(ambientIo, common);
    expect(inspection.entries[0]).toMatchObject({ state: "invalid", provenanceValid: false, gcEligible: true });
    expect(inspection.entries[0]?.reasons.join("\n")).toContain("build artifact hash mismatch");
    const result = await gcAuthorityCache(ambientIo, common, { apply: true });
    expect(result.deleted).toEqual([entry.path]);
  });
});
