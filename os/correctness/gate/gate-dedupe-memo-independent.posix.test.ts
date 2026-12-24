/*
<MODULE_CONTRACT>
<purpose>Independent RFC-0094 acceptance probes — oracle-run deduplication,
per-entry judgement from a shared run directory, origin memoisation, unreadable
read memoisation, verdict parity, and the informational cost record. Expectations
in this file were derived from the RFC text, not from the implementer's probe
suite.</purpose>
<non-goals>
  <item>No writes outside disposable fixture repositories.</item>
  <item>No implementer-probe reuse.</item>
</non-goals>
</MODULE_CONTRACT>
*/

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { OriginGit } from "../../rfc/verification-origin.ts";
import { GateRepo } from "./repo.ts";
import { runCorrectnessGate } from "./run.ts";
import {
  branchRfc,
  L1_ORACLE,
  lifecycleOracle,
  makeGateFixture,
  ORACLE_PATH,
  type GateFixture,
} from "./tests/gate-fixture.ts";

const fixtures: GateFixture[] = [];
const probeDirs: string[] = [];
afterEach(() => {
  fixtures.splice(0).forEach((f) => f.cleanup());
  probeDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

const AI_MARK = "@ai-" + "invariant";
const SPAWN_LOG = "oracle-spawns.log";
const MISSING_ANCHOR_FILE = `export function missingAnchorCarrier(): void {
  // ${AI_MARK}[INV-missing-02]: the lifecycle oracle never emits this anchor
  //   (checked-by: test:${ORACLE_PATH})
}
`;

function fx(opts: Parameters<typeof makeGateFixture>[0] = {}): GateFixture {
  const f = makeGateFixture(opts);
  fixtures.push(f);
  return f;
}

type SuccessfulGate = Extract<Awaited<ReturnType<typeof runCorrectnessGate>>, { ok: true }>;

async function runGate(f: GateFixture, dedupeMemo: boolean, bundleDirName: string): Promise<SuccessfulGate> {
  const out = await runCorrectnessGate(f.root, {
    base: f.base,
    bundleDir: path.join(f.root, bundleDirName),
    dedupeMemo,
  });
  if (!out.ok) throw new Error(out.usageError);
  return out;
}

function newSpawnSink(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "forge-gate-spawn-probe-"));
  probeDirs.push(dir);
  return path.join(dir, SPAWN_LOG);
}

function spawnLines(file: string): string[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter((line) => line.length > 0);
}

/** Prefix an oracle body with a durable one-line-per-process spawn counter. */
function countingOracle(body: string, sink: string): string {
  return `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(sink)}, String(process.pid) + " " + String(process.argv[1]) + "\\n");
${body}`;
}

type EntrySpec = {
  id: string;
  source?: "req" | "rfc-ac" | "fixed-input";
  ref?: string;
  seam?: "data" | "lifecycle" | "provider" | "other";
  anchors?: string[];
  substrate?: "L0" | "L1" | "L2" | "L3";
  check?: string;
};

function entryYaml(spec: EntrySpec): string {
  const source = spec.source ?? "req";
  const ref = spec.ref ?? (source === "req" ? "REQ-01" : undefined);
  const anchors = spec.anchors ?? ["INV-dispatch-01"];
  return `  - id: ${spec.id}
    source: ${source}
${ref === undefined ? "" : `    ref: ${ref}\n`}    seam: ${spec.seam ?? "data"}
    anchors: [${anchors.join(", ")}]
    oracles:
      - check: ${JSON.stringify(spec.check ?? `test:${ORACLE_PATH}`)}
        substrate: ${spec.substrate ?? "L1"}
`;
}

function manifestOf(entries: EntrySpec[]): string {
  return `schema: forge/correctness-manifest@1
entries:
${entries.map(entryYaml).join("")}support: []
exemptions: []
`;
}

function duplicatePassingEntries(): EntrySpec[] {
  return [
    { id: "CM-spawn-one-01", check: `test:${ORACLE_PATH}` },
    { id: "CM-spawn-two-01", check: `test:./${ORACLE_PATH}` },
    { id: "CM-spawn-three-01", check: `test:${ORACLE_PATH}` },
  ];
}

function interiorVariantEntries(): EntrySpec[] {
  return [
    { id: "CM-spell-one-01", check: `test:${ORACLE_PATH}` },
    { id: "CM-spell-two-01", check: "test:./test//dispatch.oracle.ts" },
    { id: "CM-spell-three-01", check: "test:test/./dispatch.oracle.ts" },
  ];
}

