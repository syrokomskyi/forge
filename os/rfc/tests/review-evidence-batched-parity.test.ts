/*
<MODULE_CONTRACT>
<purpose>RFC-0096 AC-3/AC-4: the batched evaluation returns results
byte-identical to the per-commit evaluation over fixtures with merges,
renames, revert pairs, empty commits and trailer variants; separator bytes in
commit content or a failed batched read fail closed into the per-commit path
with identical results.</purpose>
<non-goals><item>Process-count assertions live in the AC-1/AC-2 probes.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0096: AC-3/AC-4 probes</item>
</CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

import { evaluateTerminalRfcDelta, type TerminalRfcDeltaResult } from "../review-evidence-gate.ts";
import { createOriginGit } from "../verification-origin.ts";
import { commit, continuumShape, makeRepo, revert, rfcPath, sh, type FixtureRepo } from "./terminal-fixtures.ts";
import { countingGit, emptyCounts } from "./batched-counting.ts";

let fixture: FixtureRepo | undefined;
afterEach(() => {
  fixture?.cleanup();
  fixture = undefined;
});

/** Deep-comparable projection of the evaluation result. */
function project(result: TerminalRfcDeltaResult): unknown {
  return JSON.parse(JSON.stringify({
    blocking: result.blocking,
    reverted: result.reverted,
    inexactReverts: result.inexactReverts,
    unverifiable: result.unverifiable,
    scan: { verdicts: result.scan.verdicts, unverifiable: result.scan.unverifiable, terminalIds: result.scan.terminalIds },
  }));
}

async function evaluateBoth(repo: string): Promise<{ batched: unknown; fallback: unknown; batchedCounts: ReturnType<typeof emptyCounts> }> {
  const countsB = emptyCounts();
  const normal = evaluateTerminalRfcDelta(countingGit(createOriginGit(repo), countsB), "develop", "HEAD");
  const countsF = emptyCounts();
  const refused = evaluateTerminalRfcDelta(countingGit(createOriginGit(repo), countsF, { refuseBatch: true }), "develop", "HEAD");
  const [batched, fallback] = await Promise.all([normal, refused]);
  return { batched: project(batched), fallback: project(fallback), batchedCounts: countsB };
}

function buildParityFixture(): void {
  fixture = makeRepo(continuumShape());
  const repo = fixture.repo;
  const rfc = rfcPath("RFC-0004");
  // trailer-variant commits: X-RFC claim, Implements claim, plain work, empty commit
  commit(repo, "feat: plain work", { "f1.txt": "1\n" });
  commit(repo, "feat: edit terminal rfc\n\nX-RFC: RFC-0004\n", { [rfc]: sh(repo, ["show", `HEAD:${rfc}`]) + "\n\nEdit A.\n" });
  commit(repo, "feat: implements claim\n\nImplements: RFC-0004\n", { "f2.txt": "2\n" });
  sh(repo, ["commit", "-q", "--allow-empty", "-m", "chore: empty commit"]);
  // a rename of the RFC document
  const renamed = rfcPath("RFC-0004", "renamed-fixture");
  sh(repo, ["mv", rfc, renamed]);
  sh(repo, ["add", "-A"]);
  sh(repo, ["commit", "-q", "-m", "docs: rename rfc\n\nX-RFC: RFC-0004\n"]);
  // a revert pair: edit then exact git revert
  const edit = commit(repo, "fix: edit again\n\nX-RFC: RFC-0004\n", { [renamed]: sh(repo, ["show", `HEAD:${renamed}`]) + "\n\nEdit B.\n" });
  revert(repo, edit);
  // a merge commit inside the range
  sh(repo, ["checkout", "-q", "-b", "side-branch"]);
  commit(repo, "feat: side work", { "side.txt": "s\n" });
  sh(repo, ["checkout", "-q", "auto/session-261222-01-fixture"]);
  commit(repo, "feat: main work", { "main.txt": "m\n" });
  sh(repo, ["merge", "-q", "--no-ff", "side-branch", "-m", "merge: side branch"]);
}

describe("RFC-0096 AC-3: batched evaluation is byte-identical to per-commit", () => {
  it("merges, renames, revert pairs, empty commits and trailer variants produce identical verdicts on both paths", async () => {
    buildParityFixture();
    const { batched, fallback, batchedCounts } = await evaluateBoth(fixture!.repo);
    // the batched path really engaged (no per-commit fallbacks for linear commits)
    expect(batchedCounts.batchedClaims).toBe(1);
    expect(batchedCounts.batchedDeltas).toBe(1);
    expect(batchedCounts.perCommitClaims).toBe(0);
    expect(batched).toEqual(fallback);
  }, 120_000);

  it("a zero-parent commit inside the range (merged orphan) reproduces the exact unverifiable behaviour on both paths", async () => {
    fixture = makeRepo(continuumShape(), "session-x");
    const repo = fixture.repo;
    // An orphan branch merged in puts a genuinely parentless commit inside
    // base..head: the legacy `diff <c>^ <c>` read fails for it, so both paths
    // must flag unverifiable and emit no verdicts for that commit. The branch
    // is named explicitly — `checkout -` after an unborn orphan resolves
    // unpredictably (it landed on develop in the first fixture build).
    sh(repo, ["checkout", "-q", "--orphan", "orphan-line"]);
    sh(repo, ["rm", "-q", "-rf", "."]);
    commit(repo, "orphan root work", { "orphan.txt": "o\n" });
    sh(repo, ["checkout", "-q", "session-x"]);
    commit(repo, "feat: session work before merge", { "pre.txt": "p\n" });
    sh(repo, ["merge", "-q", "--no-ff", "--allow-unrelated-histories", "orphan-line", "-m", "merge: orphan line"]);
    const countsB = emptyCounts();
    const result = await evaluateTerminalRfcDelta(countingGit(createOriginGit(repo), countsB), "develop", "HEAD");
    const countsF = emptyCounts();
    const refused = await evaluateTerminalRfcDelta(countingGit(createOriginGit(repo), countsF, { refuseBatch: true }), "develop", "HEAD");
    // The zero-parent commit makes both paths unverifiable identically, and
    // the batched path must NOT have consumed the add-vs-empty stream as a diff.
    expect(result.unverifiable).toBe(true);
    expect(project(result)).toEqual(project(refused));
  }, 120_000);
});

