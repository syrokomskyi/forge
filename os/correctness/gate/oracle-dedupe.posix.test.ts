/*
<MODULE_CONTRACT>
<purpose>RFC-0094 AC-1/AC-2: oracle runs deduplicated by (checkRun, file) —
one process per pair, reusedFrom logical pointer, per-entry judgement still
computed per reference from the shared run directory.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0094: oracle dedupe acceptance probes</item>
</CHANGE_SUMMARY>
*/
// test-adjacency: central — exercises runCorrectnessGate dedupe directly

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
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

/** An L1 oracle that also appends its pid once per process to the given absolute log. */
const countingOracle = (logPath: string) => `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(logPath)}, String(process.pid) + "\\n");
${L1_ORACLE}`;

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

function spawnCount(log: string): number {
  return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).length : 0;
}

function tmpLog(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dedupe-log-"));
  dirs.push(dir);
  return path.join(dir, "spawns.txt");
}

describe("RFC-0094 AC-1: one oracle process per distinct (checkRun, file)", () => {
  it("two entries referencing the same file spawn once; reuse carries reusedFrom and durationMs 0", async () => {
    const log = tmpLog();
    const f = makeGateFixture({ oracle: countingOracle(log) });
    dirs.push(f.root);
    const out = await gateOn(f, secondEntry("CM-dispatch-02", "data", "L1"));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(spawnCount(log), "one oracle process for two references of one file").toBe(1);
    const [e1, e2] = out.bundle.entries;
    expect(e1?.oracles[0]?.reusedFrom).toBeUndefined();
    expect((e1?.oracles[0]?.durationMs ?? 0) > 0).toBe(true);
    expect(e2?.oracles[0]?.reusedFrom).toBe("CM-dispatch-01/o0");
    expect(e2?.oracles[0]?.durationMs).toBe(0);
    expect(e2?.oracles[0]?.command).toBe(e1?.oracles[0]?.command);
    expect(e2?.oracles[0]?.exitCode).toBe(e1?.oracles[0]?.exitCode);
    expect(out.bundle.cost?.oracleReferences).toBe(2);
    expect(out.bundle.cost?.oracleRuns).toBe(1);
    f.cleanup();
  });

  it("a failed run is reused as failed — never re-run (AC-1 failure arm)", async () => {
    const log = tmpLog();
    const failing = `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(log)}, String(process.pid) + "\\n");
process.exit(3);
`;
    const f = makeGateFixture({ oracle: failing });
    dirs.push(f.root);
    const out = await gateOn(f, secondEntry("CM-dispatch-02", "data", "L1"));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(spawnCount(log), "failed oracle runs exactly once across both references").toBe(1);
    const fails = out.bundle.violations.filter((v) => v.rule === "CORR-GATE-07");
    expect(fails.length, "one violation per referencing entry, byte-identical judgement").toBe(2);
    expect(out.bundle.entries[1]?.oracles[0]?.reusedFrom).toBe("CM-dispatch-01/o0");
    f.cleanup();
  });
});

describe("RFC-0094 AC-2: per-entry judgement from the shared run directory", () => {
  it("data/L1 covers while lifecycle/L2 draws CORR-GATE-04/05 — divergent judgements off one run", async () => {
    const log = tmpLog();
    const f = makeGateFixture({ oracle: countingOracle(log) });
    dirs.push(f.root);
    const out = await gateOn(f, secondEntry("CM-lifecycle-02", "lifecycle", "L2"));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(spawnCount(log)).toBe(1);
    const [data, lifecycle] = out.bundle.entries;
    expect(data?.id).toBe("CM-dispatch-01");
    expect(data?.oracles[0]?.covers).toBe(true);
    const v4 = out.bundle.violations.filter((v) => v.rule === "CORR-GATE-04");
    const v5 = out.bundle.violations.filter((v) => v.rule === "CORR-GATE-05");
    expect(v4.some((v) => v.message.includes("CM-lifecycle-02"))).toBe(true);
    expect(v5.some((v) => v.message.includes("CM-lifecycle-02"))).toBe(true);
    expect(v4.some((v) => v.message.includes("CM-dispatch-01"))).toBe(false);
    expect(lifecycle?.oracles[0]?.covers).toBe(false);
    expect(lifecycle?.oracles[0]?.reusedFrom).toBe("CM-dispatch-01/o0");
    f.cleanup();
  });
});
