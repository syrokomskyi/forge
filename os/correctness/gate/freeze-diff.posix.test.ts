/*
<MODULE_CONTRACT>
<purpose>Freeze-diff regression tests (RFC-1580 AC-3): deleting a manifest entry present at the base revision is CORR-GATE-02 and refuses in warn mode as well; an isolated weakening session can be accepted.</purpose>
<non-goals>
  <item>Not a contract source of truth — gate/run.ts owns behaviour.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>F-0204: additive invariantsFile-binding adoption lane probes</item>
  <item>RFC-1580: initial suite.</item>
  <item>RFC-1580: correctness.gate and the flow.integrate step

Add os/correctness/gate (frozen set at --base, weakening diff incl. byte changes without verifier trailers and frozen exempt mode, git-derived oracle origin with forge/oracle-review@1 records, argv oracle runner with timeout, schema-hash substrate attestation, anchor events, tier high/formal, forge/correctness-bundle@1), the correctness.gate command, test-side helpers @warpgogol/forge/correctness, bindings.paths.oracleReviewsDir, and flow.integrate spawning the primary install's gate after hooks/integration-gate.sh (FLOW-INT-18, --accept-weakening with an X-Correctness-Weakening trailer commit). Flow and system test primaries get a stand-in forge binary; integration warnings now survive the cleanup report.</item>
  <item>RFC-1580: close review REVIEW-CODE-2026-11-13-04 findings

F1 bootstrap degrade only on an exact unknown-command stderr line with no JSON; F2 review records count only from a verifier-trailer commit naming them; F3 any frozen substrate change or dropped capture is a weakening, declared L3 needs loaded captures; F4 requirement origin needs acceptance before --base; F5 anchor events only for L2+ runs; F6 proof oracles via proof.check only, non-self; F7 bundle naming; F8/F9 limitations; F10 every anchor copy; F11 base entry refs; F12 unreadable base manifest refuses; F13 dirty worktree warning; F14 source/statement diffs; F15 process-group kill; F16 run root cleanup; F20 review dir stripped, blob hashes. Regression tests for spoofing, plain-commit review, L3, requirement origin, rewording, timeout, formal tier, rebind, real-gate pass, accept-weakening. DEV-1..DEV-6 recorded in the RFC.</item>
</CHANGE_SUMMARY>
*/

import { afterEach, describe, expect, it } from "vitest";

import { runCorrectnessGate } from "./run.ts";
import {
  L1_ORACLE,
  MOCK_ORACLE,
  ORACLE_PATH,
  lifecycleOracle,
  makeGateFixture,
  manifestYaml,
  reviewYaml,
  type GateFixture,
} from "./tests/gate-fixture.ts";

const fixtures: GateFixture[] = [];
afterEach(() => fixtures.splice(0).forEach((f) => f.cleanup()));
const fx = (o: Parameters<typeof makeGateFixture>[0] = {}) => {
  const f = makeGateFixture(o);
  fixtures.push(f);
  return f;
};
const gate = async (f: GateFixture, acceptWeakening?: string) => {
  const out = await runCorrectnessGate(f.root, {
    base: f.base,
    bundleDir: `${f.root}/.bundles`,
    acceptWeakening,
  });
  if (!out.ok) throw new Error(out.usageError);
  return out.result;
};
const rules = (r: { violations: { rule: string }[] }) => r.violations.map((v) => v.rule);
void [L1_ORACLE, MOCK_ORACLE, ORACLE_PATH, lifecycleOracle, manifestYaml, reviewYaml];

