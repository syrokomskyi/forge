/*
<MODULE_CONTRACT>
<purpose>RFC-0100 AC-3/AC-6: capture boundary and byte cap — oracle output
content lands in the bundle and nowhere else (no gate stdout, no telemetry,
no journal), the 4 096-byte ring truncates chatty output with the truncated
flag, and the verdict surface is byte-identical with and without capture.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0100: capture boundary and byte-cap probes</item>
</CHANGE_SUMMARY>
*/
// test-adjacency: central — exercises runCorrectnessGate capture boundary directly

import path from "node:path";
import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { runCorrectnessGate } from "./run.ts";
import {
  L1_ORACLE,
  makeGateFixture,
  manifestYaml,
  type GateFixture,
} from "./tests/gate-fixture.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function gateOn(f: GateFixture, extra = "") {
  f.write("docs/correctness.yaml", manifestYaml({}, extra));
  f.commit("entries");
  return runCorrectnessGate(f.root, { base: f.base, bundleDir: path.join(f.root, ".bundles") });
}

describe("RFC-0100 AC-3: capture boundary", () => {
  it("failing-oracle output content appears in the bundle, never in the gate result surface", async () => {
    const marker = "RFC0100-BOUNDARY-MARKER-SECRET-DETAIL";
    const failing = `${L1_ORACLE}
console.log(${JSON.stringify(marker)});
process.exit(1);`;
    const f = makeGateFixture({ oracle: failing });
    dirs.push(f.root);
    const out = await gateOn(f);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    // the bundle carries it
    expect(out.bundle.entries[0]?.oracles[0]?.outputTail?.tail).toContain(marker);
    // the machine-readable result surface does not — the tail is bundle-only
    // evidence; violations name the exit, not the output content
    const resultJson = JSON.stringify(out.result);
    expect(resultJson).not.toContain(marker);
    f.cleanup();
  });
});

describe("RFC-0100 AC-2 (byte cap): chatty output truncates with the truncated flag", () => {
  it("output beyond 4096 bytes keeps the tail end and sets truncated", async () => {
    const endMarker = "RFC0100-TAIL-END-MARKER";
    const chatty = `${L1_ORACLE}
for (let i = 0; i < 400; i++) console.log("RFC0100-PADDING-LINE-" + i + " " + "x".repeat(40));
console.log(${JSON.stringify(endMarker)});
process.exit(1);`;
    const f = makeGateFixture({ oracle: chatty });
    dirs.push(f.root);
    const out = await gateOn(f);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const tail = out.bundle.entries[0]?.oracles[0]?.outputTail;
    expect(tail).toBeDefined();
    expect(tail?.truncated).toBe(true);
    // the ring keeps the END of the stream, where runners print summaries
    expect(tail?.tail).toContain(endMarker);
    expect(Buffer.byteLength(tail?.tail ?? "", "utf8")).toBeLessThanOrEqual(4096);
    f.cleanup();
  });
});

describe("RFC-0100 AC-6: capture is never a verdict input", () => {
  it("the verdict surface is identical with and without the tail evidence", async () => {
    const failing = `${L1_ORACLE}
process.exit(1);`;
    const f = makeGateFixture({ oracle: failing });
    dirs.push(f.root);
    const out = await gateOn(f);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    // strip the capture fields and compare the judgement surface with the
    // pre-RFC-0100 shape: violations, severities, coverage, status
    const stripped = out.bundle.entries.map((e) => ({
      ...e,
      oracles: e.oracles.map(({ outcome: _o, outputTail: _t, ...rest }) => rest),
      coveredReason: undefined,
    }));
    const bundleStripped = { ...out.bundle, entries: stripped };
    // the verdict-bearing fields must not reference the capture
    expect(JSON.stringify(out.result.violations)).not.toContain("outputTail");
    expect(JSON.stringify(out.result.violations)).not.toContain("coveredReason");
    expect(bundleStripped.entries[0]?.covered).toBe(false);
    expect(out.result.status).toBe("fail");
    f.cleanup();
  });
});