function duplicatePassingManifest(): string {
  return manifestOf(duplicatePassingEntries());
}

function interiorVariantManifest(): string {
  return manifestOf(interiorVariantEntries());
}

function divergentSharedRunEntries(): EntrySpec[] {
  return [
    {
      id: "CM-shared-data-01",
      seam: "data",
      substrate: "L2",
      anchors: ["INV-dispatch-01"],
    },
    {
      id: "CM-shared-life-01",
      seam: "lifecycle",
      substrate: "L2",
      anchors: ["INV-dispatch-01", "INV-missing-02"],
    },
    {
      id: "CM-shared-low-01",
      seam: "data",
      substrate: "L1",
      anchors: ["INV-dispatch-01"],
    },
  ];
}

function makeDivergentFixture(): { fixture: GateFixture; sink: string } {
  const sink = newSpawnSink();
  const fixture = fx({
    mode: "enforce",
    oracle: countingOracle(lifecycleOracle("queued"), sink),
    review: true,
    extraFiles: {
      "docs/correctness.yaml": manifestOf(divergentSharedRunEntries()),
      "apps/api/src/missing-anchor.ts": MISSING_ANCHOR_FILE,
    },
  });
  return { fixture, sink };
}

function memoHeavyRfcEntries(): EntrySpec[] {
  return [
    { id: "CM-range-a-01", source: "rfc-ac", ref: "RFC-0121/AC-1", seam: "other", substrate: "L0" },
    { id: "CM-range-b-01", source: "rfc-ac", ref: "RFC-0121/AC-2", seam: "other", substrate: "L0" },
    { id: "CM-range-c-01", source: "rfc-ac", ref: "RFC-0121/AC-1", seam: "other", substrate: "L0" },
    { id: "CM-range-d-01", source: "rfc-ac", ref: "RFC-0122/AC-1", seam: "other", substrate: "L0" },
  ];
}

/**
 * Multi-RFC requirement-origin shape: the RFCs and oracle are committed once,
 * the acceptance commit is governed by X-RFC trailers, and no oracle review
 * exists — origin must therefore travel the rfc-ac requirement path.
 */
function makeMemoHeavyRfcFixture(): GateFixture {
  const emptyRequirements = '<requirements>\n  <meta><document-id>requirements</document-id></meta>\n</requirements>\n';
  const fixture = fx({
    mode: "enforce",
    review: false,
    extraFiles: {
      "docs/correctness.yaml": manifestOf(memoHeavyRfcEntries()),
      "docs/requirements.xml": emptyRequirements,
      "docs/rfcs/rfc-0121-shared-origin.md": branchRfc("RFC-0121", "accepted", ["AC-1", "AC-2"]),
      "docs/rfcs/rfc-0122-other-origin.md": branchRfc("RFC-0122", "accepted", ["AC-1"]),
    },
  });
  fixture.git(["commit", "--amend", "-qm", "product\n\nX-RFC: RFC-0121\nX-RFC: RFC-0122\n"]);
  fixture.base = fixture.git(["rev-parse", "HEAD"]);
  return fixture;
}

function oracleRecord(out: SuccessfulGate, entryId: string) {
  const entry = out.bundle.entries.find((e) => e.id === entryId);
  if (!entry) throw new Error(`missing bundle entry ${entryId}`);
  const record = entry.oracles[0];
  if (!record) throw new Error(`missing oracle record for ${entryId}`);
  return record;
}

function comparableSurface(out: SuccessfulGate) {
  return {
    status: out.result.status,
    violations: out.result.violations.map((v) => ({
      rule: v.rule,
      severity: v.severity,
      entry: v.entry,
      check: v.check,
      message: v.message,
    })),
    perEntryCoverage: out.bundle.entries.map((e) => ({
      id: e.id,
      covered: e.covered,
      oracleCovers: e.oracles.map((o) => o.covers),
    })),
    uniqueUnreadableReads: [...new Set(out.bundle.unreadableReads ?? [])].sort(),
  };
}

function deleteCommittedBlob(f: GateFixture, rel: string): void {
  const sha = f.git(["rev-parse", `HEAD:${rel}`]);
  rmSync(path.join(f.root, ".git", "objects", sha.slice(0, 2), sha.slice(2)));
}

