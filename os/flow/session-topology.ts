/*
<MODULE_CONTRACT>
<purpose>RFC-0076 authoring-runtime activation detection and additive open/status topology projections. Activation is derived only from the exact forge.yaml sessionTopology.role contract; lane output at open is provisional and never a binding integration classification.</purpose>
<non-goals>
  <item>No integration verdicts, cache construction, or break-glass policy.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0076: initial session-topology activation detection and provisional open projection</item>
</CHANGE_SUMMARY>
*/

import { loadForgeConfig } from "../../src/config/forge-config.ts";
import { sha256Text } from "./authority-surfaces.ts";
import {
  AUTHORITY_CACHE_RELATIVE_PATH,
  createBaseAuthorityGitPort,
  readCommittedFileBytes,
} from "./base-authority.ts";
import type { SessionLane, SessionTopologyState } from "./session-lanes.ts";

export interface AuthoringRuntimeActivation {
  active: boolean;
  role: "authoring-runtime" | null;
  state: SessionTopologyState | null;
  reason: string | null;
}

/** Detect the exact authoring-runtime activation contract. Malformed or
 * schema-incompatible config is not authority evidence and degrades to inactive;
 * governed-repository validation owns the user-facing config error surfaces. */
export function detectAuthoringRuntime(repoRoot: string): AuthoringRuntimeActivation {
  try {
    const config = loadForgeConfig(repoRoot);
    if (config.sessionTopology?.role === "authoring-runtime") {
      return {
        active: true,
        role: "authoring-runtime",
        state: "ordinary-lane-active",
        reason: null,
      };
    }
    return { active: false, role: null, state: null, reason: "sessionTopology.role is not authoring-runtime" };
  } catch (error) {
    return {
      active: false,
      role: null,
      state: null,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface AuthoringSessionOpenProjection {
  sessionLane: {
    lane: SessionLane;
    machineLane: SessionLane;
    declaredLane: SessionLane | null;
    provisional: true;
    manifestSha256: string | null;
  };
  authoritySeed: {
    status: "not-required-at-open" | "manifest-unreadable-at-open";
    baseSha: string;
    cacheRoot: string;
  };
}

/**
 * Additive flow.open projection. Open has no branch delta yet, so ordinary is
 * only the provisional lane floor; final classification is binding-time work
 * over the whole session delta. The manifest hash is read from the immutable
 * base commit, never from the opening checkout's possibly dirty forge.yaml.
 */
export async function authoringSessionOpenProjection(
  repoRoot: string,
  baseSha: string,
): Promise<AuthoringSessionOpenProjection | null> {
  const activation = detectAuthoringRuntime(repoRoot);
  if (!activation.active) return null;
  const git = createBaseAuthorityGitPort(repoRoot);
  const manifest = await readCommittedFileBytes(git, baseSha, "forge/authority-surfaces.yaml");
  return {
    sessionLane: {
      lane: "ordinary",
      machineLane: "ordinary",
      declaredLane: null,
      provisional: true,
      manifestSha256: manifest === null ? null : sha256Text(manifest.toString("utf8")),
    },
    authoritySeed: {
      status: manifest === null ? "manifest-unreadable-at-open" : "not-required-at-open",
      baseSha,
      cacheRoot: AUTHORITY_CACHE_RELATIVE_PATH,
    },
  };
}

