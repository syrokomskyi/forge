/*
<MODULE_CONTRACT>
<purpose>RFC-0096 AC-1: the claim scan starts a constant number of git
processes independent of the commit count N in base..head.</purpose>
<non-goals><item>Verdict correctness is AC-3's parity probe.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0096: AC-1 probe</item>
</CHANGE_SUMMARY>
*/

import { afterEach, describe, expect, it } from "vitest";

import { evaluateTerminalRfcDelta } from "../review-evidence-gate.ts";
import { createOriginGit } from "../verification-origin.ts";
import { commit, continuumShape, makeRepo, type FixtureRepo } from "./terminal-fixtures.ts";
import { countingGit, emptyCounts, type ConsultCounts } from "./batched-counting.ts";

let fixture: FixtureRepo | undefined;
afterEach(() => {
  fixture?.cleanup();
  fixture = undefined;
});

async function countsFor(n: number): Promise<ConsultCounts> {
  fixture?.cleanup();
  fixture = makeRepo(continuumShape());
  for (let i = 0; i < n; i++) {
    commit(fixture.repo, `feat: work ${i}\n\nX-RFC: RFC-0004\n`, { [`f${i}.txt`]: `${i}\n` });
  }
  const counts = emptyCounts();
  const git = countingGit(createOriginGit(fixture.repo), counts);
  const result = await evaluateTerminalRfcDelta(git, "develop", "HEAD");
  expect(result.unverifiable).toBe(false);
  expect(result.scan.unverifiable).toBe(false);
  return counts;
}

describe("RFC-0096 AC-1: claim scan process count is constant in N", () => {
  it("a 5-commit range starts zero per-commit claim reads and exactly one batched claims consult", async () => {
    const counts = await countsFor(5);
    expect(counts.perCommitClaims).toBe(0);
    expect(counts.batchedClaims).toBe(1);
  }, 60_000);

  it("the claims-related consult count is identical for 5 and 25 commits", async () => {
    const small = await countsFor(5);
    const large = await countsFor(25);
    expect(large.perCommitClaims).toBe(0);
    expect(large.batchedClaims).toBe(1);
    expect(large.batchedClaims).toBe(small.batchedClaims);
    expect(large.perCommitClaims).toBe(small.perCommitClaims);
  }, 120_000);
});