describe("RFC-0094 AC-1: one oracle process per distinct checkRun/file pair", () => {
  it("runs repeated references to one target once and marks later references with reusedFrom", async () => {
    const sink = newSpawnSink();
    const f = fx({
      mode: "enforce",
      oracle: countingOracle(L1_ORACLE, sink),
      review: true,
      extraFiles: { "docs/correctness.yaml": duplicatePassingManifest() },
    });
    const out = await runGate(f, true, ".bundles-ac1");

    expect(out.result.status).toBe("pass");
    expect(spawnLines(sink)).toHaveLength(1);
    expect(out.bundle.cost?.oracleReferences).toBe(3);
    expect(out.bundle.cost?.oracleRuns).toBe(1);

    const first = oracleRecord(out, "CM-spawn-one-01");
    const second = oracleRecord(out, "CM-spawn-two-01");
    const third = oracleRecord(out, "CM-spawn-three-01");
    expect(first.reusedFrom).toBeUndefined();
    expect(second.reusedFrom).toBe("CM-spawn-one-01/o0");
    expect(third.reusedFrom).toBe("CM-spawn-one-01/o0");
    expect(second.durationMs).toBe(0);
    expect(third.durationMs).toBe(0);
    expect(second.command).toBe(first.command);
    expect(third.command).toBe(first.command);
    expect(second.exitCode).toBe(first.exitCode);
    expect(third.exitCode).toBe(first.exitCode);
    expect(second.timedOut).toBe(first.timedOut);
    expect(third.timedOut).toBe(first.timedOut);
  }, 90_000);

  it("treats interior // and /. path spellings as the same file, as the RFC's normalized key requires", async () => {
    const sink = newSpawnSink();
    const f = fx({
      mode: "enforce",
      oracle: countingOracle(L1_ORACLE, sink),
      review: true,
      extraFiles: { "docs/correctness.yaml": interiorVariantManifest() },
    });
    const out = await runGate(f, true, ".bundles-ac1-spellings");

    const second = oracleRecord(out, "CM-spell-two-01");
    const third = oracleRecord(out, "CM-spell-three-01");
    expect([second.origin, third.origin]).toEqual(["verified", "verified"]);
    expect(out.result.status).toBe("pass");
    expect(spawnLines(sink)).toHaveLength(1);
    expect(out.bundle.cost?.oracleReferences).toBe(3);
    expect(out.bundle.cost?.oracleRuns).toBe(1);
    expect(second.reusedFrom).toBe("CM-spell-one-01/o0");
    expect(third.reusedFrom).toBe("CM-spell-one-01/o0");
  }, 90_000);

  it("reuses a failing oracle run as failed and never starts a second process", async () => {
    const sink = newSpawnSink();
    const failing = countingOracle("process.exit(7);\n", sink);
    const f = fx({
      mode: "enforce",
      oracle: failing,
      review: true,
      extraFiles: {
        "docs/correctness.yaml": manifestOf([
          { id: "CM-fail-one-01" },
          { id: "CM-fail-two-01" },
        ]),
      },
    });
    const out = await runGate(f, true, ".bundles-ac1-fail");

    expect(spawnLines(sink)).toHaveLength(1);
    expect(out.bundle.cost?.oracleReferences).toBe(2);
    expect(out.bundle.cost?.oracleRuns).toBe(1);
    const first = oracleRecord(out, "CM-fail-one-01");
    const second = oracleRecord(out, "CM-fail-two-01");
    expect(first.exitCode).toBe(7);
    expect(second.exitCode).toBe(7);
    expect(first.timedOut).toBe(false);
    expect(second.timedOut).toBe(false);
    expect(first.reusedFrom).toBeUndefined();
    expect(second.reusedFrom).toBe("CM-fail-one-01/o0");
    expect(second.durationMs).toBe(0);
    const failures = out.result.violations.filter((v) => v.rule === "CORR-GATE-07");
    expect(failures).toHaveLength(2);
    expect(failures.map((v) => v.entry).sort()).toEqual(["CM-fail-one-01", "CM-fail-two-01"]);
  }, 90_000);

  it("reuses a timed-out oracle run as timed out and never starts a second process", async () => {
    const sink = newSpawnSink();
    const sleeping = countingOracle("setInterval(() => {}, 1000);\n", sink);
    const f = fx({
      mode: "enforce",
      oracle: sleeping,
      review: true,
      forgeYamlAppend: "  oracleTimeoutMs: 2000\n",
      extraFiles: {
        "docs/correctness.yaml": manifestOf([
          { id: "CM-timeout-one-01" },
          { id: "CM-timeout-two-01" },
        ]),
      },
    });
    const out = await runGate(f, true, ".bundles-ac1-timeout");

    expect(spawnLines(sink)).toHaveLength(1);
    expect(out.bundle.cost?.oracleReferences).toBe(2);
    expect(out.bundle.cost?.oracleRuns).toBe(1);
    const first = oracleRecord(out, "CM-timeout-one-01");
    const second = oracleRecord(out, "CM-timeout-two-01");
    expect(first.timedOut).toBe(true);
    expect(second.timedOut).toBe(true);
    expect(first.reusedFrom).toBeUndefined();
    expect(second.reusedFrom).toBe("CM-timeout-one-01/o0");
    expect(second.durationMs).toBe(0);
    const failures = out.result.violations.filter((v) => v.rule === "CORR-GATE-07");
    expect(failures).toHaveLength(2);
    expect(failures.every((v) => v.message.includes("timed out"))).toBe(true);
  }, 90_000);
});

