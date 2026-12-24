/*
<MODULE_CONTRACT>
<purpose>RFC-0094 AC-3/AC-4: the implementation-range history walk runs once
per distinct RFC file and head; a memoised unreadable read is reported
unreadable for every consumer and never retried within the run.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0094: origin memoisation acceptance probes</item>
</CHANGE_SUMMARY>
*/
// test-adjacency: central — exercises runCorrectnessGate origin memoisation directly

import { rmSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { runCorrectnessGate } from "./run.ts";
import { GateRepo } from "./repo.ts";
import { makeGateFixture, manifestWith } from "./tests/gate-fixture.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("RFC-0094 AC-3: one implementation-range walk per distinct RFC file and head", () => {
  it("two entries citing RFC-0001 and one citing RFC-0002 run exactly two walks", async () => {
    const f = makeGateFixture({});
    dirs.push(f.root);
    f.write(
      "docs/rfcs/rfc-0001-alpha.md",
      "---\nid: RFC-0001\nstatus: accepted\n---\n## Acceptance criteria\n\n- [ ] AC-1: x (evidence: probe:AC-1)\n",
    );
    f.write(
      "docs/rfcs/rfc-0002-beta.md",
      "---\nid: RFC-0002\nstatus: accepted\n---\n## Acceptance criteria\n\n- [ ] AC-1: x (evidence: probe:AC-1)\n",
    );
    // A second oracle file with NO review record — the reviewed dispatch
    // oracle returns verified before the rfc-ac branch, so the requirement
    // path must be exercised through an unreviewed file.
    f.write("test/unreviewed.oracle.ts", "export {};\n");
    // The RFCs resolve at the integration base — so the base is the commit
    // that carries them, and the manifest entries land on top of it.
    const rfcBase = f.commit("rfcs");
    const rfcEntry = (ref: string, id: string) => `  - id: ${id}
    source: rfc-ac
    ref: ${ref}
    seam: other
    anchors: [INV-dispatch-01]
    oracles:
      - check: test:test/unreviewed.oracle.ts
        substrate: L0\n`;
    f.write(
      "docs/correctness.yaml",
      manifestWith(rfcEntry("RFC-0001/AC-1", "CM-rfc-a") + rfcEntry("RFC-0001/AC-1", "CM-rfc-b") + rfcEntry("RFC-0002/AC-1", "CM-rfc-c")),
    );
    f.commit("entries");
    const out = await runCorrectnessGate(f.root, {
      base: rfcBase,
      bundleDir: path.join(f.root, ".bundles"),
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const walks = out.bundle.cost?.gitReadsByOp?.["resolveImplementationRange"] ?? 0;
    expect(walks, "one history walk per distinct RFC file — not per citing entry").toBe(2);
    expect(out.bundle.cost?.gitReadsMemoised ?? 0).toBeGreaterThan(0);
    f.cleanup();
  });
});

describe("RFC-0094 AC-4: memoised unreadable is never retried within the run", () => {
  it("two reads of one failing key flag once and answer null to every caller", async () => {
    const f = makeGateFixture({});
    dirs.push(f.root);
    const repo = new GateRepo(f.root);
    // `git log -1 <sha>` of a commit that does not exist fails — an unreadable read.
    const missing = "0".repeat(40);
    const first = await repo.commitBody(missing);
    const second = await repo.commitBody(missing);
    expect(first).toBeNull();
    expect(second).toBeNull();
    const flags = repo.unreadableReads.filter((l) => l.includes("log -1"));
    expect(flags.length, "the failing read flags once per unique key — never re-attempted").toBe(1);
    // A real read still executes — the memo did not collapse distinct keys.
    const head = f.git(["rev-parse", "HEAD"]);
    expect(await repo.commitBody(head)).not.toBeNull();
    f.cleanup();
  });
});
