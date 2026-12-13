/*
<MODULE_CONTRACT>
<purpose>RFC-0076 flow.open authoring-runtime projection tests: exact activation, provisional ordinary lane, base-commit manifest binding, and additive authority-seed status.</purpose>
<non-goals>
  <item>No integration authority evidence — flow.integrate wiring is covered separately.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0076: initial authoring session open projection tests</item>
</CHANGE_SUMMARY>
*/

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { collectFlowStatus } from "../handlers/flow-status.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
});

async function initAuthoringRepo(): Promise<string> {
  const repo = await initRepo({ branch: "develop", prefix: "authoring-open-" });
  dirs.push(repo);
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
      "    - packages/forge/os/flow/**",
      "commandClasses:",
      "  verdictBearing: []",
      "  governanceOrchestration: []",
      "  ordinary: []",
      "unknownSurfacePolicy: fail-closed",
      "",
    ].join("\n"),
  );
  await gitExec(repo, ["add", "forge.yaml", "forge/authority-surfaces.yaml"]);
  const commit = await gitExec(repo, ["commit", "-m", "authoring topology"]);
  if (commit.exitCode !== 0) throw new Error(commit.stderr);
  return repo;
}

describe("flow.open authoring-runtime projection", () => {
  it("reports a provisional ordinary lane and base-bound authority-seed facts on dry-run open", async () => {
    const repo = await initAuthoringRepo();
    const opened = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "ordinary-work",
      brief: null,
      owner: null,
      dryRun: true,
      now: new Date("2026-12-13T12:00:00.000Z"),
    });

    expect(opened.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(opened.sessionLane).toMatchObject({
      lane: "ordinary",
      machineLane: "ordinary",
      declaredLane: null,
      provisional: true,
    });
    expect(opened.sessionLane?.manifestSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(opened.authoritySeed).toMatchObject({
      status: "not-required-at-open",
      baseSha: opened.baseSha,
      cacheRoot: "forge/authority",
    });
  });

  it("omits the additive projection when the exact authoring-runtime role is absent", async () => {
    const repo = await initRepo({ branch: "develop", prefix: "ordinary-open-" });
    dirs.push(repo);
    const opened = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "ordinary-work",
      brief: null,
      owner: null,
      dryRun: true,
      now: new Date("2026-12-13T12:00:00.000Z"),
    });
    expect(opened.sessionLane).toBeUndefined();
    expect(opened.authoritySeed).toBeUndefined();
  });

  it("projects authoring topology and empty authority cache through flow.status", async () => {
    const repo = await initAuthoringRepo();
    const opened = await openFlowBranch(repo, ambientIo, {
      kind: "session",
      slug: "status-projection",
      brief: null,
      owner: null,
      dryRun: false,
      now: new Date("2026-12-13T12:00:00.000Z"),
    });
    expect(opened.opened).toBe(true);

    const status = await collectFlowStatus(repo, ambientIo);
    expect(status.data.authoringSessionTopology).toMatchObject({
      state: "ordinary-lane-active",
      authorityCache: [],
    });
    expect(status.data.authoringSessionTopology?.sessions).toContainEqual({
      branch: opened.branch,
      lane: "ordinary",
      provisional: false,
    });
  });
});
