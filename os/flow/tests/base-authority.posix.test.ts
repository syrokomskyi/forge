/*
<MODULE_CONTRACT>
<purpose>RFC-0076/RFC-0079 base-authority cache tests: content-derived keys, fail-closed manifest inputs, immutable build/publish/reuse, provenance mutation invalidation, concurrent per-key construction, staging cleanup, and the post-certification win32 admission contour.</purpose>
<non-goals>
  <item>No flow.open/flow.integrate orchestration — handler wiring is covered separately.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0076: initial base-authority cache lifecycle tests</item>
  <item>RFC-0079: win32 construction proceeds after verifier certification instead of the wave-1 blanket refusal.</item>
</CHANGE_SUMMARY>
*/

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import {
  AUTHORITY_PROVENANCE_FILE,
  BaseAuthorityError,
  authorityCacheRoot,
  deriveAuthorityCacheKey,
  resolveBaseAuthority,
  validateBaseAuthorityEntry,
  type BaseAuthorityCommands,
  type BaseAuthorityInputs,
} from "../base-authority.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
});

const ENV = {
  nodeVersion: "v24.0.0-test",
  pnpmVersion: "11.20.0",
  platform: "linux",
  arch: "x64",
} as const;

function ok(stdout = "") {
  return { exitCode: 0, stdout, stderr: "" };
}

function stubCommands(log: string[]): BaseAuthorityCommands {
  return {
    install: async (workspace) => {
      log.push("install");
      await mkdir(join(workspace, "node_modules"), { recursive: true });
      await writeFile(
        join(workspace, "node_modules", ".modules.yaml"),
        '{"storeDir":"/tmp/forge-test-store","virtualStoreDir":".pnpm"}\n',
      );
      return ok();
    },
    build: async (workspace) => {
      log.push("build");
      await mkdir(join(workspace, "packages", "forge", "dist", "bin"), { recursive: true });
      await writeFile(
        join(workspace, "packages", "forge", "dist", "bin", "cli.js"),
        'console.log("fixture forge 0.0.0");\n',
      );
      return ok();
    },
  };
}