describe("RFC-0094 AC-2: per-entry judgement from one shared run directory", () => {
  it("keeps substrate, attestation, anchor-event and coverage judgements entry-scoped", async () => {
    const { fixture: f, sink } = makeDivergentFixture();
    const out = await runGate(f, true, ".bundles-ac2");

    expect(spawnLines(sink)).toHaveLength(1);
    expect(out.bundle.cost?.oracleReferences).toBe(3);
    expect(out.bundle.cost?.oracleRuns).toBe(1);

    const data = oracleRecord(out, "CM-shared-data-01");
    const lifecycle = oracleRecord(out, "CM-shared-life-01");
    const low = oracleRecord(out, "CM-shared-low-01");
    expect(data.reusedFrom).toBeUndefined();
    expect(lifecycle.reusedFrom).toBe("CM-shared-data-01/o0");
    expect(low.reusedFrom).toBe("CM-shared-data-01/o0");

    expect(data.attestation?.matches).toBe(true);
    expect(lifecycle.attestation?.matches).toBe(true);
    expect(low.attestation?.matches).toBe(false);
    expect(data.anchorEvents).toEqual([]);
    expect(lifecycle.anchorEvents).toHaveLength(1);
    expect(lifecycle.anchorEvents[0]?.anchor).toBe("INV-dispatch-01");

    const coverage = new Map(out.bundle.entries.map((e) => [e.id, e.covered]));
    expect(coverage.get("CM-shared-data-01")).toBe(true);
    expect(coverage.get("CM-shared-life-01")).toBe(false);
    expect(coverage.get("CM-shared-low-01")).toBe(false);

    const gate04 = out.result.violations.filter((v) => v.rule === "CORR-GATE-04");
    expect(gate04.some((v) => v.entry === "CM-shared-low-01")).toBe(true);
    expect(gate04.some((v) => v.entry === "CM-shared-data-01")).toBe(false);
    expect(gate04.some((v) => v.entry === "CM-shared-life-01")).toBe(false);

    const gate05 = out.result.violations.filter((v) => v.rule === "CORR-GATE-05");
    expect(gate05.some((v) => v.entry === "CM-shared-life-01" && v.message.includes("INV-missing-02"))).toBe(true);
    expect(gate05.some((v) => v.entry !== "CM-shared-life-01")).toBe(false);
  }, 90_000);
});

describe("RFC-0094 AC-3: implementation-range walks are per distinct RFC file", () => {
  it("walks one shared RFC once for three citing entries and a second RFC once", async () => {
    const entries: EntrySpec[] = [
      { id: "CM-range-a-01", source: "rfc-ac", ref: "RFC-0121/AC-1", seam: "other", substrate: "L0" },
      { id: "CM-range-b-01", source: "rfc-ac", ref: "RFC-0121/AC-2", seam: "other", substrate: "L0" },
      { id: "CM-range-c-01", source: "rfc-ac", ref: "RFC-0121/AC-1", seam: "other", substrate: "L0" },
      { id: "CM-range-d-01", source: "rfc-ac", ref: "RFC-0122/AC-1", seam: "other", substrate: "L0" },
    ];
    const emptyRequirements = '<requirements>\n  <meta><document-id>requirements</document-id></meta>\n</requirements>\n';
    const f = fx({
      mode: "enforce",
      review: false,
      extraFiles: {
        "docs/correctness.yaml": manifestOf(entries),
        "docs/requirements.xml": emptyRequirements,
        "docs/rfcs/rfc-0121-shared-origin.md": branchRfc("RFC-0121", "accepted", ["AC-1", "AC-2"]),
        "docs/rfcs/rfc-0122-other-origin.md": branchRfc("RFC-0122", "accepted", ["AC-1"]),
      },
    });

    const deduped = await runGate(f, true, ".bundles-ac3-on");
    const uncached = await runGate(f, false, ".bundles-ac3-off");
    expect(deduped.result.violations.some((v) => v.message.startsWith("CORR-03"))).toBe(false);
    expect(deduped.bundle.cost?.gitReadsByOp?.["resolveImplementationRange"]).toBe(2);
    expect(uncached.bundle.cost?.gitReadsByOp?.["resolveImplementationRange"]).toBe(4);
  }, 90_000);
});

