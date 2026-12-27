/*
<MODULE_CONTRACT>
<purpose>RFC-0101 AC-3/AC-4: the normative episode algorithm over synthesized
fixture series — the genuine-catch shape (implementation-only fixes), the
oracle-repair and confounded exclusions, and the unresolved shape.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0101: episode algorithm acceptance probes</item>
</CHANGE_SUMMARY>
*/
// test-adjacency: central — exercises detectEpisodes over real temp git history

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { detectEpisodes } from "../../../src/correctness/value-report.ts";
import type { BundleRecord } from "../../../src/correctness/value-report.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempRepo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "value-report-"));
  dirs.push(root);
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" });
  execFileSync("git", ["init", "-q", "-b", "develop"], { cwd: root });
  execFileSync("git", ["config", "user.email", "t@t.t"], { cwd: root });
  execFileSync("git", ["config", "user.name", "t"], { cwd: root });
  return root;
}

function commit(root: string, files: Record<string, string>, message: string): string {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), body);
  }
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["commit", "-q", "-m", message], { cwd: root });
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
}

const ORACLE = "test/correctness-rfc0040-attested.test.ts";
const IMPL = "apps/api/src/dispatch.ts";

function bundle(head: string, runMs: number, failing: boolean): BundleRecord {
  return {
    file: `session-${new Date(runMs).toISOString().replace(/[-:]/g, "").slice(0, 15)}-1.correctness.json`,
    runMs,
    lowFidelityOrdering: false,
    head,
    mode: "warn",
    entries: [
      {
        id: "CM-x-01",
        covered: !failing,
        oracles: [{ check: `test:${ORACLE}`, exitCode: failing ? 1 : 0, covers: !failing }],
      },
    ],
    weakenings: [],
    violations: [],
  };
}

/** Write the bundle series under .git/forge/gate-reports with RFC-1532 names. */
function writeBundles(root: string, records: Array<{ head: string; runMs: number; failing: boolean }>) {
  const dir = path.join(root, ".git", "forge", "gate-reports");
  mkdirSync(dir, { recursive: true });
  for (const r of records) {
    const ts = new Date(r.runMs).toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
    writeFileSync(
      path.join(dir, `session-${ts}-1.correctness.json`),
      JSON.stringify({
        schema: "forge/correctness-bundle@1",
        head: r.head,
        mode: "warn",
        entries: [
          {
            id: "CM-x-01",
            covered: !r.failing,
            oracles: [{ check: `test:${ORACLE}`, exitCode: r.failing ? 1 : 0, covers: !r.failing }],
          },
        ],
        weakenings: [],
        violations: [],
      }),
    );
  }
}

describe("RFC-0101 AC-3: the genuine-catch shape classifies mechanically", () => {
  it("implementation-only fixes between failing and passing bundles → genuine-catch, oracle untouched", () => {
    const root = tempRepo();
    const base = commit(root, { [IMPL]: "v1\n", [ORACLE]: "oracle v1\n" }, "base");
    const t0 = Date.parse("2026-12-23T02:36:00Z");
    const t1 = Date.parse("2026-12-23T03:36:00Z");
    const t2 = Date.parse("2026-12-23T05:12:00Z");
    const broken = commit(root, { [IMPL]: "v2 broken\n" }, "feat: breaks the purity pin");
    const fixed = commit(root, { [IMPL]: "v3 fixed\n" }, "fix: restore read-only purity");
    writeBundles(root, [
      { head: base, runMs: t0 - 1000, failing: false },
      { head: broken, runMs: t0, failing: true },
      { head: broken, runMs: t0 + 60_000, failing: true },
      { head: fixed, runMs: t1, failing: true },
      { head: fixed, runMs: t2, failing: false },
    ]);
    const episodes = detectEpisodes(root, [
      bundle(base, t0 - 1000, false),
      bundle(broken, t0, true),
      bundle(broken, t0 + 60_000, true),
      bundle(fixed, t1, true),
      bundle(fixed, t2, false),
    ], () => false);
    // the oracle-surface predicate from the report: the check file itself
    const episodes2 = detectEpisodes(
      root,
      [
        bundle(base, t0 - 1000, false),
        bundle(broken, t0, true),
        bundle(broken, t0 + 60_000, true),
        bundle(fixed, t1, true),
        bundle(fixed, t2, false),
      ],
      (rel) => rel === ORACLE || rel === "docs/correctness.yaml",
    );
    expect(episodes2).toHaveLength(1);
    const ep = episodes2[0]!;
    expect(ep.classification).toBe("genuine-catch");
    expect(ep.oracleSurfaceTouched).toBe(false);
    expect(ep.implementationSurfaceTouched).toBe(true);
    expect(ep.fidelity).toBe("derived-weak");
    expect(ep.windowCommitCount).toBeGreaterThan(0);
    void episodes;
    void base;
  });
});

