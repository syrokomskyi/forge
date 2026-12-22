/*
<MODULE_CONTRACT>
<purpose>RFC-0090 AC-5: correctness.gate --static executes no oracle, reports
oracles: notEvaluated and writes no correctness bundle — through the gate
function and through the command handler — while manifest verdicts (CORR-03)
still apply.</purpose>
<non-goals>
  <item>The dry-run wiring is covered by flow-integrate-dry-run-correctness-static.posix.test.ts.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0090: AC-5 probe</item>
</CHANGE_SUMMARY>
*/

import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ForgeCommandInput, ForgeRuntimeContext } from "../../../src/types.ts";
import { runCorrectnessGateCommand } from "../handlers/gate.ts";
import { runCorrectnessGate } from "./run.ts";
import { L1_ORACLE, makeGateFixture, manifestWith, RFC_ENTRY, type GateFixture } from "./tests/gate-fixture.ts";

const fixtures: GateFixture[] = [];
afterEach(() => fixtures.splice(0).forEach((f) => f.cleanup()));

const MARKER = "oracle-ran.marker";
/** The real L1 oracle plus a side effect that proves execution. */
const MARKING_ORACLE = `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(MARKER)}, "ran\\n");\n${L1_ORACLE}`;

function fx(): GateFixture {
  const f = makeGateFixture({ mode: "enforce", oracle: MARKING_ORACLE, review: true });
  fixtures.push(f);
  return f;
}

const bundlesIn = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".json")) : []);

describe("RFC-0090 AC-5: static mode", () => {
  it("control: the full gate runs the oracle and writes a bundle", async () => {
    const f = fx();
    const out = await runCorrectnessGate(f.root, { base: f.base, bundleDir: `${f.root}/.bundles` });
    if (!out.ok) throw new Error(out.usageError);
    expect(existsSync(path.join(f.root, MARKER))).toBe(true);
    expect(bundlesIn(`${f.root}/.bundles`).length).toBe(1);
    expect(out.result.oracles).toBeUndefined();
  }, 60_000);

  it("runs no oracle, reports oracles notEvaluated and writes no bundle", async () => {
    const f = fx();
    const out = await runCorrectnessGate(f.root, { base: f.base, bundleDir: `${f.root}/.bundles`, static: true });
    if (!out.ok) throw new Error(out.usageError);
    expect(existsSync(path.join(f.root, MARKER))).toBe(false);
    expect(out.result.oracles).toBe("notEvaluated");
    expect(out.result.static).toBe(true);
    expect(out.result.bundlePath).toBe("");
    expect(bundlesIn(`${f.root}/.bundles`)).toEqual([]);
    expect(out.result.status).toBe("pass");
  }, 60_000);

  it("the command handler honours --static and leaves the default bundle dir untouched", async () => {
    const f = fx();
    const context = {
      workspaceRoot: f.root,
      logger: { info: () => {}, warn: () => {}, error: () => {}, section: () => {}, success: () => {} },
      outputFormat: "json",
      dryRun: false,
    } as unknown as ForgeRuntimeContext;
    const result = await runCorrectnessGateCommand({ argv: [], flags: { base: f.base, static: true } } as unknown as ForgeCommandInput, context);
    const data = result.data as { oracles?: string; bundlePath?: string };
    expect(data.oracles).toBe("notEvaluated");
    expect(result.summary).toContain("static: oracles not evaluated, no bundle");
    expect(existsSync(path.join(f.root, MARKER))).toBe(false);
    expect(bundlesIn(path.join(f.root, ".git", "forge", "gate-reports"))).toEqual([]);
  }, 60_000);

  it("manifest verdicts still apply: an unresolvable rfc-ac reference fails CORR-03", async () => {
    const f = fx();
    f.write("docs/correctness.yaml", manifestWith(RFC_ENTRY("RFC-0077/AC-1")));
    f.commit("session: reference an unknown RFC");
    const out = await runCorrectnessGate(f.root, { base: f.base, static: true });
    if (!out.ok) throw new Error(out.usageError);
    expect(out.result.status).toBe("fail");
    expect(out.result.violations.some((v) => v.message.startsWith("CORR-03"))).toBe(true);
    expect(existsSync(path.join(f.root, MARKER))).toBe(false);
  }, 60_000);
});
