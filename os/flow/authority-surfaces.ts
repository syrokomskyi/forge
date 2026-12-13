/*
<MODULE_CONTRACT>
<purpose>Authority-surface manifest schema and pure classification helpers for RFC-0076. The manifest is read from the integration base, never from candidate content, and unknown authority-sensitive surfaces fail closed.</purpose>
<non-goals>
  <item>No cache construction, hook execution, or integration orchestration.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0076: initial authority-surface schema and lane classifier primitives</item>
</CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";

import picomatch from "picomatch";
import { parse as yamlParse } from "yaml";
import { z } from "zod";

import { effectiveSessionLane, type SessionLane, type SessionLaneClassification } from "./session-lanes.ts";

export const AUTHORITY_SURFACES_PATH = "forge/authority-surfaces.yaml";
export const AUTHORITY_SURFACES_SCHEMA = "forge/authority-surfaces@1";

const stringList = z.array(z.string().min(1));

export const authoritySurfaceManifestSchema = z
  .object({
    schema: z.literal(AUTHORITY_SURFACES_SCHEMA),
    paths: z
      .object({
        authority: stringList.min(1),
      })
      .strict(),
    commandClasses: z
      .object({
        verdictBearing: stringList,
        governanceOrchestration: stringList,
        ordinary: stringList,
      })
      .strict(),
    unknownSurfacePolicy: z.literal("fail-closed"),
  })
  .strict();

export type AuthoritySurfaceManifest = z.infer<typeof authoritySurfaceManifestSchema>;
export type AuthorityCommandClass = "verdictBearing" | "governanceOrchestration" | "ordinary";

export class AuthoritySurfaceManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthoritySurfaceManifestError";
  }
}

export function sha256Text(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function parseAuthoritySurfaceManifest(raw: string, source = AUTHORITY_SURFACES_PATH): AuthoritySurfaceManifest {
  let parsedYaml: unknown;
  try {
    parsedYaml = yamlParse(raw);
  } catch (error) {
    throw new AuthoritySurfaceManifestError(
      `${source} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const parsed = authoritySurfaceManifestSchema.safeParse(parsedYaml);
  if (!parsed.success) {
    throw new AuthoritySurfaceManifestError(
      `${source} fails ${AUTHORITY_SURFACES_SCHEMA}: ` +
        parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; "),
    );
  }
  return parsed.data;
}

export function commandClassFor(
  manifest: AuthoritySurfaceManifest,
  command: string,
): AuthorityCommandClass | null {
  if (manifest.commandClasses.verdictBearing.includes(command)) return "verdictBearing";
  if (manifest.commandClasses.governanceOrchestration.includes(command)) return "governanceOrchestration";
  if (manifest.commandClasses.ordinary.includes(command)) return "ordinary";
  return null;
}

function authorityPathMatcher(manifest: AuthoritySurfaceManifest): picomatch.Matcher {
  return picomatch(manifest.paths.authority, { dot: true });
}

export interface ClassifySessionLaneInput {
  changedPaths: readonly string[];
  addedCommands?: readonly string[];
  declaredLane?: SessionLane;
  provisional: boolean;
  manifestSha256: string;
  baseSha: string;
  candidateSha: string;
}

/**
 * Pure lane classifier. Path ownership is the floor; command classes distinguish
 * ordinary consumer commands from verdict-bearing/governance commands; unknown
 * added commands fail closed. Sticky history semantics are enforced by callers
 * passing the whole session delta rather than only the newest commit.
 */
export function classifySessionLane(
  manifest: AuthoritySurfaceManifest,
  input: ClassifySessionLaneInput,
): SessionLaneClassification {
  const isAuthorityPath = authorityPathMatcher(manifest);
  const authorityPaths = input.changedPaths.filter((path) => isAuthorityPath(path));
  const reasons: string[] = [];
  for (const path of authorityPaths.slice(0, 20)) reasons.push(`authority path touched: ${path}`);
  if (authorityPaths.length > 20) reasons.push(`authority paths touched: +${authorityPaths.length - 20} more`);

  let commandEscalation = false;
  for (const command of input.addedCommands ?? []) {
    const cls = commandClassFor(manifest, command);
    if (cls === "verdictBearing" || cls === "governanceOrchestration") {
      commandEscalation = true;
      reasons.push(`${cls} command added or changed: ${command}`);
    } else if (cls === null) {
      commandEscalation = true;
      reasons.push(`unknown command surface fails closed: ${command}`);
    }
  }

  const machineLane: SessionLane = authorityPaths.length > 0 || commandEscalation ? "authority-transition" : "ordinary";
  const lane = effectiveSessionLane(machineLane, input.declaredLane);
  if (input.declaredLane !== undefined && lane === input.declaredLane && lane !== machineLane) {
    reasons.push(`RFC declaration escalates lane to ${input.declaredLane}`);
  }
  if (lane === "ordinary" && (input.addedCommands ?? []).length > 0) {
    reasons.push("added commands are declared ordinary consumer commands");
  }
  return {
    lane,
    machineLane,
    ...(input.declaredLane !== undefined ? { declaredLane: input.declaredLane } : {}),
    provisional: input.provisional,
    reasons,
    manifestSha256: input.manifestSha256,
    baseSha: input.baseSha,
    candidateSha: input.candidateSha,
  };
}
