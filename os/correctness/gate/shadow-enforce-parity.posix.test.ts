/*
<MODULE_CONTRACT>
<purpose>RFC-0102 AC-4: shadow parity — for identical judgement inputs, the
warn-mode shadow verdict equals the real enforce-mode verdict, including the
RFC-0094 dedupe shapes where one shared failing run serves multiple
references with divergent per-entry judgements.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0102: shadow parity probes</item>
</CHANGE_SUMMARY>
*/
// test-adjacency: central — exercises runCorrectnessGate parity directly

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

const secondEntry = (id: string, seam: string, substrate: string) => `  - id: ${id}
    source: req
    ref: REQ-01
    seam: ${seam}
    anchors: [INV-dispatch-01]
    oracles:
      - check: test:test/dispatch.oracle.ts
        substrate: ${substrate}
`;

function gateOn(f: GateFixture, extra = "") {
  f.write("docs/correctness.yaml", manifestYaml({}, extra));
  f.commit("entries");
  return runCorrectnessGate(f.root, { base: f.base, bundleDir: path.join(f.root, ".bundles") });
}

/** The enforce-mode refusing rule set, derived from the real enforce verdict. */
function enforceRefusals(status: string, violations: { rule: string; severity: string }[]): string[] {
  if (status !== "fail") return [];
  return [...new Set(violations.filter((v) => v.severity === "error").map((v) => v.rule))];
}

describe("RFC-0102 AC-4: shadow parity with the real enforce verdict", () => {
  it("simple failing-oracle shape: warn shadow refuse set equals the enforce error set", async () => {
    const failing = `${L1_ORACLE}
process.exit(1);`;
    const warnF = makeGateFixture({ mode: "warn", oracle: failing });
    dirs.push(warnF.root);
    const warnOut = await gateOn(warnF);
    const enforceF = makeGateFixture({ mode: "enforce", oracle: failing });
    dirs.push(enforceF.root);
    const enforceOut = await gateOn(enforceF);
    expect(warnOut.ok && enforceOut.ok).toBe(true);
    if (!warnOut.ok || !enforceOut.ok) return;
    const enforceRules = enforceRefusals(enforceOut.result.status, enforceOut.result.violations);
    const shadowRules = [
      ...new Set(warnOut.bundle.shadowEnforce?.refusingViolations.map((v) => v.rule) ?? []),
    ];
    expect(shadowRules.sort()).toEqual(enforceRules.sort());
    expect(warnOut.bundle.shadowEnforce?.verdict).toBe(
      enforceRules.length > 0 ? "refuse" : "pass",
    );
    warnF.cleanup();
    enforceF.cleanup();
  });

  it("dedupe shape: one shared failing run, two entries — the shadow carries the per-entry divergences the enforce verdict carries", async () => {
    const failing = `${L1_ORACLE}
process.exit(1);`;
    const extra = secondEntry("CM-dispatch-02", "data", "L1");
    const warnF = makeGateFixture({ mode: "warn", oracle: failing });
    dirs.push(warnF.root);
    const warnOut = await gateOn(warnF, extra);
    const enforceF = makeGateFixture({ mode: "enforce", oracle: failing });
    dirs.push(enforceF.root);
    const enforceOut = await gateOn(enforceF, extra);
    expect(warnOut.ok && enforceOut.ok).toBe(true);
    if (!warnOut.ok || !enforceOut.ok) return;
    // both references share the one failing run (reusedFrom on the second)
    expect(warnOut.bundle.entries[1]?.oracles[0]?.reusedFrom).toBe("CM-dispatch-01/o0");
    const enforceRules = enforceRefusals(enforceOut.result.status, enforceOut.result.violations);
    const shadowRules = [
      ...new Set(warnOut.bundle.shadowEnforce?.refusingViolations.map((v) => v.rule) ?? []),
    ];
    expect(shadowRules.sort()).toEqual(enforceRules.sort());
    expect(warnOut.bundle.shadowEnforce?.verdict).toBe("refuse");
    warnF.cleanup();
    enforceF.cleanup();
  });

  it("clean shape: warn shadow pass equals the enforce pass", async () => {
    const warnF = makeGateFixture({ mode: "warn" });
    dirs.push(warnF.root);
    const warnOut = await gateOn(warnF);
    const enforceF = makeGateFixture({ mode: "enforce" });
    dirs.push(enforceF.root);
    const enforceOut = await gateOn(enforceF);
    expect(warnOut.ok && enforceOut.ok).toBe(true);
    if (!warnOut.ok || !enforceOut.ok) return;
    expect(enforceOut.result.status).toBe("pass");
    expect(warnOut.bundle.shadowEnforce?.verdict).toBe("pass");
    expect(warnOut.bundle.shadowEnforce?.refusingViolations).toEqual([]);
    warnF.cleanup();
    enforceF.cleanup();
  });
});
