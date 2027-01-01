/*
<MODULE_CONTRACT>
<purpose>RFC-0110 posix integration probes for the forge/peers@2 mutation-occupancy census over real git repositories, linked worktrees, lifecycle records, mission manifests, locks, claims, and malformed shared inputs.</purpose>
<non-goals>
  <item>No consumer admission policy — werkstatt RFC-1707 owns verdict projection.</item>
  <item>No mutation authority — probes assert observation-only behavior.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0110: expose the mutation-occupancy census through forge/peers@2</item>
</CHANGE_SUMMARY>
*/

import { spawnSync } from "node:child_process";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { stringify as yamlStringify } from "yaml";

import type { ForgeRuntimeContext } from "../../../src/types.ts";
import { silentLogger } from "../../../src/tests/helpers/business-test.ts";
import { ambientIo } from "../../../src/utils/io.ts";
import { currentBootId } from "../../core/lock-holder.ts";
import { runFlowPeers, type PeersReport } from "../handlers/flow-peers.ts";
import { commonGitDir, INTEGRATE_LOCK_RELATIVE_PATH, registryPath, type FlowRegistryEntry } from "../registry.ts";
import { lifecyclePath, transitionLifecycle } from "../session-lifecycle.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 30_000);

function context(workspaceRoot: string): ForgeRuntimeContext {
  return {
    workspaceRoot,
    logger: silentLogger as never,
    dryRun: false,
    outputFormat: "json",
  };
}

async function repo(): Promise<string> {
  const dir = await initRepo({ prefix: "flow-peers-at-2-" });
  dirs.push(dir);
  await gitExec(dir, ["add", "-f", ".gitignore"]);
  const committed = await gitExec(dir, ["commit", "-m", "ignore fixture noise"]);
  expect(committed.exitCode, committed.stderr).toBe(0);
  return dir;
}

async function runPeers(root: string): Promise<PeersReport> {
  const result = await runFlowPeers({ argv: [], flags: {} }, context(root));
  expect(result.exitCode, result.summary).toBe(0);
  expect(result.data).toBeDefined();
  return result.data!;
}

async function headSha(root: string): Promise<string> {
  const head = await gitExec(root, ["rev-parse", "HEAD"]);
  expect(head.exitCode, head.stderr).toBe(0);
  return head.stdout.trim();
}

function registryEntry(
  name: string,
  worktree: string | null,
  baseSha: string,
  held: FlowRegistryEntry["held"] = null,
): FlowRegistryEntry {
  return {
    name,
    kind: "session",
    base: "develop",
    baseSha,
    worktree,
    owner: { kind: "session", id: "peers-test" },
    brief: null,
    openedAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    held,
    port: null,
  };
}

async function writeRegistry(root: string, branches: FlowRegistryEntry[]): Promise<void> {
  const common = await commonGitDir(ambientIo, root);
  await mkdir(join(common, "forge"), { recursive: true });
  await writeFile(
    registryPath(common),
    yamlStringify({ schema: "forge/flow-registry@1", branches }),
  );
}

async function addFlowWorktree(root: string, branch: string, suffix: string): Promise<string> {
  const linked = `${root}-${suffix}`;
  dirs.push(linked);
  const added = await gitExec(root, ["worktree", "add", "-b", branch, linked]);
  expect(added.exitCode, added.stderr).toBe(0);
  return linked;
}

async function writeMission(worktree: string, directoryId: string, content: string): Promise<string> {
  const dir = join(worktree, "missions", directoryId);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "mission.yaml");
  await writeFile(file, content);
  return file;
}

const deadPid = (): number => {
  const pid = spawnSync(process.execPath, ["-e", ""]).pid;
  if (pid === undefined) throw new Error("spawn failed — cannot produce a dead pid");
  return pid;
};

