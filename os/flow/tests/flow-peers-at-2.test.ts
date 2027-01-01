/*
<MODULE_CONTRACT>
<purpose>RFC-0110 portable contract probes for forge/peers@2 schema literals and mission-manifest fact parsing.</purpose>
<non-goals>
  <item>No git/worktree integration coverage — posix probes own live repository topology.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0110: expose the mutation-occupancy census through forge/peers@2</item>
</CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";

import {
  parsePeersMissionManifest,
  PEERS_SCHEMA,
  type PeersReport,
} from "../handlers/flow-peers.ts";

describe("RFC-0110 forge/peers@2 portable contract", () => {
  it("pins the exact schema literal and top-level report fields", () => {
    expect(PEERS_SCHEMA).toBe("forge/peers@2");
    const minimal: PeersReport = {
      schema: PEERS_SCHEMA,
      generatedAt: "2027-01-01T00:00:00.000Z",
      target: { repoRoot: "/repo", primaryRoot: "/repo", commonGitDir: "/repo/.git" },
      primary: { path: "/repo", branch: "develop", dirty: { state: "clean", entries: 0 } },
      integrateLock: null,
      liveOpClaims: [],
      flowSessions: [],
      worktrees: [],
      degradations: [],
    };
    expect(Object.keys(minimal)).toEqual([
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
  });

  it("preserves directory identity, manifest identity, and open state as separate facts", () => {
    const parsed = parsePeersMissionManifest(
      "missionId: mission-alpha\nstate: open\n",
      "mission-alpha",
      "/repo/missions/mission-alpha/mission.yaml",
    );
    expect(parsed.problems).toEqual([]);
    expect(parsed.mission).toEqual({
      directoryId: "mission-alpha",
      manifestId: "mission-alpha",
      manifestPath: "/repo/missions/mission-alpha/mission.yaml",
      readable: true,
      state: "open",
    });
  });

  it("preserves a readable manifest id mismatch as both fact and inconsistency", () => {
    const parsed = parsePeersMissionManifest(
      "missionId: declared-id\nstate: open\n",
      "directory-id",
      "/repo/missions/directory-id/mission.yaml",
    );
    expect(parsed.mission.readable).toBe(true);
    expect(parsed.mission.manifestId).toBe("declared-id");
    expect(parsed.mission.directoryId).toBe("directory-id");
    expect(parsed.problems).toHaveLength(1);
    expect(parsed.problems[0]).toContain("differs");
  });

  it("never coerces malformed or non-mapping manifests to closed", () => {
    for (const raw of ["unclosed: [", "plain scalar\n"]) {
      const parsed = parsePeersMissionManifest(raw, "mission-x", "/repo/missions/mission-x/mission.yaml");
      expect(parsed.mission.readable).toBe(false);
      expect(parsed.mission.state).toBeNull();
      expect(parsed.mission.manifestId).toBeNull();
      expect(parsed.problems.length).toBeGreaterThan(0);
    }
  });

  it("preserves a missing manifest id as null without inventing directory identity", () => {
    const parsed = parsePeersMissionManifest(
      "state: closed\n",
      "mission-beta",
      "/repo/missions/mission-beta/mission.yaml",
    );
    expect(parsed.mission.readable).toBe(true);
    expect(parsed.mission.manifestId).toBeNull();
    expect(parsed.mission.state).toBe("closed");
    expect(parsed.problems).toEqual([]);
  });
});