describe("RFC-0096 AC-4: hostile content fails closed into the per-commit path", () => {
  it("a commit body carrying separator control bytes falls back scan-wide and stays byte-identical", async () => {
    fixture = makeRepo(continuumShape());
    const repo = fixture.repo;
    // git stores control bytes verbatim — plant 0x1e and 0x1f in the message.
    execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "feat: hostile\x1e\x1fbody\n\nX-RFC: RFC-0004\n"], {
      cwd: repo,
      env: { ...process.env, GIT_AUTHOR_NAME: "F", GIT_AUTHOR_EMAIL: "f@f", GIT_COMMITTER_NAME: "F", GIT_COMMITTER_EMAIL: "f@f" },
    });
    const countsB = emptyCounts();
    const git = countingGit(createOriginGit(repo), countsB);
    const result = await evaluateTerminalRfcDelta(git, "develop", "HEAD");
    const countsF = emptyCounts();
    const refused = await evaluateTerminalRfcDelta(countingGit(createOriginGit(repo), countsF, { refuseBatch: true }), "develop", "HEAD");
    // framing validation rejected the forged stream: the scan fell back to
    // per-commit reads even though nothing refused the batch.
    expect(countsB.perCommitClaims).toBeGreaterThan(0);
    expect(project(result)).toEqual(project(refused));
  }, 120_000);
});

describe("RFC-0096 review findings: transport-envelope parity", () => {
  it("a blob exceeding the legacy 32 MiB show envelope reads as null on both paths", async () => {
    fixture = makeRepo(continuumShape());
    const repo = fixture.repo;
    const rfc = rfcPath("RFC-0004");
    // 34 MiB RFC document: cat-file's 128 MiB aggregate envelope can read it,
    // but the legacy per-spawn 32 MiB cap cannot — the batched path must
    // reproduce the null, not the content.
    const huge = `${sh(repo, ["show", `HEAD:${rfc}`])}\n\n${"x".repeat(34 * 1024 * 1024)}\n`;
    commit(repo, "docs: inflate rfc\n\nX-RFC: RFC-0004\n", { [rfc]: huge });
    const countsB = emptyCounts();
    const result = await evaluateTerminalRfcDelta(countingGit(createOriginGit(repo), countsB), "develop", "HEAD");
    const countsF = emptyCounts();
    const refused = await evaluateTerminalRfcDelta(countingGit(createOriginGit(repo), countsF, { refuseBatch: true }), "develop", "HEAD");
    expect(project(result)).toEqual(project(refused));
  }, 120_000);

  it("a gitlink at an RFC-shaped position keeps the legacy per-spec presentation read on both paths", async () => {
    fixture = makeRepo(continuumShape());
    const repo = fixture.repo;
    const rfc = rfcPath("RFC-0004");
    // Replace the RFC document with a gitlink entry (mode 160000) pointing at
    // the base commit — cat-file would return raw commit-object bytes where
    // `git show` renders the commit presentation; the batched path must not
    // consume the raw bytes as frontmatter.
    const baseSha = sh(repo, ["rev-parse", "develop"]);
    // Simpler construction: update-index --cacheinfo for the gitlink entry.
    execFileSync("git", ["rm", "-q", "--cached", rfc], { cwd: repo, env: process.env });
    execFileSync("git", ["update-index", "--add", "--cacheinfo", `160000,${baseSha},${rfc}`], { cwd: repo, env: process.env });
    execFileSync("git", ["commit", "-q", "-m", "hostile: gitlink at rfc path\n\nX-RFC: RFC-0004\n"], {
      cwd: repo,
      env: { ...process.env, GIT_AUTHOR_NAME: "F", GIT_AUTHOR_EMAIL: "f@f", GIT_COMMITTER_NAME: "F", GIT_COMMITTER_EMAIL: "f@f" },
    });
    const countsB = emptyCounts();
    const result = await evaluateTerminalRfcDelta(countingGit(createOriginGit(repo), countsB), "develop", "HEAD");
    const countsF = emptyCounts();
    const refused = await evaluateTerminalRfcDelta(countingGit(createOriginGit(repo), countsF, { refuseBatch: true }), "develop", "HEAD");
    expect(project(result)).toEqual(project(refused));
  }, 120_000);
});
