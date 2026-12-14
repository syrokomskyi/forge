/*
<MODULE_CONTRACT>
<purpose>RFC-0076 integration-time authority binding for authoring-runtime repositories: resolve the immutable base seed, classify the branch delta, produce additive authority evidence, and expose the explicit hook environment contract. Candidate runtime output is never verdict authority.</purpose>
<non-goals>
  <item>No authority-cache construction internals and no wave-2 independent-review evaluation.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0076: initial integration authority binding and hook seed environment contract</item>
</CHANGE_SUMMARY>
*/

import type { Diagnostic, WorkspaceIO } from "../../src/types.ts";
import { parseAuthoritySurfaceManifest, classifySessionLane, sha256Text } from "./authority-surfaces.ts";
import {
  BaseAuthorityError,
  createBaseAuthorityGitPort,
  readCommittedFileBytes,
  resolveBaseAuthority,
  type BaseAuthorityResolution,
} from "./base-authority.ts";
import { gitEvidence } from "./git.ts";
import { detectAuthoringRuntime } from "./session-topology.ts";
import type { SessionLane } from "./session-lanes.ts";

export interface IntegrationAuthorityEvidence {
  lane: SessionLane;
  /** Internal release automation subject — present only for the machine-generated flow.cut branch. */
  automation?: "flow.cut-release";
  candidateSha: string;
  authorityBaseSha: string;
  authorityBuildHash: string;
  authorityManifestSha256: string;
  authorityCacheKey: string;
  authorityCliPath: string;
  candidateChecksRole: "supplemental-evidence";
  verdictAuthority: "base-built-trusted-seed";
}

export interface IntegrationAuthorityBinding {
  evidence: IntegrationAuthorityEvidence;
  hookEnv: Record<string, string>;
  correctnessCliPath: string;
}

export type IntegrationAuthorityResult =
  | { kind: "inactive" }
  | { kind: "ready"; binding: IntegrationAuthorityBinding; resolution: BaseAuthorityResolution }
  | { kind: "refusal"; diagnostic: Diagnostic };

export type IntegrationAuthorityResolver = (
  io: WorkspaceIO,
  opts: { repoRoot: string; baseSha: string },
) => Promise<BaseAuthorityResolution>;

async function changedPaths(primary: string, baseSha: string, candidateSha: string): Promise<string[] | null> {
  const diff = await gitEvidence(primary, [
    "diff",
    "--name-only",
    "--diff-filter=ACMRDT",
    `${baseSha}..${candidateSha}`,
  ]);
  if (diff.exitCode !== 0) return null;
  return diff.stdout.split("\n").map((line) => line.trim()).filter((line) => line.length > 0).sort();
}

function refusal(ruleId: string, message: string, fixHint: string): IntegrationAuthorityResult {
  return { kind: "refusal", diagnostic: { ruleId, severity: "error", message, fixHint } };
}

/**
 * Resolve binding-time authority for one integration attempt. The classifier
 * reads the authority-surface manifest from the immutable base commit. Wave 1
 * admits only the ordinary lane; authority-transition requires the wave-2
 * hardened independent-review evidence path and therefore refuses here rather
 * than silently inheriting ordinary scrutiny.
 */
export async function resolveIntegrationAuthority(
  io: WorkspaceIO,
  opts: {
    primary: string;
    baseSha: string;
    candidateSha: string;
    resolver?: IntegrationAuthorityResolver;
    /** Internal flow.cut only: the candidate is the machine-generated release commit, not an authoring-session delta. */
    releaseAutomation?: "flow.cut";
  },
): Promise<IntegrationAuthorityResult> {
  if (!detectAuthoringRuntime(opts.primary).active) return { kind: "inactive" };
  const git = createBaseAuthorityGitPort(opts.primary);
  const manifestBytes = await readCommittedFileBytes(git, opts.baseSha, "forge/authority-surfaces.yaml");
  if (manifestBytes === null) {
    return refusal(
      "FLOW-AUTH-01",
      `forge/authority-surfaces.yaml is missing or unreadable at integration base ${opts.baseSha}`,
      "restore the committed authority-surface manifest at the integration base before running governed integration",
    );
  }
  let machineLane: SessionLane;
  try {
    const manifest = parseAuthoritySurfaceManifest(manifestBytes.toString("utf8"));
    const paths = await changedPaths(opts.primary, opts.baseSha, opts.candidateSha);
    if (paths === null) {
      return refusal(
        "FLOW-AUTH-02",
        `the session delta ${opts.baseSha}..${opts.candidateSha} could not be read for lane classification`,
        "repair the git object store and re-run flow.integrate; lane ambiguity fails closed",
      );
    }
    machineLane = classifySessionLane(manifest, {
      changedPaths: paths,
      provisional: false,
      manifestSha256: sha256Text(manifestBytes.toString("utf8")),
      baseSha: opts.baseSha,
      candidateSha: opts.candidateSha,
    }).machineLane;
  } catch (error) {
    return refusal(
      "FLOW-AUTH-01",
      `forge/authority-surfaces.yaml at integration base ${opts.baseSha} is malformed: ${error instanceof Error ? error.message : String(error)}`,
      "repair the committed authority-surface manifest before running governed integration",
    );
  }
  if (machineLane !== "ordinary" && opts.releaseAutomation !== "flow.cut") {
    return refusal(
      "FLOW-AUTH-05",
      `session lane is ${machineLane}; wave-1 governed integration admits only the ordinary lane and authority-transition review evidence is not yet implemented`,
      "split ordinary consumer work into a separate session, or wait for the RFC-0076 authority-transition lane before integrating authority-surface changes",
    );
  }

  try {
    const resolver = opts.resolver ?? ((ioArg, resolveOpts) => resolveBaseAuthority(ioArg, resolveOpts));
    const resolution = await resolver(io, { repoRoot: opts.primary, baseSha: opts.baseSha });
    const evidence: IntegrationAuthorityEvidence = {
      lane: machineLane,
      ...(opts.releaseAutomation === "flow.cut" ? { automation: "flow.cut-release" as const } : {}),
      candidateSha: opts.candidateSha,
      authorityBaseSha: opts.baseSha,
      authorityBuildHash: resolution.provenance.buildArtifactSha256,
      authorityManifestSha256: resolution.provenance.manifestSha256,
      authorityCacheKey: resolution.cacheKey,
      authorityCliPath: resolution.cliPath,
      candidateChecksRole: "supplemental-evidence",
      verdictAuthority: "base-built-trusted-seed",
    };
    return {
      kind: "ready",
      resolution,
      binding: {
        evidence,
        correctnessCliPath: resolution.cliPath,
        hookEnv: {
          FORGE_AUTHORITY_CLI: resolution.cliPath,
          FORGE_AUTHORITY_BASE_SHA: opts.baseSha,
          FORGE_AUTHORITY_BUILD_HASH: resolution.provenance.buildArtifactSha256,
          FORGE_AUTHORITY_MANIFEST_SHA256: resolution.provenance.manifestSha256,
          FORGE_AUTHORITY_REQUIRED: "1",
        },
      },
    };
  } catch (error) {
    if (error instanceof BaseAuthorityError) {
      return refusal(
        error.code,
        error.message,
        "inspect .git/forge/authority and the reported cache/provenance state; never substitute the candidate runtime as verdict authority",
      );
    }
    return refusal(
      "FLOW-AUTH-02",
      `base authority resolution failed: ${error instanceof Error ? error.message : String(error)}`,
      "inspect the authority-cache construction failure and re-run flow.integrate after repairing it",
    );
  }
}
