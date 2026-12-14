/*
<MODULE_CONTRACT>
<purpose>RFC-0076 lane-classifier contract tests: authority-surface schema validation, fail-closed unknown command handling, authority-path escalation, declaration escalation-only semantics, and ordinary consumer-command non-escalation.</purpose>
<non-goals>
  <item>No git fixture integration — handlers own delta enumeration; these tests pin the pure classifier contract.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0076: initial authority-surface and lane-classifier tests</item>
</CHANGE_SUMMARY>
*/

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { parseForgeConfigDocument } from "../../../src/config/forge-config.ts";
import {
  AUTHORITY_SURFACES_SCHEMA,
  AuthoritySurfaceManifestError,
  classifySessionLane,
  parseAuthoritySurfaceManifest,
  sha256Text,
} from "../authority-surfaces.ts";

const sha = (seed: string) => seed.padEnd(40, "0").slice(0, 40).replace(/[^0-9a-f]/g, "0");
const baseSha = sha("b");
const candidateSha = sha("c");

function findAuthoritySurfaceManifest(): string | null {
  let dir = fileURLToPath(new URL(".", import.meta.url));
  for (;;) {
    const candidate = path.join(dir, "forge", "authority-surfaces.yaml");
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function fixtureManifestText(): string {
  const manifestPath = findAuthoritySurfaceManifest();
  if (manifestPath !== null) return readFileSync(manifestPath, "utf8");
  // Standalone package extraction has no authoring-repository manifest; the
  // classifier contract still gets a minimal schema-valid fixture there.
  return `schema: forge/authority-surfaces@1
paths:
  authority:
    - forge/authority-surfaces.yaml
commandClasses:
  verdictBearing:
    - correctness.gate
  governanceOrchestration:
    - flow.integrate
  ordinary:
    - env.probe
unknownSurfacePolicy: fail-closed
`;
}

function fixtureManifest() {
  return parseAuthoritySurfaceManifest(fixtureManifestText());
}

function classify(
  input: Omit<
    Parameters<typeof classifySessionLane>[1],
    "provisional" | "manifestSha256" | "baseSha" | "candidateSha"
  >,
) {
  return classifySessionLane(fixtureManifest(), {
    ...input,
    provisional: false,
    manifestSha256: sha256Text(fixtureManifestText()),
    baseSha,
    candidateSha,
  });
}

describe("authority surface manifest", () => {
  it("parses the repository manifest with the RFC-0076 schema marker", () => {
    const manifest = fixtureManifest();
    expect(manifest.schema).toBe(AUTHORITY_SURFACES_SCHEMA);
    expect(manifest.unknownSurfacePolicy).toBe("fail-closed");
    expect(manifest.commandClasses.ordinary).toContain("env.probe");
  });

  it("rejects malformed manifests fail-closed", () => {
    expect(() => parseAuthoritySurfaceManifest("schema: wrong\n")).toThrow(AuthoritySurfaceManifestError);
  });

  it("forge.yaml parses the explicit authoring-runtime activation contract", () => {
    const config = parseForgeConfigDocument(
      `schema: forge/config@1\nproject:\n  name: forge\n  packageManager: pnpm\npaths: {}\nsessionTopology:\n  role: authoring-runtime\n`,
      "forge.yaml fixture",
    );
    expect(config.sessionTopology).toEqual({ role: "authoring-runtime" });
  });
});

describe("classifySessionLane", () => {
  it("AC-4: classifies authority-owned path changes as authority-transition even when declaration requests ordinary", () => {
    const result = classify({
      changedPaths: ["packages/forge/os/flow/handlers/flow-integrate.ts"],
      declaredLane: "ordinary",
    });
    expect(result.machineLane).toBe("authority-transition");
    expect(result.lane).toBe("authority-transition");
    expect(result.reasons.join("\n")).toContain("authority path touched");
  });

  it("AC-9: keeps a change adding only ordinary consumer commands in ordinary lane", () => {
    const result = classify({
      changedPaths: ["packages/forge/os/env/handlers/env-probe.ts", "docs/command-manifest.generated.yaml"],
      addedCommands: ["env.probe", "env.setup"],
    });
    expect(result.machineLane).toBe("ordinary");
    expect(result.lane).toBe("ordinary");
  });

  it("fails closed when an added command is not classified by the base manifest", () => {
    const result = classify({
      changedPaths: ["packages/forge/os/env/handlers/env-new.ts"],
      addedCommands: ["env.new"],
    });
    expect(result.machineLane).toBe("authority-transition");
    expect(result.reasons.join("\n")).toContain("unknown command surface fails closed");
  });

  it("allows an RFC declaration to escalate but never de-escalate", () => {
    const result = classify({
      changedPaths: ["packages/forge/os/env/handlers/env-probe.ts"],
      declaredLane: "authority-transition",
    });
    expect(result.machineLane).toBe("ordinary");
    expect(result.lane).toBe("authority-transition");
  });
});
