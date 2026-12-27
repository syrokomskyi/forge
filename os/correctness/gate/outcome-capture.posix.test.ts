/*
<MODULE_CONTRACT>
<purpose>RFC-0100 AC-1/AC-2/AC-5/AC-7: outcome capture in the correctness
bundle — outcome projected from the runner failureClass, bounded outputTail
exactly on non-pass records, coveredReason first-cause chain, verifierTrailer
on weakening records.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0100: outcome capture acceptance probes</item>
</CHANGE_SUMMARY>
*/
// test-adjacency: central — exercises runCorrectnessGate capture directly

import path from "node:path";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { runCorrectnessGate } from "./run.ts";
import {
  L1_ORACLE,
  MOCK_ORACLE,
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

describe("RFC-0100 AC-1/AC-2: outcome and outputTail on oracle records", () => {
  it("a passing oracle carries outcome pass and no outputTail", async () => {
    const f = makeGateFixture({});
    dirs.push(f.root);
    const out = await gateOn(f);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const rec = out.bundle.entries[0]?.oracles[0];
    expect(rec?.outcome).toBe("pass");
    expect(rec?.outputTail).toBeUndefined();
    f.cleanup();
  });

  it("a failing oracle carries outcome fail and a bounded tail with the full-stream sha256", async () => {
    const marker = "RFC0100-FAILURE-MARKER";
    const failing = `${L1_ORACLE}
console.error(${JSON.stringify(marker)});
process.exit(1);`;
    const f = makeGateFixture({ oracle: failing });
    dirs.push(f.root);
    const out = await gateOn(f);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const rec = out.bundle.entries[0]?.oracles[0];
    expect(rec?.outcome).toBe("fail");
    expect(rec?.exitCode).toBe(1);
    const tail = rec?.outputTail;
    expect(tail).toBeDefined();
    expect(tail?.tail).toContain(marker);
    expect(tail?.truncated).toBe(false);
    // the sha256 binds the tail to the complete stream — for a short stream
    // the hash of the tail text equals the recorded combined hash
    expect(tail?.combinedSha256).toBe(
      createHash("sha256").update(tail?.tail ?? "", "utf8").digest("hex"),
    );
    f.cleanup();
  });

  it("a path-resolved checkRun argv[0] reaches the runner's spawn-refusal path — outcome spawn-error with captured evidence", async () => {
    // The gate reads the FROZEN base checkRun, so the hostile template must
    // be the base value. A whitespace template normalizes to unset before the
    // run guard; the reachable spawn-error path is the CX-126 argv[0] refusal.
    const f = makeGateFixture({ checkRun: "./node {file}", mode: "warn" });
    dirs.push(f.root);
    const out = await gateOn(f);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const rec = out.bundle.entries[0]?.oracles[0];
    expect(rec?.outcome).toBe("spawn-error");
    expect(rec?.outputTail?.tail).toContain("must be a PATH executable");
    f.cleanup();
  });
});

describe("RFC-0100 AC-5: coveredReason first-cause chain", () => {
  it("an entry whose only oracle fails carries coveredReason oracle-failing", async () => {
    const failing = `${L1_ORACLE}
process.exit(1);`;
    const f = makeGateFixture({ oracle: failing });
    dirs.push(f.root);
    const out = await gateOn(f);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const entry = out.bundle.entries[0];
    expect(entry?.covered).toBe(false);
    expect(entry?.coveredReason).toBe("oracle-failing");
    f.cleanup();
  });

  it("an entry whose oracle attests a mock carries coveredReason attestation-mismatch", async () => {
    const f = makeGateFixture({ oracle: MOCK_ORACLE });
    dirs.push(f.root);
    const out = await gateOn(f);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const entry = out.bundle.entries[0];
    expect(entry?.covered).toBe(false);
    expect(entry?.coveredReason).toBe("attestation-mismatch");
    f.cleanup();
  });
});

describe("RFC-0100 AC-7: verifierTrailer on weakening records", () => {
  it("a frozen-file weakening carries verifierTrailer false — recorded means the check failed", async () => {
    const f = makeGateFixture({});
    dirs.push(f.root);
    const out = await gateOn(f);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    // mutate a frozen oracle file without a verifier trailer, re-run
    f.write("test/dispatch.oracle.ts", `${f.read("test/dispatch.oracle.ts")}\n// mutated\n`);
    f.commit("mutate frozen oracle");
    const out2 = await runCorrectnessGate(f.root, {
      base: f.base,
      bundleDir: path.join(f.root, ".bundles"),
    });
    expect(out2.ok).toBe(true);
    if (!out2.ok) return;
    const weakening = out2.bundle.weakenings.find((w) => w.kind === "frozen-file");
    expect(weakening).toBeDefined();
    expect(weakening?.verifierTrailer).toBe(false);
    f.cleanup();
  });
});
