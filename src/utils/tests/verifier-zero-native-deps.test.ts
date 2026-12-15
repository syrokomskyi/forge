/*
<MODULE_CONTRACT>
<purpose>
RFC-0079 AC-6: negative certification guard — the Windows verifier port
must remain pure Node/libuv and must not introduce node-gyp or otherwise
compiled runtime dependencies, directly or transitively.
</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0079: initial zero-native-dependency guard.</item>
</CHANGE_SUMMARY>
portability-justification: this file audits package dependency metadata only; its subject is portable and must run identically on every supported host.
*/

// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, test } from "vitest";
import { parse } from "yaml";

const NATIVE_BUILD_MARKERS = [
  "node-gyp",
  "node-pre-gyp",
  "prebuild-install",
  "cmake-js",
  "ffi-napi",
];

type LockDependency = { specifier: string; version: string };
type Lockfile = {
  importers: Record<string, { dependencies?: Record<string, LockDependency> }>;
  packages: Record<
    string,
    {
      requiresBuild?: boolean;
      cpu?: string[];
      os?: string[];
      scripts?: Record<string, string>;
    }
  >;
  snapshots: Record<
    string,
    {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    }
  >;
};

function withoutPeerSuffix(version: string): string {
  const paren = version.indexOf("(");
  return paren === -1 ? version : version.slice(0, paren);
}

describe("win32 verifier zero native dependencies (RFC-0079 AC-6)", () => {
  test("runtime dependency closure carries no native or platform-specific compiled artifact", () => {
    const packageRoot = path.resolve(__dirname, "../../..");
    const repoRoot = path.resolve(packageRoot, "../..");
    const lock = parse(readFileSync(path.join(repoRoot, "pnpm-lock.yaml"), "utf8")) as Lockfile;
    const direct = lock.importers["packages/forge"]?.dependencies ?? {};
    const violations: string[] = [];
    const seen = new Set<string>();
    const visit = (name: string, version: string): void => {
      const snapshotKey = `${name}@${version}`;
      if (seen.has(snapshotKey)) return;
      seen.add(snapshotKey);
      const baseKey = `${name}@${withoutPeerSuffix(version)}`;
      const meta = lock.packages[snapshotKey] ?? lock.packages[baseKey];
      if (meta === undefined) {
        violations.push(`${snapshotKey}: missing lockfile package metadata`);
      } else {
        if (meta.requiresBuild === true) {
          violations.push(`${snapshotKey}: lockfile marks requiresBuild`);
        }
        if ((meta.cpu?.length ?? 0) > 0 || (meta.os?.length ?? 0) > 0) {
          violations.push(`${snapshotKey}: platform-specific binary package metadata`);
        }
        for (const [stage, script] of Object.entries(meta.scripts ?? {})) {
          if (
            ["preinstall", "install", "postinstall"].includes(stage) &&
            NATIVE_BUILD_MARKERS.some((marker) => script.includes(marker))
          ) {
            violations.push(`${snapshotKey}: ${stage} uses compiled-build marker (${script})`);
          }
        }
      }
      const snapshot = lock.snapshots[snapshotKey];
      if (snapshot === undefined) {
        violations.push(`${snapshotKey}: missing lockfile snapshot`);
        return;
      }
      for (const [dep, depVersion] of Object.entries(snapshot.dependencies ?? {})) {
        visit(dep, depVersion);
      }
      for (const [dep, depVersion] of Object.entries(snapshot.optionalDependencies ?? {})) {
        visit(dep, depVersion);
      }
    };
    for (const [name, dep] of Object.entries(direct)) visit(name, dep.version);
    expect(seen.size).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });
});