describe("RFC-0094 AC-4: unreadable memoised reads are not retried", () => {
  it("reports one corrupted oracle blob read once in a deduplicated gate run", async () => {
    const f = fx({
      mode: "enforce",
      extraFiles: {
        "docs/correctness.yaml": manifestOf([
          { id: "CM-corrupt-one-01" },
          { id: "CM-corrupt-two-01" },
        ]),
      },
    });
    const head = f.git(["rev-parse", "HEAD"]);
    deleteCommittedBlob(f, ORACLE_PATH);
    const label = `show ${head}:${ORACLE_PATH}`;

    const deduped = await runGate(f, true, ".bundles-ac4-on");
    const uncached = await runGate(f, false, ".bundles-ac4-off");
    const onLabels = deduped.bundle.unreadableReads ?? [];
    const offLabels = uncached.bundle.unreadableReads ?? [];
    expect(onLabels.filter((l) => l === label)).toHaveLength(1);
    expect(offLabels.filter((l) => l === label)).toHaveLength(2);
    expect(deduped.bundle.entries.every((e) => e.oracles[0]?.origin === "self")).toBe(true);
    expect(deduped.bundle.entries.every((e) => e.oracles[0]?.originDetail === `${ORACLE_PATH} is not committed at HEAD`)).toBe(true);
    expect((uncached.bundle.cost?.gitReadsByOp?.["show"] ?? 0)).toBeGreaterThan(
      deduped.bundle.cost?.gitReadsByOp?.["show"] ?? 0,
    );
  }, 90_000);

  it("serves a repeated unreadable show from the per-run memo with exactly one underlying attempt", async () => {
    const f = fx();
    const repo = new GateRepo(f.root);
    let showAttempts = 0;
    const blobId = "0123456789abcdef0123456789abcdef01234567";
    const fake: OriginGit = {
      run: async (args: string[]) => {
        if (args[0] === "show" && args[1] === "abc123:missing.ts") {
          showAttempts += 1;
          return null;
        }
        if (args[0] === "ls-tree") return `100644 blob ${blobId}\tmissing.ts\0`;
        return null;
      },
    };
    Object.defineProperty(repo, "git", { value: fake });

    const first = await repo.show("abc123", "missing.ts");
    const second = await repo.show("abc123", "missing.ts");
    expect(first).toBeNull();
    expect(second).toBeNull();
    expect(showAttempts).toBe(1);
    expect(repo.memoAttempts["show"]).toBe(1);
    expect(repo.memoHits["show"]).toBe(1);
    expect(repo.unreadableReads.filter((l) => l === "show abc123:missing.ts")).toHaveLength(1);
  }, 30_000);
});

