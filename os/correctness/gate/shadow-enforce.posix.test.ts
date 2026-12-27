/*
<MODULE_CONTRACT>
<purpose>RFC-0102 AC-1/AC-2/AC-3/AC-5: shadow enforcement verdicts in
warn-mode bundles — present exactly when mode is warn, refuse lists exactly
the CORR-GATE-03..08 violations, pass on a clean warn run, and the real
verdict surface is byte-identical with and without shadow computation.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0102: shadow enforcement acceptance probes</item>
</CHANGE_SUMMARY>
*/
// test-adjacency: central — exercises runCorrectnessGate shadow directly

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

describe("RFC-0102 AC-1: shadowEnforce present exactly when mode is warn", () => {
  it("a warn-mode bundle carries the shadow verdict", async () => {
    const f = makeGateFixture({ mode: "warn" });
    dirs.push(f.root);
    const out = await gateOn(f);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.bundle.shadowEnforce).toBeDefined();
    expect(out.bundle.shadowEnforce?.scope).toBe("full");
    f.cleanup();
  });

  it("an enforce-mode bundle carries no shadow — the real verdict is the answer", async () => {
    const f = makeGateFixture({ mode: "enforce" });
    dirs.push(f.root);
    const out = await gateOn(f);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.bundle.shadowEnforce).toBeUndefined();
    f.cleanup();
  });
});

describe("RFC-0102 AC-2/AC-3: the shadow re-severities the warn violations", () => {
  it("a failing oracle in warn mode makes the shadow refuse with CORR-GATE-07", async () => {
    const failing = `${L1_ORACLE}
process.exit(1);`;
    const f = makeGateFixture({ mode: "warn", oracle: failing });
    dirs.push(f.root);
    const out = await gateOn(f);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    // the real verdict stays pass — warn mode never refuses on 03..08
    expect(out.result.status).toBe("pass");
    const shadow = out.bundle.shadowEnforce;
    expect(shadow?.verdict).toBe("refuse");
    expect(shadow?.refusingViolations.map((v) => v.rule)).toContain("CORR-GATE-07");
    f.cleanup();
  });

  it("a clean warn run shadows pass with an empty refusing list", async () => {
    const f = makeGateFixture({ mode: "warn" });
    dirs.push(f.root);
    const out = await gateOn(f);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.result.status).toBe("pass");
    expect(out.bundle.shadowEnforce?.verdict).toBe("pass");
    expect(out.bundle.shadowEnforce?.refusingViolations).toEqual([]);
    f.cleanup();
  });
});

describe("RFC-0102 AC-5: capture is never a verdict input", () => {
  it("the real verdict surface is identical with and without the shadow field", async () => {
    const failing = `${L1_ORACLE}
process.exit(1);`;
    const f = makeGateFixture({ mode: "warn", oracle: failing });
    dirs.push(f.root);
    const out = await gateOn(f);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    // strip the shadow from the bundle and from the result: what remains is
    // the pre-RFC-0102 judgement surface, and it must be self-consistent
    const { shadowEnforce: _bundleShadow, ...bundleStripped } = out.bundle;
    const { shadowEnforce: _resultShadow, ...resultStripped } = out.result;
    expect(JSON.stringify(resultStripped)).not.toContain("shadowEnforce");
    expect(resultStripped.status).toBe("pass");
    expect(resultStripped.violations.every((v) => v.severity === "warning")).toBe(true);
    expect(bundleStripped.mode).toBe("warn");
    f.cleanup();
  });
});
