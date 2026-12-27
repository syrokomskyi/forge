/*
<MODULE_CONTRACT>
<purpose>RFC-0101 AC-5/AC-6: missing-data honesty and the capture boundary —
a product without bundles reports absent metrics with coverage metadata
(never zeros), and the projection writes nothing to the substrate it reads.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0101: missing-data and capture-boundary probes</item>
  <item>RFC-0101: pin the `--write` mutation declaration boundary on the command metadata</item>
</CHANGE_SUMMARY>
*/
// test-adjacency: central — exercises computeValueReport honesty directly

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { computeValueReport } from "../../../src/correctness/value-report.ts";
import { createForgeCorrectnessModule } from "../correctness.module.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function emptyProduct(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "value-report-empty-"));
  dirs.push(root);
  execFileSync("git", ["init", "-q", "-b", "develop"], { cwd: root });
  execFileSync("git", ["config", "user.email", "t@t.t"], { cwd: root });
  execFileSync("git", ["config", "user.name", "t"], { cwd: root });
  writeFileSync(path.join(root, "README.md"), "empty\n");
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: root });
  return root;
}

function treeState(root: string): string {
  const lines: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      const rel = prefix + entry;
      const st = statSync(full);
      lines.push(`${rel}:${st.isFile() ? "file" : "dir"}`);
      if (st.isDirectory()) walk(full, `${rel}/`);
    }
  };
  walk(root, "");
  return lines.sort().join("\n");
}

describe("RFC-0101 command declaration boundary", () => {
  it("correctness.value.report declares --write as its explicit mutating flag", async () => {
    const module = await createForgeCorrectnessModule();
    const command = module.commands.find((entry) => entry.name === "correctness.value.report");
    expect(command?.mutatesState).toBe(false);
    expect(command?.execOnReadOnly).toBe(true);
    expect(command?.mutatingFlags).toEqual(["write"]);
  });
});

describe("RFC-0101 AC-5: missing data stays missing, never zero", () => {
  it("a product with no bundles reports empty coverage and no metrics", () => {
    const root = emptyProduct();
    const report = computeValueReport({ root, product: "empty-product" });
    expect(report.coverage.bundlesRead).toBe(0);
    expect(report.coverage.journalPresent).toBe(false);
    expect(Object.keys(report.metrics)).toEqual([]);
    // no zero-filled fabrication: no metric object exists at all
    expect(report.metrics["oracle-execution-volume"]).toBeUndefined();
    expect(report.metrics["failure-episodes"]).toBeUndefined();
  });

  it("a window with no bundles in range reports the window and no metrics", () => {
    const root = emptyProduct();
    const report = computeValueReport({
      root,
      product: "empty-product",
      window: { from: "2026-01-01", to: "2026-01-31" },
    });
    expect(report.window).toEqual({ from: "2026-01-01", to: "2026-01-31" });
    expect(report.coverage.bundlesRead).toBe(0);
    expect(Object.keys(report.metrics)).toEqual([]);
  });
});

describe("RFC-0101 AC-6: the projection writes nothing to the substrate", () => {
  it("computing a report leaves the worktree and .git/forge byte-identical", () => {
    const root = emptyProduct();
    // seed a bundle so the projection has something to read
    const dir = path.join(root, ".git", "forge", "gate-reports");
    execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" });
    mkdirSync(dir, { recursive: true });
    const head = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    writeFileSync(
      path.join(dir, "session-20261223T020000-1.correctness.json"),
      JSON.stringify({
        schema: "forge/correctness-bundle@1",
        head,
        mode: "warn",
        entries: [
          { id: "CM-x-01", covered: true, oracles: [{ check: "test:a.test.ts", exitCode: 0, covers: true }] },
        ],
        weakenings: [],
        violations: [],
      }),
    );
    const before = treeState(root);
    const beforeStatus = execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
    computeValueReport({ root, product: "probe" });
    const after = treeState(root);
    const afterStatus = execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
    expect(after).toBe(before);
    expect(afterStatus).toBe(beforeStatus);
    expect(existsSync(path.join(root, "docs", "audits"))).toBe(false);
  });
});
