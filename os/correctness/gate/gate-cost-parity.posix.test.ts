/*
<MODULE_CONTRACT>
<purpose>RFC-0094 AC-5/AC-6: verdict parity between the deduplicating gate
and the pre-change algorithm (dedupeMemo false) — identical status,
violations, per-entry coverage and unique unreadableReads labels; the bundle
carries the informational cost record.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0094: gate cost parity acceptance probes</item>
</CHANGE_SUMMARY>
*/
// test-adjacency: central — exercises runCorrectnessGate parity surfaces directly

import { rmSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { runCorrectnessGate, type GateOptions } from "./run.ts";
import { makeGateFixture, manifestYaml, type GateFixture } from "./tests/gate-fixture.ts";
import type { CorrectnessBundle } from "./types.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const entryBlock = (id: string) => `  - id: ${id}
    source: req
    ref: REQ-01
    seam: data
    anchors: [INV-dispatch-01]
    oracles:
      - check: test:test/dispatch.oracle.ts
        substrate: L1
`;

function gate(f: GateFixture, opts: Partial<GateOptions>, tag: string) {
  return runCorrectnessGate(f.root, {
    base: f.base,
    bundleDir: path.join(f.root, `.bundles-${tag}`),
    ...opts,
  });
}

/** The parity comparison surface: verdict-relevant content, no timings or cost. */
function surface(bundle: CorrectnessBundle, status: string) {
  return {
    status,
    violations: bundle.violations.map((v) => `${v.severity}:${v.rule}:${v.message}`),
    coverage: bundle.entries.map((e) => ({
      id: e.id,
      covered: e.covered,
      oracles: e.oracles.map((o) => ({
        check: o.check,
        origin: o.origin,
        covers: o.covers,
        exitCode: o.exitCode,
        timedOut: o.timedOut,
        attestationMatches: o.attestation?.matches ?? null,
      })),
    })),
    unreadableLabels: [...new Set(bundle.unreadableReads ?? [])].sort(),
  };
}

describe("RFC-0094 AC-5: verdict parity with the pre-change algorithm", () => {
  it("many entries over one oracle file — identical verdict surface with and without dedupe", async () => {
    const f = makeGateFixture({});
    dirs.push(f.root);
    // A scaled repetition shape: 12 entries referencing one oracle file —
    // the dedupe-visible pattern the dialogue-steward shape is made of.
    const extra = Array.from({ length: 11 }, (_, i) => entryBlock(`CM-rep-${i}`)).join("");
    f.write("docs/correctness.yaml", manifestYaml({}, extra));
    f.commit("entries");
    const fresh = await gate(f, {}, "on");
    const legacy = await gate(f, { dedupeMemo: false }, "off");
    expect(fresh.ok && legacy.ok).toBe(true);
    if (!fresh.ok || !legacy.ok) return;
    expect(fresh.result.status).toBe(legacy.result.status);
    expect(surface(fresh.bundle, fresh.result.status)).toEqual(surface(legacy.bundle, legacy.result.status));
    // And the dedupe is real, not a no-op: fewer runs than references.
    expect(fresh.bundle.cost?.oracleReferences).toBe(12);
    expect(fresh.bundle.cost?.oracleRuns).toBe(1);
    expect(legacy.bundle.cost?.oracleRuns).toBe(12);
    f.cleanup();
  }, 120000);
});

describe("RFC-0094 AC-6: the bundle carries the informational cost record", () => {
  it("cost names oracleReferences, oracleRuns, gitReads, gitReadsMemoised and elapsedMs", async () => {
    const f = makeGateFixture({});
    dirs.push(f.root);
    const out = await gate(f, {}, "cost");
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const cost = out.bundle.cost;
    expect(cost, "cost record present").toBeTruthy();
    expect(typeof cost?.oracleReferences).toBe("number");
    expect(typeof cost?.oracleRuns).toBe("number");
    expect(typeof cost?.gitReads).toBe("number");
    expect(typeof cost?.gitReadsMemoised).toBe("number");
    expect(typeof cost?.elapsedMs).toBe("number");
    // On a reviewed single-entry fixture the origin reads repeat across the
    // entry's own derivation — memoised hits are served.
    expect(cost?.gitReadsMemoised ?? 0).toBeGreaterThan(0);
    f.cleanup();
  });
});
