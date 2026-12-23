/*
<MODULE_CONTRACT>
<purpose>RFC-0093 AC-5..AC-7: gate budget semantics — the derived whole-gate
budget shape, CORR-02 refusal of an out-of-range committed gateTimeoutMs, and
the CORR-GATE-02 neutrality of a gateTimeoutMs-only session change.</purpose>
<non-goals>
  <item>Not a contract source of truth — workspace.ts/frozen.ts/correctness-step.ts own behaviour.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0093: initial suite — AC-5/AC-6/AC-7 budget probes.</item>
</CHANGE_SUMMARY>
*/

import { afterEach, describe, expect, it } from "vitest";

import { integrateGateBudgetMs } from "../../flow/correctness-step.ts";
import { runCorrectnessGate } from "./run.ts";
import { makeGateFixture, type GateFixture } from "./tests/gate-fixture.ts";

const fixtures: GateFixture[] = [];
afterEach(() => fixtures.splice(0).forEach((f) => f.cleanup()));
const fx = (o: Parameters<typeof makeGateFixture>[0]) => {
  const f = makeGateFixture(o);
  fixtures.push(f);
  return f;
};
const gate = async (f: GateFixture) => {
  const out = await runCorrectnessGate(f.root, { base: f.base, bundleDir: `${f.root}/.bundles` });
  if (!out.ok) throw new Error(out.usageError);
  return out.result;
};

describe("gate budget (RFC-0093)", () => {
  it("AC-5: undeclared gateTimeoutMs derives max(600000, oracleTimeoutMs + 120000) from committed bytes", async () => {
    const f = fx({});
    expect(await integrateGateBudgetMs(f.root)).toBe(600_000);
    f.write("forge.yaml", f.read("forge.yaml") + "  oracleTimeoutMs: 900000\n");
    f.commit("session: oracle timeout");
    expect(await integrateGateBudgetMs(f.root)).toBe(900_000 + 120_000);
    // CX-39/CX-48 normalization: a sub-millisecond oracle knob falls to the 300s default.
    f.write("forge.yaml", f.read("forge.yaml").replace("oracleTimeoutMs: 900000", "oracleTimeoutMs: 0.5"));
    f.commit("session: degenerate oracle timeout");
    expect(await integrateGateBudgetMs(f.root)).toBe(600_000);
  }, 30_000);

  it("AC-5b: a declared in-range gateTimeoutMs wins over the derivation", async () => {
    const f = fx({ forgeYamlAppend: "  gateTimeoutMs: 120000\n" });
    expect(await integrateGateBudgetMs(f.root)).toBe(120_000);
  }, 30_000);

  it("AC-6: an out-of-range committed gateTimeoutMs refuses as CORR-02", async () => {
    const f = fx({ forgeYamlAppend: "  gateTimeoutMs: 30000\n" });
    const r = await gate(f);
    // The gate composes committed-side manifest-validation violations into
    // CORR-GATE-01 entries naming the inner rule — the refusal is the
    // CORR-02 invalid-value verdict at the committed side.
    const violation = (r.violations ?? []).find(
      (v) =>
        v.severity === "error" &&
        v.message.includes("CORR-02") &&
        v.message.includes("gateTimeoutMs"),
    );
    expect(violation, JSON.stringify(r.violations?.slice(0, 4))).toBeDefined();
    expect(r.status).toBe("fail");
  }, 60_000);

  it("AC-7: a session changing only correctness.gateTimeoutMs reports no CORR-GATE-02 weakening", async () => {
    const f = fx({});
    f.write("forge.yaml", f.read("forge.yaml") + "  gateTimeoutMs: 480000\n");
    f.commit("session: gate timeout only");
    const r = await gate(f);
    const weakening = (r.violations ?? []).find(
      (v) => v.rule === "CORR-GATE-02" && v.message.includes("correctness"),
    );
    expect(weakening, JSON.stringify(r.violations?.slice(0, 6))).toBeUndefined();
    expect(r.status).toBe("pass");
  }, 60_000);

  // REVIEW-CODE-2026-12-23-RFC-0093-R1 finding 1: the no-policy case above is
  // vacuous for the carve — without a declared policy surface the weakening
  // diff returns early and frozen.ts never runs the contour comparison. This
  // case declares `policy:` so the key-comparison loop actually judges the
  // correctness key, proving the carve itself produces the neutrality.
  it("AC-7b: with a declared policy surface, a gateTimeoutMs-only session still reports no policy-key weakening for correctness", async () => {
    const f = fx({ forgeYamlAppend: "policy:\n  mutable: []\n" });
    // The leaf must land inside the correctness: block — appending at EOF
    // would nest it under the trailing policy: map instead (delta-review
    // catch), leaving the carve unexercised and firing a policy-decl diff.
    f.write(
      "forge.yaml",
      f.read("forge.yaml").replace("tier: standard", "tier: standard\n  gateTimeoutMs: 480000"),
    );
    f.commit("session: gate timeout only");
    const r = await gate(f);
    // Assert on the whole CORR-GATE-02 class, not a message filter — a filter
    // is what masked the policy-decl weakening in the first draft.
    const weakenings = (r.violations ?? []).filter((v) => v.rule === "CORR-GATE-02");
    expect(weakenings, JSON.stringify(r.violations?.slice(0, 8))).toEqual([]);
    expect(r.status).toBe("pass");
    // Control: the same session additionally flipping mode MUST be judged — the
    // carve neutralizes only the gateTimeoutMs leaf, never enforcement knobs.
    const g = fx({ forgeYamlAppend: "policy:\n  mutable: []\n" });
    g.write(
      "forge.yaml",
      g
        .read("forge.yaml")
        .replace("mode: enforce", "mode: warn")
        .replace("tier: standard", "tier: standard\n  gateTimeoutMs: 480000"),
    );
    g.commit("session: mode flip plus gate timeout");
    const rg = await gate(g);
    const judged = (rg.violations ?? []).find(
      (v) => v.rule === "CORR-GATE-02" && v.message.includes("correctness"),
    );
    expect(judged, "mode flip must still judge as a contour weakening").toBeDefined();
  }, 90_000);
});
