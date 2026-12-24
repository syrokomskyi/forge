/*
<MODULE_CONTRACT>
<purpose>RFC-0096 AC-2: the RFC artifact delta scan starts a constant number
of git processes independent of the commit count N for a merge-free range,
plus one blob batch consult.</purpose>
<non-goals><item>Merge routing is covered by the AC-3 parity probe.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0096: AC-2 probe</item>
</CHANGE_SUMMARY>
*/

import { afterEach, describe, expect, it } from "vitest";

import { classifyRfcArtifactDelta, scanRfcArtifactDeltas } from "../rfc-artifact-delta.ts";
import { createOriginGit } from "../verification-origin.ts";
import { commit, continuumShape, makeRepo, rfcPath, sh, type FixtureRepo } from "./terminal-fixtures.ts";
import { countingGit, emptyCounts, type ConsultCounts } from "./batched-counting.ts";

let fixture: FixtureRepo | undefined;
afterEach(() => {
  fixture?.cleanup();
  fixture = undefined;
});

async function countsFor(n: number): Promise<{ counts: ConsultCounts; verdictCount: number }> {
  fixture?.cleanup();
  fixture = makeRepo(continuumShape());
  const rfc = rfcPath("RFC-0004");
  for (let i = 0; i < n; i++) {
    const original = sh(fixture.repo, ["show", `HEAD:${rfc}`]);
    commit(fixture.repo, `feat: edit ${i}`, { [rfc]: `${original}\n\nEdit ${i}.\n` });
  }
  const counts = emptyCounts();
  const git = countingGit(createOriginGit(fixture.repo), counts);
  const result = await scanRfcArtifactDeltas(git, "develop", "HEAD", classifyRfcArtifactDelta);
  expect(result.unverifiable).toBe(false);
  return { counts, verdictCount: result.verdicts.length };
}

describe("RFC-0096 AC-2: delta scan process count is constant in N", () => {
  it("an 8-commit range starts zero per-commit diffs, exactly one batched delta consult, and one blob batch", async () => {
    const { counts, verdictCount } = await countsFor(8);
    expect(verdictCount).toBe(8);
    expect(counts.perCommitDiffs).toBe(0);
    expect(counts.batchedDeltas).toBe(1);
    // Content reads ride showMany — one extra consult for the range specs,
    // zero per-group `git show` spawns.
    expect(counts.shows).toBe(0);
    expect(counts.showManyConsults).toBeGreaterThanOrEqual(1);
    expect(counts.showManyConsults).toBeLessThanOrEqual(2);
  }, 60_000);

  it("the delta-scan consult count is identical for 4 and 16 commits", async () => {
    const small = await countsFor(4);
    const large = await countsFor(16);
    expect(large.counts.perCommitDiffs).toBe(0);
    expect(large.counts.batchedDeltas).toBe(1);
    expect(large.counts.batchedDeltas).toBe(small.counts.batchedDeltas);
    expect(large.counts.showManyConsults).toBe(small.counts.showManyConsults);
  }, 120_000);
});
