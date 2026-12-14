/*
<MODULE_CONTRACT>
<purpose>RFC-0076 integration authority binding tests: exact activation, ordinary-lane seed evidence, base manifest failure, authority-lane wave-1 refusal, and explicit hook seed environment shape, plus an end-to-end ordinary-lane hook/correctness proof.</purpose>
<non-goals>
  <item>No full flow.integrate orchestration; handler wiring is covered by focused integrate tests.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0076: initial integration authority binding tests and end-to-end seed-env proof</item>
</CHANGE_SUMMARY>
*/

import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import type { BaseAuthorityResolution } from "../base-authority.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { resolveIntegrationAuthority } from "../integration-authority.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
});

async function writeAuthoringTopology(repo: string): Promise<void> {
  await writeFile(
    join(repo, "forge.yaml"),
    [
      "schema: forge/config@1",
      "project:",
      "  name: fixture",
      "  packageManager: pnpm",
      "paths: {}",
      "sessionTopology:",
      "  role: authoring-runtime",
      "",
    ].join("\n"),
  );
  await mkdir(join(repo, "forge"), { recursive: true });
  await writeFile(
    join(repo, "forge", "authority-surfaces.yaml"),
    [
      "schema: forge/authority-surfaces@1",
      "paths:",
      "  authority:",
      "    - forge.yaml",
      "    - packages/forge/os/flow/**",
      "commandClasses:",
      "  verdictBearing:",
      "    - correctness.gate",
      "  governanceOrchestration:",
      "    - flow.integrate",
      "  ordinary:",
      "    - env.probe",
      "unknownSurfacePolicy: fail-closed",
      "",
    ].join("\n"),
  );
  await writeFile(join(repo, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  await gitExec(repo, ["add", "forge.yaml", "forge/authority-surfaces.yaml", "pnpm-lock.yaml"]);
  const commit = await gitExec(repo, ["commit", "-m", "authoring topology"]);
  if (commit.exitCode !== 0) throw new Error(commit.stderr);
}

async function sha(repo: string, rev = "HEAD"): Promise<string> {
  return (await gitExec(repo, ["rev-parse", rev])).stdout.trim();
}

function fakeResolution(baseSha: string, cliPath = "/cache/entry/packages/forge/dist/bin/cli.js"): BaseAuthorityResolution {
  const provenance = {
    schema: "forge/base-authority@1" as const,
    cacheKey: "a".repeat(64),
    baseSha,
    sourceTreeHash: "b".repeat(40),
    lockfileSha256: "1".repeat(64),
    manifestSha256: "2".repeat(64),
    nodeVersion: "v24.0.0-test",
    pnpmVersion: "11.20.0",
    platform: "linux",
    arch: "x64",
    createdAt: "2026-12-13T00:00:00.000Z",
    cliPath: "packages/forge/dist/bin/cli.js" as const,
    buildArtifactSha256: "3".repeat(64),
    dependencyStore: { shape: "missing" as const, modulesYamlSha256: null, storeDir: null, virtualStoreDir: null },
    smoke: { command: "node", args: [], exitCode: 0, outputTail: "" },
  };
  return {
    state: "reused",
    cacheHit: true,
    cacheKey: provenance.cacheKey,
    entryPath: "/cache/entry",
    cliPath,
    provenancePath: "/cache/entry/authority-provenance.yaml",
    provenance,
    inputs: {
      baseSha,
      sourceTreeHash: provenance.sourceTreeHash,
      lockfileSha256: provenance.lockfileSha256,
      manifestSha256: provenance.manifestSha256,
      nodeVersion: provenance.nodeVersion,
      pnpmVersion: provenance.pnpmVersion,
      platform: provenance.platform,
      arch: provenance.arch,
    },
    resolutionMs: 1,
    buildMs: null,
    staleLocksBroken: 0,
  };
}

describe("integration authority binding", () => {
  it("binds ordinary-lane integration to the base-built trusted seed and explicit hook env", async () => {
    const repo = await initRepo({ branch: "develop", prefix: "integration-authority-" });
    dirs.push(repo);
    await writeAuthoringTopology(repo);
    const base = await sha(repo);
    await writeFile(join(repo, "ordinary.txt"), "ordinary\n");
    await gitExec(repo, ["add", "ordinary.txt"]);
    await gitExec(repo, ["commit", "-m", "ordinary consumer change"]);
    const candidate = await sha(repo);

    const result = await resolveIntegrationAuthority(ambientIo, {
      primary: repo,
      baseSha: base,
      candidateSha: candidate,
      resolver: async () => fakeResolution(base),
    });

    expect(result.kind).toBe("ready");
    if (result.kind !== "ready") return;
    expect(result.binding.evidence).toMatchObject({
      lane: "ordinary",
      candidateSha: candidate,
      authorityBaseSha: base,
      authorityBuildHash: "3".repeat(64),
      authorityManifestSha256: "2".repeat(64),
      verdictAuthority: "base-built-trusted-seed",
      candidateChecksRole: "supplemental-evidence",
    });
    expect(result.binding.hookEnv).toMatchObject({
      FORGE_AUTHORITY_CLI: "/cache/entry/packages/forge/dist/bin/cli.js",
      FORGE_AUTHORITY_BASE_SHA: base,
      FORGE_AUTHORITY_BUILD_HASH: "3".repeat(64),
      FORGE_AUTHORITY_MANIFEST_SHA256: "2".repeat(64),
      FORGE_AUTHORITY_REQUIRED: "1",
    });
  });

  it("refuses authority-surface deltas in wave 1 instead of silently inheriting ordinary scrutiny", async () => {
    const repo = await initRepo({ branch: "develop", prefix: "integration-authority-lane-" });
    dirs.push(repo);
    await writeAuthoringTopology(repo);
    const base = await sha(repo);
    await mkdir(join(repo, "packages", "forge", "os", "flow"), { recursive: true });
    await writeFile(join(repo, "packages", "forge", "os", "flow", "authority.ts"), "export {};\n");
    await gitExec(repo, ["add", "packages/forge/os/flow/authority.ts"]);
    await gitExec(repo, ["commit", "-m", "authority surface change"]);
    const candidate = await sha(repo);

    const result = await resolveIntegrationAuthority(ambientIo, {
      primary: repo,
      baseSha: base,
      candidateSha: candidate,
      resolver: async () => {
        throw new Error("authority build must not be needed before lane refusal");
      },
    });
    expect(result.kind).toBe("refusal");
    if (result.kind === "refusal") expect(result.diagnostic.ruleId).toBe("FLOW-AUTH-05");
  });

  it("passes the trusted seed env to the primary hook and uses the seed CLI for correctness", async () => {
    const repo = await initRepo({ branch: "develop", prefix: "integration-authority-e2e-" });
    dirs.push(repo);
    await writeAuthoringTopology(repo);
    const base = await sha(repo);

    const seedCli = join(repo, "node_modules", "seed-authority-cli.js");
    await writeFile(
      seedCli,
      'console.log(JSON.stringify({command:"correctness.gate",mode:"warn",status:"pass",bundlePath:null,violations:[],weakenings:[],acceptedWeakening:null}));\n',
    );
    const opened = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "seed-env-proof",
      brief: null,
      owner: null,
      dryRun: false,
    });
    expect(opened.opened).toBe(true);
    dirs.push(opened.worktree!);

    await mkdir(join(repo, "hooks"), { recursive: true });
    const hook = join(repo, "hooks", "integration-gate.sh");
    const marker = join(repo, "node_modules", "authority-hook-env.txt");
    await writeFile(
      hook,
      [
        "#!/bin/sh",
        `{`,
        `echo "cli=$FORGE_AUTHORITY_CLI"`,
        `echo "base=$FORGE_AUTHORITY_BASE_SHA"`,
        `echo "build=$FORGE_AUTHORITY_BUILD_HASH"`,
        `echo "manifest=$FORGE_AUTHORITY_MANIFEST_SHA256"`,
        `echo "required=$FORGE_AUTHORITY_REQUIRED"`,
        `} >> ${JSON.stringify(marker)}`,
        "exit 0",
        "",
      ].join("\n"),
    );
    await chmod(hook, 0o755);

    await writeFile(join(opened.worktree!, "ordinary.txt"), "ordinary consumer change\n");
    await gitExec(opened.worktree!, ["add", "ordinary.txt"]);
    await gitExec(opened.worktree!, ["commit", "-m", "ordinary consumer change"]);

    const result = await integrateFlowBranch(repo, ambientIo, {
      branch: opened.branch!,
      dryRun: false,
      authorityResolver: async () => fakeResolution(base, seedCli),
    });

    expect(result.integrated, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.authorityEvidence).toMatchObject({
      lane: "ordinary",
      authorityBaseSha: base,
      authorityCliPath: seedCli,
      verdictAuthority: "base-built-trusted-seed",
    });
    const hookEnv = await readFile(marker, "utf8");
    expect(hookEnv).toContain(`cli=${seedCli}\n`);
    expect(hookEnv).toContain(`base=${base}\n`);
    expect(hookEnv).toContain(`build=${"3".repeat(64)}\n`);
    expect(hookEnv).toContain(`manifest=${"2".repeat(64)}\n`);
    expect(hookEnv).toContain("required=1\n");
    expect(seedCli).not.toBe(join(repo, "packages", "forge", "dist", "bin", "cli.js"));
  }, 30_000);


  it("admits only the pinned machine-generated flow.cut subject as release automation", async () => {
    const repo = await initRepo({ branch: "develop", prefix: "integration-authority-release-" });
    dirs.push(repo);
    await writeAuthoringTopology(repo);
    const base = await sha(repo);
    await mkdir(join(repo, "packages", "forge", "os", "flow"), { recursive: true });
    await writeFile(join(repo, "packages", "forge", "os", "flow", "authority.ts"), "export {};\n");
    await gitExec(repo, ["add", "packages/forge/os/flow/authority.ts"]);
    await gitExec(repo, ["commit", "-m", "machine-generated release-shaped authority change"]);
    const candidate = await sha(repo);

    const refused = await resolveIntegrationAuthority(ambientIo, {
      primary: repo,
      baseSha: base,
      candidateSha: candidate,
      resolver: async () => fakeResolution(base),
    });
    expect(refused.kind).toBe("refusal");

    const admitted = await resolveIntegrationAuthority(ambientIo, {
      primary: repo,
      baseSha: base,
      candidateSha: candidate,
      releaseAutomation: "flow.cut",
      resolver: async () => fakeResolution(base),
    });
    expect(admitted.kind).toBe("ready");
    if (admitted.kind === "ready") {
      expect(admitted.binding.evidence.lane).toBe("authority-transition");
      expect(admitted.binding.evidence.automation).toBe("flow.cut-release");
    }
  });

  it("refuses release automation when the branch tip no longer is the machine-generated commit", async () => {
    const repo = await initRepo({ branch: "develop", prefix: "integration-authority-release-tip-" });
    dirs.push(repo);
    await writeAuthoringTopology(repo);
    const base = await sha(repo);
    const opened = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "release-tip-proof",
      brief: null,
      owner: null,
      dryRun: false,
    });
    expect(opened.opened).toBe(true);
    dirs.push(opened.worktree!);
    await writeFile(join(opened.worktree!, "ordinary.txt"), "ordinary consumer change\n");
    await gitExec(opened.worktree!, ["add", "ordinary.txt"]);
    await gitExec(opened.worktree!, ["commit", "-m", "ordinary consumer change"]);

    const result = await integrateFlowBranch(repo, ambientIo, {
      branch: opened.branch!,
      dryRun: false,
      releaseAutomation: { expectedTip: base },
      authorityResolver: async () => fakeResolution(base),
    });
    expect(result.integrated).toBe(false);
    expect(result.diagnostics[0]?.ruleId).toBe("FLOW-INT-29");
  });

  it("is inactive without the exact authoring-runtime role", async () => {
    const repo = await initRepo({ branch: "develop", prefix: "integration-authority-inactive-" });
    dirs.push(repo);
    const result = await resolveIntegrationAuthority(ambientIo, {
      primary: repo,
      baseSha: "a".repeat(40),
      candidateSha: "b".repeat(40),
    });
    expect(result.kind).toBe("inactive");
  });
});