async function seedAuthorityRepo(): Promise<{ repo: string; baseSha: string; seedSha: string }> {
  const repo = await initRepo({ branch: "develop", prefix: "base-authority-" });
  dirs.push(repo);
  const seedSha = (await gitExec(repo, ["rev-parse", "HEAD"])).stdout.trim();
  await mkdir(join(repo, "forge"), { recursive: true });
  await writeFile(
    join(repo, "forge", "authority-surfaces.yaml"),
    [
      "schema: forge/authority-surfaces@1",
      "paths:",
      "  authority:",
      "    - packages/forge/os/flow/**",
      "commandClasses:",
      "  verdictBearing: []",
      "  governanceOrchestration: []",
      "  ordinary: []",
      "unknownSurfacePolicy: fail-closed",
      "",
    ].join("\n"),
  );
  await writeFile(join(repo, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  await gitExec(repo, ["add", "forge/authority-surfaces.yaml", "pnpm-lock.yaml"]);
  const commit = await gitExec(repo, ["commit", "-m", "authority inputs"]);
  if (commit.exitCode !== 0) throw new Error(`authority input commit failed: ${commit.stderr}`);
  const baseSha = (await gitExec(repo, ["rev-parse", "HEAD"])).stdout.trim();
  return { repo, baseSha, seedSha };
}

async function cacheEntries(repo: string): Promise<string[]> {
  const common = join(repo, ".git");
  try {
    return (await readdir(authorityCacheRoot(common))).sort();
  } catch {
    return [];
  }
}

describe("base authority cache", () => {
  it("derives a stable content/environment key and changes it with every authority input", () => {
    const base: BaseAuthorityInputs = {
      baseSha: "a".repeat(40),
      sourceTreeHash: "b".repeat(40),
      lockfileSha256: "1".repeat(64),
      manifestSha256: "2".repeat(64),
      nodeVersion: "v24.0.0",
      pnpmVersion: "11.20.0",
      platform: "linux",
      arch: "x64",
    };
    const key = deriveAuthorityCacheKey(base);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(deriveAuthorityCacheKey(base)).toBe(key);
    for (const field of Object.keys(base) as (keyof BaseAuthorityInputs)[]) {
      expect(deriveAuthorityCacheKey({ ...base, [field]: `${base[field]}-x` })).not.toBe(key);
    }
  });

  it("builds a full immutable workspace once, publishes provenance, and reuses it without rerunning install/build", async () => {
    const { repo, baseSha } = await seedAuthorityRepo();
    const log: string[] = [];
    const first = await resolveBaseAuthority(ambientIo, {
      repoRoot: repo,
      baseSha,
      commands: stubCommands(log),
      environment: ENV,
    });

    expect(first.state).toBe("built");
    expect(first.cacheHit).toBe(false);
    expect(log).toEqual(["install", "build"]);
    expect(first.provenance.schema).toBe("forge/base-authority@1");
    expect(first.provenance.baseSha).toBe(baseSha);
    expect(first.provenance.cliPath).toBe("packages/forge/dist/bin/cli.js");
    expect(first.provenance.smoke.outputTail).toContain("fixture forge");
    expect((await readFile(join(first.entryPath, "pnpm-lock.yaml"), "utf8")).trim()).toBe(
      "lockfileVersion: '9.0'",
    );

    const second = await resolveBaseAuthority(ambientIo, {
      repoRoot: repo,
      baseSha,
      commands: {
        install: async () => {
          throw new Error("install must not run on a valid cache hit");
        },
      },
      environment: ENV,
    });
    expect(second.state).toBe("reused");
    expect(second.cacheHit).toBe(true);
    expect(second.cacheKey).toBe(first.cacheKey);
    expect(second.cliPath).toBe(first.cliPath);
  });

  it("refuses with FLOW-AUTH-01 when the authority manifest is absent at the requested base", async () => {
    const { repo } = await seedAuthorityRepo();
    await gitExec(repo, ["rm", "forge/authority-surfaces.yaml"]);
    const removal = await gitExec(repo, ["commit", "-m", "remove authority manifest"]);
    if (removal.exitCode !== 0) throw new Error(`manifest removal commit failed: ${removal.stderr}`);
    const withoutManifest = (await gitExec(repo, ["rev-parse", "HEAD"])).stdout.trim();
    await expect(
      resolveBaseAuthority(ambientIo, {
        repoRoot: repo,
        baseSha: withoutManifest,
        commands: stubCommands([]),
        environment: ENV,
      }),
    ).rejects.toMatchObject({ code: "FLOW-AUTH-01" } satisfies Partial<BaseAuthorityError>);
  });

  it("quarantines a mutated final entry and rebuilds instead of trusting it", async () => {
    const { repo, baseSha } = await seedAuthorityRepo();
    const log: string[] = [];
    const first = await resolveBaseAuthority(ambientIo, {
      repoRoot: repo,
      baseSha,
      commands: stubCommands(log),
      environment: ENV,
    });
    await writeFile(join(first.entryPath, "packages", "forge", "dist", "bin", "cli.js"), "mutated();\n");

    const validation = await validateBaseAuthorityEntry(first.entryPath, {
      cacheKey: first.cacheKey,
      inputs: first.inputs,
    });
    expect(validation.state).toBe("invalid");
    expect(validation.reasons.join("\n")).toContain("build artifact hash mismatch");

    const rebuilt = await resolveBaseAuthority(ambientIo, {
      repoRoot: repo,
      baseSha,
      commands: stubCommands(log),
      environment: ENV,
    });
    expect(rebuilt.state).toBe("built");
    expect(log.filter((entry) => entry === "install")).toHaveLength(2);
    expect((await cacheEntries(repo)).some((entry) => entry.startsWith(`.invalid-${first.cacheKey}-`))).toBe(true);
    expect((await validateBaseAuthorityEntry(rebuilt.entryPath, { cacheKey: rebuilt.cacheKey, inputs: rebuilt.inputs })).state).toBe("valid");
  });

  it("treats malformed final provenance as invalid cache evidence", async () => {
    const { repo, baseSha } = await seedAuthorityRepo();
    const first = await resolveBaseAuthority(ambientIo, {
      repoRoot: repo,
      baseSha,
      commands: stubCommands([]),
      environment: ENV,
    });
    await writeFile(join(first.entryPath, AUTHORITY_PROVENANCE_FILE), "schema: wrong\n");
    const validation = await validateBaseAuthorityEntry(first.entryPath, {
      cacheKey: first.cacheKey,
      inputs: first.inputs,
    });
    expect(validation.state).toBe("invalid");
    expect(validation.reasons.join("\n")).toContain("fails forge/base-authority@1");
  });

  it("serializes concurrent construction per cache key", async () => {
    const { repo, baseSha } = await seedAuthorityRepo();
    let releaseInstall: (() => void) | null = null;
    let installCount = 0;
    const gate = new Promise<void>((resolve) => {
      releaseInstall = resolve;
    });
    const commands: BaseAuthorityCommands = {
      install: async (workspace) => {
        installCount += 1;
        await gate;
        await mkdir(join(workspace, "node_modules"), { recursive: true });
        await writeFile(
          join(workspace, "node_modules", ".modules.yaml"),
          '{"storeDir":"/tmp/forge-test-store","virtualStoreDir":".pnpm"}\n',
        );
        return ok();
      },
      build: async (workspace) => {
        await mkdir(join(workspace, "packages", "forge", "dist", "bin"), { recursive: true });
        await writeFile(
          join(workspace, "packages", "forge", "dist", "bin", "cli.js"),
          'console.log("fixture forge 0.0.0");\n',
        );
        return ok();
      },
    };
    const a = resolveBaseAuthority(ambientIo, { repoRoot: repo, baseSha, commands, environment: ENV });
    const b = resolveBaseAuthority(ambientIo, { repoRoot: repo, baseSha, commands, environment: ENV });
    await new Promise((resolve) => setTimeout(resolve, 100));
    releaseInstall!();
    const [first, second] = await Promise.all([a, b]);
    expect(installCount).toBe(1);
    expect([first.state, second.state].sort()).toEqual(["built", "reused"]);
    expect(first.cacheKey).toBe(second.cacheKey);
  });

  it("never publishes failed construction and removes its own staging directory", async () => {
    const { repo, baseSha } = await seedAuthorityRepo();
    const commands: BaseAuthorityCommands = {
      install: async () => ({ exitCode: 7, stdout: "", stderr: "injected install failure" }),
    };
    await expect(
      resolveBaseAuthority(ambientIo, { repoRoot: repo, baseSha, commands, environment: ENV }),
    ).rejects.toMatchObject({ code: "FLOW-AUTH-02" });
    expect((await cacheEntries(repo)).filter((entry) => entry.startsWith(".building-"))).toEqual([]);
  });

  it("admits win32 authority construction through the post-certification boundary", async () => {
    const { repo, baseSha } = await seedAuthorityRepo();
    const log: string[] = [];
    const resolved = await resolveBaseAuthority(ambientIo, {
      repoRoot: repo,
      baseSha,
      commands: stubCommands(log),
      environment: { ...ENV, platform: "win32" },
    });
    expect(resolved.state).toBe("built");
    expect(resolved.inputs.platform).toBe("win32");
    expect(resolved.provenance.platform).toBe("win32");
    expect(log).toEqual(["install", "build"]);
  });
});