describe("RFC-0101 AC-4: oracle-touching windows never classify genuine-catch", () => {
  it("a commit touching the failing check file → oracle-repair, never genuine-catch", () => {
    const root = tempRepo();
    const base = commit(root, { [IMPL]: "v1\n", [ORACLE]: "oracle v1\n" }, "base");
    const t0 = Date.parse("2026-12-23T02:36:00Z");
    const t2 = Date.parse("2026-12-23T05:12:00Z");
    const broken = commit(root, { [IMPL]: "v2 broken\n" }, "feat: breaks it");
    const repaired = commit(root, { [ORACLE]: "oracle v2\n" }, "fix: correct the oracle itself");
    writeBundles(root, [
      { head: base, runMs: t0 - 1000, failing: false },
      { head: broken, runMs: t0, failing: true },
      { head: repaired, runMs: t2, failing: false },
    ]);
    const episodes = detectEpisodes(
      root,
      [bundle(base, t0 - 1000, false), bundle(broken, t0, true), bundle(repaired, t2, false)],
      (rel) => rel === ORACLE || rel === "docs/correctness.yaml",
    );
    expect(episodes).toHaveLength(1);
    expect(episodes[0]!.classification).toBe("oracle-repair");
    expect(episodes[0]!.oracleSurfaceTouched).toBe(true);
  });

  it("both surfaces moving in one window → confounded", () => {
    const root = tempRepo();
    const base = commit(root, { [IMPL]: "v1\n", [ORACLE]: "oracle v1\n" }, "base");
    const t0 = Date.parse("2026-12-23T02:36:00Z");
    const t2 = Date.parse("2026-12-23T05:12:00Z");
    const both = commit(root, { [IMPL]: "v2\n", [ORACLE]: "oracle v2\n" }, "fix: both moved");
    writeBundles(root, [
      { head: base, runMs: t0 - 1000, failing: false },
      { head: base, runMs: t0, failing: true },
      { head: both, runMs: t2, failing: false },
    ]);
    const episodes = detectEpisodes(
      root,
      [bundle(base, t0 - 1000, false), bundle(base, t0, true), bundle(both, t2, false)],
      (rel) => rel === ORACLE || rel === "docs/correctness.yaml",
    );
    expect(episodes).toHaveLength(1);
    expect(episodes[0]!.classification).toBe("confounded");
  });

  it("no commits in the window → environmental-or-flake", () => {
    const root = tempRepo();
    const base = commit(root, { [IMPL]: "v1\n", [ORACLE]: "oracle v1\n" }, "base");
    const t0 = Date.parse("2026-12-23T02:36:00Z");
    const t2 = Date.parse("2026-12-23T05:12:00Z");
    writeBundles(root, [
      { head: base, runMs: t0 - 1000, failing: false },
      { head: base, runMs: t0, failing: true },
      { head: base, runMs: t2, failing: false },
    ]);
    const episodes = detectEpisodes(
      root,
      [bundle(base, t0 - 1000, false), bundle(base, t0, true), bundle(base, t2, false)],
      () => false,
    );
    expect(episodes).toHaveLength(1);
    expect(episodes[0]!.classification).toBe("environmental-or-flake");
    expect(episodes[0]!.windowCommitCount).toBe(0);
  });

  it("no green ending in the series → unresolved", () => {
    const root = tempRepo();
    const base = commit(root, { [IMPL]: "v1\n", [ORACLE]: "oracle v1\n" }, "base");
    const t0 = Date.parse("2026-12-23T02:36:00Z");
    const t1 = Date.parse("2026-12-23T03:36:00Z");
    const broken = commit(root, { [IMPL]: "v2 broken\n" }, "feat: breaks it");
    writeBundles(root, [
      { head: base, runMs: t0 - 1000, failing: false },
      { head: broken, runMs: t0, failing: true },
      { head: broken, runMs: t1, failing: true },
    ]);
    const episodes = detectEpisodes(
      root,
      [bundle(base, t0 - 1000, false), bundle(broken, t0, true), bundle(broken, t1, true)],
      (rel) => rel === ORACLE,
    );
    expect(episodes).toHaveLength(1);
    expect(episodes[0]!.classification).toBe("unresolved");
    expect(episodes[0]!.firstPassingHead).toBeNull();
  });
});