describe("frozen-set diff", () => {
  it("AC-3: a deleted base entry is CORR-GATE-02 and refuses in warn mode too", async () => {
    const f = fx({ mode: "warn" });
    f.write(
      "docs/correctness.yaml",
      "schema: forge/correctness-manifest@1\nentries: []\nsupport: []\nexemptions: []\n",
    );
    f.commit("drop the entry");
    const r = await gate(f);
    const v = r.violations.find((x) => x.rule === "CORR-GATE-02");
    expect(v?.message, "deleting a frozen entry is a weakening").toMatch(
      /entry CM-dispatch-01 was deleted/,
    );
    expect(v?.severity).toBe("error");
    expect(r.status).toBe("fail");
  });

  it("a lowered substrate, an added unverifiable exemption, and a repointed checkRun are weakenings", async () => {
    const f = fx();
    f.write(
      "docs/correctness.yaml",
      manifestYaml({ substrate: "L1" })
        .replace("substrate: L1", "substrate: L0")
        .replace(
          "exemptions: []",
          'exemptions:\n  - ref: REQ-01\n    kind: unverifiable\n    reason: "nope"',
        ),
    );
    f.write(
      "forge.yaml",
      f.read("forge.yaml").replace('checkRun: "node {file}"', 'checkRun: "true {file}"'),
    );
    f.commit("weaken");
    const msgs = (await gate(f)).violations
      .filter((x) => x.rule === "CORR-GATE-02")
      .map((x) => x.message);
    expect(msgs.some((m) => /substrate changed from L1 to L0/.test(m))).toBe(true);
    expect(msgs.some((m) => /unverifiable exemption added for REQ-01/.test(m))).toBe(true);
    expect(msgs.some((m) => /bindings.commands.checkRun changed/.test(m))).toBe(true);
  });

  it("--accept-weakening passes an isolated weakening session and refuses a mixed one", async () => {
    const f = fx({ mode: "warn" });
    f.write(
      "docs/correctness.yaml",
      "schema: forge/correctness-manifest@1\nentries: []\nsupport: []\nexemptions: []\n",
    );
    f.commit("drop the entry");
    const isolated = await gate(f, "operator: entry retired with REQ-01");
    expect(rules(isolated)).not.toContain("CORR-GATE-02");
    expect(isolated.acceptedWeakening).toBe("operator: entry retired with REQ-01");
    f.write("apps/api/src/other.ts", "export const x = 1;\n");
    f.commit("unrelated change");
    const mixed = await gate(f, "operator: entry retired with REQ-01");
    expect(mixed.violations.find((x) => x.rule === "CORR-GATE-02")?.message).toMatch(
      /mixed-weakening/,
    );
  });
});


describe("F-0204 additive invariantsFile-binding adoption", () => {
  const DNA_FILE = "docs/architecture-dna.md";
  const bindInvariantsFile = (f: GateFixture) => {
    f.write(
      "forge.yaml",
      f.read("forge.yaml").replace(
        "    correctnessManifest: docs/correctness.yaml",
        `    correctnessManifest: docs/correctness.yaml\n    invariantsFile: ${DNA_FILE}`,
      ),
    );
    f.write(DNA_FILE, "# Architecture DNA\n\n## DNA-01 — dispatch moves once\n");
  };

  it("binding an invariants file where the base contour carries no dna entries is strictly additive — no CORR-GATE-02, no acceptance ceremony", async () => {
    const f = fx();
    bindInvariantsFile(f);
    // the wave carries its own content beside the binding — the mixed-weakening
    // trap of the naming incident is exactly what must not reappear.
    f.write("apps/api/src/wave.ts", "export const wave = 1;\n");
    f.commit("adopt the invariant binding alongside wave content");
    const r = await gate(f);
    const msgs = r.violations.filter((x) => x.rule === "CORR-GATE-02").map((x) => x.message);
    expect(msgs.some((m) => /invariantsFile/.test(m)), msgs.join(" | ")).toBe(false);
    // the friction's exact trap: binding plus wave content must need no
    // acceptance ceremony at all — no weakening exists to accept.
    expect(msgs, msgs.join(" | ")).toEqual([]);
  });

  it("the same addition stays a weakening when the base contour carries a dna-sourced entry — the CORR-03 flip risk is real there", async () => {
    const f = fx({
      manifestEntries:
        "  - id: CM-dna-02\n    source: dna\n    ref: DNA-01\n    seam: data\n    anchors: [INV-dispatch-01]\n    oracles:\n      - check: test:test/dispatch.oracle.ts\n        substrate: L1\n",
    });
    bindInvariantsFile(f);
    f.commit("adopt the invariant binding over a dna-carrying contour");
    const r = await gate(f);
    const msgs = r.violations.filter((x) => x.rule === "CORR-GATE-02").map((x) => x.message);
    expect(msgs.some((m) => /bindings\.paths\.invariantsFile added/.test(m)), msgs.join(" | ")).toBe(true);
  });

  it("the lane is key-specific — planting an oracleReviewsDir binding is still a weakening under a dna-free contour", async () => {
    const f = fx();
    f.write(
      "forge.yaml",
      f.read("forge.yaml").replace(
        "    correctnessManifest: docs/correctness.yaml",
        "    correctnessManifest: docs/correctness.yaml\n    oracleReviewsDir: docs/planted-reviews",
      ),
    );
    f.commit("plant a reviews-dir binding");
    const r = await gate(f);
    const msgs = r.violations.filter((x) => x.rule === "CORR-GATE-02").map((x) => x.message);
    expect(msgs.some((m) => /oracleReviewsDir added/.test(m)), msgs.join(" | ")).toBe(true);
  });
});