describe("RFC-0110 forge/peers@2 census", () => {
  it("emits the exact top-level schema shape for a clean empty repository", async () => {
    const root = await repo();
    const data = await runPeers(root);

    expect(Object.keys(data)).toEqual([
      "schema",
      "generatedAt",
      "target",
      "primary",
      "integrateLock",
      "liveOpClaims",
      "flowSessions",
      "worktrees",
      "degradations",
    ]);
    expect(data.schema).toBe("forge/peers@2");
    expect(Date.parse(data.generatedAt)).not.toBeNaN();
    expect(data.target.repoRoot).toBe(root);
    expect(data.target.primaryRoot).toBe(root);
    expect(data.target.commonGitDir).toBe(await commonGitDir(ambientIo, root));
    expect(data.primary).toEqual({
      path: root,
      branch: "main",
      dirty: { state: "clean", entries: 0 },
    });
    expect(data.integrateLock).toBeNull();
    expect(data.liveOpClaims).toEqual([]);
    expect(data.flowSessions).toEqual([]);
    expect(data.worktrees).toHaveLength(1);
    expect(data.worktrees[0]).toMatchObject({
      path: root,
      branch: "main",
      primary: true,
      gitRegistered: true,
      exists: true,
      flowBranch: null,
      registryEntryBranch: null,
      dirty: { state: "clean", entries: 0 },
      missionScan: "ok",
      missions: [],
    });
    expect(data.degradations).toEqual([]);
  }, 60_000);

  it("censuses a registered linked worktree and every mission manifest without conflating identities", async () => {
    const root = await repo();
    const sha = await headSha(root);
    const branch = "auto/session-261229-01-alpha";
    const linked = await addFlowWorktree(root, branch, "alpha");
    await writeRegistry(root, [registryEntry(branch, linked, sha)]);
    await writeMission(linked, "mission-alpha", "missionId: mission-alpha\nstate: open\n");
    await writeMission(linked, "mission-closed", "missionId: mission-closed\nstate: closed\n");

    const data = await runPeers(root);
    expect(data.degradations).toEqual([]);
    const session = data.flowSessions.find((item) => item.branch === branch);
    expect(session).toMatchObject({
      registered: true,
      kind: "session",
      branchExists: true,
      worktree: linked,
      worktreeExists: true,
      lifecycleState: "active",
      lifecycleTerminal: false,
      lifecycleMigrated: false,
      held: false,
      vanished: false,
      missing: false,
      unregistered: false,
    });

    const worktree = data.worktrees.find((item) => item.path === linked);
    expect(worktree).toMatchObject({
      branch,
      primary: false,
      gitRegistered: true,
      exists: true,
      flowBranch: branch,
      registryEntryBranch: branch,
      missionScan: "ok",
    });
    expect(worktree?.missions).toEqual([
      {
        directoryId: "mission-alpha",
        manifestId: "mission-alpha",
        manifestPath: join(linked, "missions/mission-alpha/mission.yaml"),
        readable: true,
        state: "open",
      },
      {
        directoryId: "mission-closed",
        manifestId: "mission-closed",
        manifestPath: join(linked, "missions/mission-closed/mission.yaml"),
        readable: true,
        state: "closed",
      },
    ]);
  }, 60_000);

  it("censuses open mission manifests in the primary checkout", async () => {
    const root = await repo();
    await writeMission(root, "primary-mission", "missionId: primary-mission\nstate: open\n");

    const data = await runPeers(root);
    const primary = data.worktrees.find((worktree) => worktree.primary);
    expect(primary?.path).toBe(root);
    expect(primary?.missionScan).toBe("ok");
    expect(primary?.missions).toEqual([
      {
        directoryId: "primary-mission",
        manifestId: "primary-mission",
        manifestPath: join(root, "missions", "primary-mission", "mission.yaml"),
        readable: true,
        state: "open",
      },
    ]);
    expect(data.primary.dirty.state).toBe("dirty");
    expect(data.degradations).toEqual([]);
  }, 60_000);

  it("exposes primary dirt, a live integrate lock, and live operation claims", async () => {
    const root = await repo();
    await writeFile(join(root, "dirt.txt"), "uncommitted\n");
    const common = await commonGitDir(ambientIo, root);
    const ops = join(common, "forge", "ops");
    await mkdir(ops, { recursive: true });
    const now = new Date().toISOString();
    await writeFile(
      join(common, INTEGRATE_LOCK_RELATIVE_PATH),
      JSON.stringify({ pid: process.pid, at: now }),
    );
    await writeFile(
      join(ops, "op-test.yaml"),
      yamlStringify({
        schema: "forge/op-claim@1",
        opId: "op-test",
        command: "test.operation",
        pid: process.pid,
        host: hostname(),
        bootId: currentBootId(),
        startedAt: now,
        heartbeatAt: now,
        workspaceRoot: root,
        paths: ["dirt.txt"],
      }),
    );

    const data = await runPeers(root);
    expect(data.degradations).toEqual([]);
    expect(data.primary.dirty).toEqual({ state: "dirty", entries: 1 });
    expect(data.integrateLock).toMatchObject({ pid: process.pid, at: now, disposition: "live" });
    expect(data.liveOpClaims).toEqual([
      {
        opId: "op-test",
        command: "test.operation",
        workspaceRoot: root,
        pid: process.pid,
        startedAt: now,
        paths: ["dirt.txt"],
      },
    ]);
  }, 60_000);

  it("reports an aged live same-host integrate lock as live", async () => {
    const root = await repo();
    const common = await commonGitDir(ambientIo, root);
    await mkdir(join(common, "forge"), { recursive: true });
    const at = "2000-01-01T00:00:00.000Z";
    await writeFile(
      join(common, INTEGRATE_LOCK_RELATIVE_PATH),
      JSON.stringify({ pid: process.pid, host: hostname(), bootId: currentBootId(), at }),
    );

    const data = await runPeers(root);
    expect(data.integrateLock).toMatchObject({ pid: process.pid, host: hostname(), at, disposition: "live" });
    expect(data.degradations.map((item) => item.code)).not.toContain("PEERS-LOCK-NON-LIVE-RESIDUE");
  }, 60_000);

  it("reports non-live integrate-lock residue as lock degradation", async () => {
    const root = await repo();
    const common = await commonGitDir(ambientIo, root);
    await mkdir(join(common, "forge"), { recursive: true });
    const pid = deadPid();
    await writeFile(
      join(common, INTEGRATE_LOCK_RELATIVE_PATH),
      JSON.stringify({ pid, host: hostname(), bootId: currentBootId(), at: "2000-01-01T00:00:00.000Z" }),
    );

    const data = await runPeers(root);
    expect(data.integrateLock).toMatchObject({ pid, disposition: "dead-holder" });
    expect(data.degradations.map((item) => item.code)).toContain("PEERS-LOCK-NON-LIVE-RESIDUE");
  }, 60_000);

  it("exposes held, missing, terminal, and unregistered session facts without boolean coercion", async () => {
    const root = await repo();
    const sha = await headSha(root);
    const missingBranch = "auto/session-261229-02-missing";
    const heldBranch = "auto/session-261229-03-held";
    const terminalBranch = "auto/session-261229-04-terminal";
    const strayBranch = "auto/session-261229-05-stray";
    const goneBranch = "auto/session-261229-08-gone";
    const activeBranch = "auto/session-261229-09-active";
    const corruptBranch = "auto/session-261229-10-corrupt";
    const registryOnlyBranch = "auto/session-261229-11-detached";

    for (const branch of [missingBranch, heldBranch, registryOnlyBranch]) {
      const created = await gitExec(root, ["branch", branch]);
      expect(created.exitCode, created.stderr).toBe(0);
    }
    const missingPath = join(root, "missing-worktree");
    const gonePath = join(root, "gone-worktree");
    const terminalWorktree = await addFlowWorktree(root, terminalBranch, "terminal");
    const strayWorktree = await addFlowWorktree(root, strayBranch, "stray");
    const activeWorktree = await addFlowWorktree(root, activeBranch, "active");
    const corruptWorktree = await addFlowWorktree(root, corruptBranch, "corrupt");
    const registryOnlyPath = `${root}-registry-only`;
    dirs.push(registryOnlyPath);
    await mkdir(registryOnlyPath, { recursive: true });
    await writeRegistry(root, [
      registryEntry(missingBranch, missingPath, sha),
      registryEntry(heldBranch, null, sha, {
        heldAt: "2027-01-01T00:00:00.000Z",
        riskCategory: "other",
        reason: "operator hold",
        tip: sha,
      }),
      registryEntry(terminalBranch, terminalWorktree, sha),
      registryEntry(goneBranch, gonePath, sha),
      registryEntry(activeBranch, activeWorktree, sha),
      registryEntry(corruptBranch, corruptWorktree, sha),
      registryEntry(registryOnlyBranch, registryOnlyPath, sha),
    ]);

    const common = await commonGitDir(ambientIo, root);
    await transitionLifecycle(ambientIo, common, { branch: terminalBranch, to: "active", actor: "peers-test" });
    await transitionLifecycle(ambientIo, common, { branch: terminalBranch, to: "integrating", actor: "peers-test" });
    await transitionLifecycle(ambientIo, common, { branch: terminalBranch, to: "integrated", actor: "peers-test" });
    await transitionLifecycle(ambientIo, common, { branch: activeBranch, to: "active", actor: "peers-test" });
    const corruptLifecycle = lifecyclePath(common, corruptBranch);
    await mkdir(dirname(corruptLifecycle), { recursive: true });
    await writeFile(corruptLifecycle, "{not json");

    const data = await runPeers(root);
    const byBranch = new Map(data.flowSessions.map((session) => [session.branch, session]));

    expect(byBranch.get(missingBranch)).toMatchObject({
      registered: true,
      branchExists: true,
      worktree: missingPath,
      worktreeExists: false,
      lifecycleState: "active",
      lifecycleTerminal: false,
      lifecycleMigrated: false,
      held: false,
      vanished: true,
      missing: false,
    });
    expect(byBranch.get(heldBranch)).toMatchObject({
      registered: true,
      branchExists: true,
      worktree: null,
      worktreeExists: false,
      lifecycleState: "active",
      lifecycleTerminal: false,
      lifecycleMigrated: false,
      held: true,
      vanished: false,
      missing: false,
    });
    expect(byBranch.get(terminalBranch)).toMatchObject({
      registered: true,
      branchExists: true,
      worktree: terminalWorktree,
      worktreeExists: true,
      lifecycleState: "integrated",
      lifecycleTerminal: true,
      lifecycleMigrated: true,
    });
    expect(byBranch.get(strayBranch)).toMatchObject({
      registered: false,
      branchExists: true,
      worktree: strayWorktree,
      worktreeExists: true,
      lifecycleState: null,
      lifecycleTerminal: null,
      lifecycleMigrated: null,
      unregistered: true,
    });
    expect(byBranch.get(goneBranch)).toMatchObject({
      registered: true,
      branchExists: false,
      worktree: gonePath,
      worktreeExists: false,
      lifecycleState: "active",
      lifecycleTerminal: false,
      lifecycleMigrated: false,
      vanished: true,
      missing: true,
    });
    expect(byBranch.get(activeBranch)).toMatchObject({
      registered: true,
      branchExists: true,
      worktree: activeWorktree,
      worktreeExists: true,
      lifecycleState: "active",
      lifecycleTerminal: false,
      lifecycleMigrated: true,
    });
    expect(byBranch.get(corruptBranch)).toMatchObject({
      registered: true,
      branchExists: true,
      worktree: corruptWorktree,
      worktreeExists: true,
      lifecycleState: null,
      lifecycleTerminal: null,
      lifecycleMigrated: null,
    });
    expect(byBranch.get(registryOnlyBranch)).toMatchObject({
      registered: true,
      branchExists: true,
      worktree: registryOnlyPath,
      worktreeExists: true,
      lifecycleState: "active",
      lifecycleTerminal: false,
      lifecycleMigrated: false,
    });

    const registryOnly = data.worktrees.find((worktree) => worktree.path === registryOnlyPath);
    expect(registryOnly).toMatchObject({
      branch: null,
      primary: false,
      gitRegistered: false,
      exists: true,
      flowBranch: null,
      registryEntryBranch: registryOnlyBranch,
      missionScan: "ok",
      missions: [],
    });

    const codes = data.degradations.map((item) => `${item.code}:${item.branch ?? ""}`);
    expect(codes).toContain(`PEERS-WORKTREE-MISSING:${missingBranch}`);
    expect(codes).toContain(`PEERS-LIFECYCLE-TERMINAL-REGISTERED:${terminalBranch}`);
    expect(codes).toContain(`PEERS-REGISTRY-UNREGISTERED-BRANCH:${strayBranch}`);
    expect(codes).toContain(`PEERS-LIFECYCLE-ABSENT-UNREGISTERED:${strayBranch}`);
    expect(codes).toContain(`PEERS-WORKTREE-UNREGISTERED:${strayBranch}`);
    expect(codes).toContain(`PEERS-REGISTRY-BRANCH-MISSING:${goneBranch}`);
    expect(codes).toContain(`PEERS-WORKTREE-MISSING:${goneBranch}`);
    expect(codes).toContain(`PEERS-LIFECYCLE-UNREADABLE:${corruptBranch}`);
    expect(codes).toContain(`PEERS-WORKTREE-REGISTRY-ONLY:${registryOnlyBranch}`);
    expect(codes.some((code) => code.endsWith(`:${heldBranch}`))).toBe(false);
    expect(codes.some((code) => code.endsWith(`:${activeBranch}`))).toBe(false);
  }, 90_000);

  it("represents unprovable worktree existence as explicit degradation", async () => {
    const root = await repo();
    const sha = await headSha(root);
    const branch = "auto/session-261229-12-unknown";
    const created = await gitExec(root, ["branch", branch]);
    expect(created.exitCode, created.stderr).toBe(0);
    const protectedDir = `${root}-protected`;
    const hiddenWorktree = join(protectedDir, "child");
    dirs.push(protectedDir);
    await mkdir(hiddenWorktree, { recursive: true });
    await writeRegistry(root, [registryEntry(branch, hiddenWorktree, sha)]);

    await chmod(protectedDir, 0o000);
    let data: PeersReport;
    try {
      data = await runPeers(root);
    } finally {
      await chmod(protectedDir, 0o700);
    }

    const session = data.flowSessions.find((item) => item.branch === branch);
    expect(session?.worktree).toBe(hiddenWorktree);
    expect(session?.worktreeExists).toBe(false);
    const worktree = data.worktrees.find((item) => item.path === hiddenWorktree);
    expect(worktree?.exists).toBe(false);
    expect(worktree?.missionScan).toBe("failed");
    const matching = data.degradations.filter((item) => item.code === "PEERS-WORKTREE-EXISTS-UNKNOWN" && item.path === hiddenWorktree);
    expect(matching.length).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it("keeps mission scan successful while preserving unreadable and inconsistent manifests", async () => {
    const root = await repo();
    const sha = await headSha(root);
    const branch = "auto/session-261229-06-missions";
    const linked = await addFlowWorktree(root, branch, "missions");
    await writeRegistry(root, [registryEntry(branch, linked, sha)]);
    await writeMission(linked, "dir-match", "missionId: dir-match\nstate: closed\n");
    await writeMission(linked, "dir-mismatch", "missionId: other-id\nstate: open\n");
    await writeMission(linked, "dir-bad", "unclosed: [\n");

    const data = await runPeers(root);
    const worktree = data.worktrees.find((item) => item.path === linked);
    expect(worktree?.missionScan).toBe("ok");
    expect(worktree?.missions).toHaveLength(3);
    expect(worktree?.missions.find((mission) => mission.directoryId === "dir-mismatch")).toMatchObject({
      manifestId: "other-id",
      readable: true,
      state: "open",
    });
    expect(worktree?.missions.find((mission) => mission.directoryId === "dir-bad")).toMatchObject({
      manifestId: null,
      readable: false,
      state: null,
    });
    const codes = data.degradations.map((item) => item.code);
    expect(codes).toContain("PEERS-MISSION-INCONSISTENT");
    expect(codes).toContain("PEERS-MISSION-UNREADABLE");
  }, 60_000);

  it("reports malformed registry, lock, and claim inputs as degradations instead of proven-empty state", async () => {
    const root = await repo();
    const orphanBranch = "auto/session-261229-13-corrupt";
    const created = await gitExec(root, ["branch", orphanBranch]);
    expect(created.exitCode, created.stderr).toBe(0);
    const common = await commonGitDir(ambientIo, root);
    const ops = join(common, "forge", "ops");
    await mkdir(ops, { recursive: true });
    await writeFile(registryPath(common), "schema: forge/flow-registry@1\nbranches: [{ name: 7 }]\n");
    await writeFile(join(common, INTEGRATE_LOCK_RELATIVE_PATH), "{not json");
    await writeFile(join(ops, "bad.yaml"), "schema: wrong\n");

    const data = await runPeers(root);
    expect(data.flowSessions).toHaveLength(1);
    expect(data.flowSessions[0]).toMatchObject({
      branch: orphanBranch,
      registered: false,
      lifecycleState: null,
      lifecycleTerminal: null,
      lifecycleMigrated: null,
      unregistered: false,
    });
    expect(data.integrateLock).toBeNull();
    expect(data.liveOpClaims).toEqual([]);
    expect(data.degradations.map((item) => item.surface)).toEqual(
      expect.arrayContaining(["registry", "lock", "op-claims", "lifecycle"]),
    );
    const codes = data.degradations.map((item) => item.code);
    expect(codes).toContain("PEERS-REGISTRY-UNREADABLE");
    expect(codes).toContain("PEERS-LIFECYCLE-LINEAGE-UNKNOWN");
    expect(codes).not.toContain("PEERS-REGISTRY-UNREGISTERED-BRANCH");
    expect(data.degradations.length).toBeGreaterThanOrEqual(4);
  }, 60_000);

  it("does not mutate registry, locks, claims, missions, refs, or worktrees", async () => {
    const root = await repo();
    const sha = await headSha(root);
    const branch = "auto/session-261229-07-readonly";
    const linked = await addFlowWorktree(root, branch, "readonly");
    await writeRegistry(root, [registryEntry(branch, linked, sha)]);
    const common = await commonGitDir(ambientIo, root);
    const ops = join(common, "forge", "ops");
    await mkdir(ops, { recursive: true });
    const registryFile = registryPath(common);
    const lockFile = join(common, INTEGRATE_LOCK_RELATIVE_PATH);
    const claimFile = join(ops, "malformed.yaml");
    const missionFile = await writeMission(linked, "mission-readonly", "missionId: mission-readonly\nstate: open\n");
    await writeFile(lockFile, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    await writeFile(claimFile, "schema: malformed\n");

    const before = {
      registry: await readFile(registryFile, "utf8"),
      lock: await readFile(lockFile, "utf8"),
      claim: await readFile(claimFile, "utf8"),
      mission: await readFile(missionFile, "utf8"),
      refs: (await gitExec(root, ["for-each-ref", "--format=%(refname) %(objectname)"])).stdout,
      worktrees: (await gitExec(root, ["worktree", "list", "--porcelain"])).stdout,
      primaryStatus: (await gitExec(root, ["status", "--porcelain", "-uall"])).stdout,
      linkedStatus: (await gitExec(linked, ["status", "--porcelain", "-uall"])).stdout,
    };

    const data = await runPeers(root);
    expect(data.schema).toBe("forge/peers@2");
    expect(await readFile(registryFile, "utf8")).toBe(before.registry);
    expect(await readFile(lockFile, "utf8")).toBe(before.lock);
    expect(await readFile(claimFile, "utf8")).toBe(before.claim);
    expect(await readFile(missionFile, "utf8")).toBe(before.mission);
    expect((await gitExec(root, ["for-each-ref", "--format=%(refname) %(objectname)"])).stdout).toBe(before.refs);
    expect((await gitExec(root, ["worktree", "list", "--porcelain"])).stdout).toBe(before.worktrees);
    expect((await gitExec(root, ["status", "--porcelain", "-uall"])).stdout).toBe(before.primaryStatus);
    expect((await gitExec(linked, ["status", "--porcelain", "-uall"])).stdout).toBe(before.linkedStatus);
  }, 60_000);
});