describe("RFC-0094 AC-5: verdict parity with the pre-change algorithm", () => {
  it("matches status, violations, per-entry coverage and unreadable labels on a passing duplicated-reference fixture", async () => {
    const sink = newSpawnSink();
    const f = fx({
      mode: "enforce",
      oracle: countingOracle(L1_ORACLE, sink),
      review: true,
      extraFiles: { "docs/correctness.yaml": duplicatePassingManifest() },
    });
    const deduped = await runGate(f, true, ".bundles-parity-pass-on");
    const uncached = await runGate(f, false, ".bundles-parity-pass-off");

    expect(deduped.result.status).toBe("pass");
    expect(uncached.result.status).toBe("pass");
    expect(comparableSurface(deduped)).toEqual(comparableSurface(uncached));
    expect(deduped.bundle.cost?.oracleRuns).toBe(1);
    expect(uncached.bundle.cost?.oracleRuns).toBe(3);
  }, 90_000);

  it("matches the same surfaces on a divergent data/lifecycle fixture with CORR-GATE-04/05 outcomes", async () => {
    const { fixture: f } = makeDivergentFixture();
    const deduped = await runGate(f, true, ".bundles-parity-div-on");
    const uncached = await runGate(f, false, ".bundles-parity-div-off");

    expect(deduped.result.status).toBe("fail");
    expect(uncached.result.status).toBe("fail");
    expect(comparableSurface(deduped)).toEqual(comparableSurface(uncached));
    expect(deduped.bundle.cost?.oracleRuns).toBe(1);
    expect(uncached.bundle.cost?.oracleRuns).toBe(3);
  }, 90_000);

  it("matches the same surfaces when a repeated git read is unreadable", async () => {
    const f = fx({
      mode: "enforce",
      extraFiles: {
        "docs/correctness.yaml": manifestOf([
          { id: "CM-unread-one-01" },
          { id: "CM-unread-two-01" },
        ]),
      },
    });
    deleteCommittedBlob(f, ORACLE_PATH);
    const deduped = await runGate(f, true, ".bundles-parity-unread-on");
    const uncached = await runGate(f, false, ".bundles-parity-unread-off");

    expect(comparableSurface(deduped)).toEqual(comparableSurface(uncached));
    expect(comparableSurface(deduped).uniqueUnreadableReads).toHaveLength(1);
    expect((uncached.bundle.unreadableReads ?? []).length).toBeGreaterThan(
      (deduped.bundle.unreadableReads ?? []).length,
    );
  }, 90_000);

  it("matches memoisation-heavy multi-RFC requirement-origin surfaces while reducing repeated history walks", async () => {
    const f = makeMemoHeavyRfcFixture();
    const deduped = await runGate(f, true, ".bundles-parity-rfc-on");
    const uncached = await runGate(f, false, ".bundles-parity-rfc-off");

    expect(deduped.result.status).toBe("pass");
    expect(uncached.result.status).toBe("pass");
    expect(deduped.bundle.entries.every((e) => e.oracles[0]?.origin === "requirement")).toBe(true);
    expect(uncached.bundle.entries.every((e) => e.oracles[0]?.origin === "requirement")).toBe(true);
    expect(comparableSurface(deduped)).toEqual(comparableSurface(uncached));

    const onOps = deduped.bundle.cost?.gitReadsByOp ?? {};
    const offOps = uncached.bundle.cost?.gitReadsByOp ?? {};
    expect(onOps["resolveImplementationRange"]).toBe(2);
    expect(offOps["resolveImplementationRange"]).toBe(4);
    expect(onOps["resolveImplementationRange"] ?? 0).toBeLessThan(offOps["resolveImplementationRange"] ?? 0);
    expect(onOps["rfcPathListing"] ?? 0).toBeLessThan(offOps["rfcPathListing"] ?? 0);
    expect(onOps["exitCode:merge-base"] ?? 0).toBeLessThan(offOps["exitCode:merge-base"] ?? 0);
    expect(deduped.bundle.cost?.oracleRuns).toBe(1);
    expect(uncached.bundle.cost?.oracleRuns).toBe(4);
  }, 90_000);
});

describe("RFC-0094 AC-6: bundle cost record", () => {
  it("carries oracleReferences, oracleRuns and gitReads as coherent numeric cost fields", async () => {
    const sink = newSpawnSink();
    const f = fx({
      mode: "enforce",
      oracle: countingOracle(L1_ORACLE, sink),
      review: true,
      extraFiles: { "docs/correctness.yaml": duplicatePassingManifest() },
    });
    const out = await runGate(f, true, ".bundles-ac6");
    const cost = out.bundle.cost;

    expect(cost).toBeDefined();
    expect(cost?.oracleReferences).toBe(3);
    expect(cost?.oracleRuns).toBe(1);
    expect(Number.isInteger(cost?.gitReads)).toBe(true);
    expect(cost?.gitReads).toBeGreaterThan(0);
    expect(Number.isInteger(cost?.gitReadsMemoised)).toBe(true);
    expect(cost?.gitReadsMemoised).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(cost?.elapsedMs)).toBe(true);
    expect(cost?.gitReadsByOp).toBeDefined();
    const byOpTotal = Object.values(cost?.gitReadsByOp ?? {}).reduce((a, b) => a + b, 0);
    expect(cost?.gitReads).toBe(byOpTotal);
  }, 90_000);
});
