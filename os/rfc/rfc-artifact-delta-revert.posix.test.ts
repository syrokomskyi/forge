/*
<MODULE_CONTRACT>
<purpose>RFC-0088 AC-3/AC-4: a verified git revert clears a terminal RFC
violation (class terminal-reverted, both commits named); partial, inexact,
re-reverted or net-dirty reverts keep it blocking.</purpose>
<non-goals>
  <item>The RFC-0031 classifier classes are covered by rfc-artifact-delta.test.ts.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0088: AC-3/AC-4 probes</item>
</CHANGE_SUMMARY>
*/

import { afterEach, describe, expect, it } from "vitest";

import { evaluateTerminalRfcDelta } from "./review-evidence-gate.ts";
import { analyzeReverts, locateRfcDocument } from "./terminal-delta.ts";
import { createOriginGit } from "./verification-origin.ts";
import { commit, continuumShape, makeRepo, revert, rfcPath, sh, type FixtureRepo } from "./tests/terminal-fixtures.ts";

let fixture: FixtureRepo | undefined;
afterEach(() => {
  fixture?.cleanup();
  fixture = undefined;
});

const RFC = rfcPath("RFC-0004");

function editTerminal(repo: string, message = "fix: edit RFC-0004\n\nX-RFC: RFC-0004\n"): string {
  const original = sh(repo, ["show", `HEAD:${RFC}`]) + "\n";
  return commit(repo, message, { [RFC]: original.replace("THE preview SHALL show the listing", "THE card SHALL be the listing") });
}

async function terminal(repo: string) {
  return evaluateTerminalRfcDelta(createOriginGit(repo), "develop", "HEAD");
}

describe("RFC-0088 AC-3: a verified revert clears the violation", () => {
  it("an exact git revert turns the edit and the trailer claim into terminal-reverted verdicts naming both commits", async () => {
    fixture = makeRepo(continuumShape());
    const edit = editTerminal(fixture.repo);
    expect((await terminal(fixture.repo)).blocking.length).toBe(2);
    const undo = revert(fixture.repo, edit);
    const result = await terminal(fixture.repo);
    expect(result.blocking).toEqual([]);
    // edit (artifact + claim) and the revert commit's inverse artifact delta
    expect(result.reverted.length).toBe(3);
    for (const verdict of result.reverted) {
      expect(verdict.class).toBe("terminal-reverted");
      expect(verdict.blocking).toBe(false);
      expect(verdict.revertPair).toEqual({ reverted: edit, revert: undo });
      expect(verdict.reason).toContain(edit.slice(0, 12));
      expect(verdict.reason).toContain(undo.slice(0, 12));
    }
  });

  it("the net delta is judged from the fork point: a develop-side edit after the fork keeps the revert cleared (review r2 F-8)", async () => {
    fixture = makeRepo(continuumShape());
    const branch = sh(fixture.repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const edit = editTerminal(fixture.repo);
    revert(fixture.repo, edit);
    sh(fixture.repo, ["checkout", "-q", "develop"]);
    const original = sh(fixture.repo, ["show", `HEAD:${RFC}`]) + "\n";
    commit(fixture.repo, "docs: another session backreferences RFC-0004", { [RFC]: original.replace("amendedBy: []", "amendedBy:\n  - RFC-0030") });
    sh(fixture.repo, ["checkout", "-q", branch]);
    const result = await terminal(fixture.repo);
    expect(result.blocking).toEqual([]);
    expect(result.reverted.length).toBe(3);
  });

  it("an unresolvable fork point clears nothing (review r3 F-12)", async () => {
    fixture = makeRepo(continuumShape());
    const edit = editTerminal(fixture.repo);
    revert(fixture.repo, edit);
    const origin = createOriginGit(fixture.repo);
    const noForkPoint = { ...origin, run: (args: string[]) => (args[0] === "merge-base" ? Promise.resolve(null) : origin.run(args)) };
    const result = await evaluateTerminalRfcDelta(noForkPoint, "develop", "HEAD");
    expect(result.reverted).toEqual([]);
    expect(result.blocking.length).toBeGreaterThan(0);
  });

  it("the RFC document lookup never matches a verification envelope (review r2 F-9)", () => {
    const envelope = "docs/rfcs/verification/rfc-0004-preview.yaml";
    const doc = "docs/rfcs/archive/implemented/rfc-0004-preview.md";
    expect(locateRfcDocument([envelope], "RFC-0004")).toBeNull();
    expect(locateRfcDocument([envelope, doc], "RFC-0004")).toBe(doc);
    expect(locateRfcDocument(["docs/rfcs/verification/rfc-0004-preview.md"], "RFC-0004")).toBeNull();
  });

  it("analyzeReverts pairs only exact inverses", async () => {
    fixture = makeRepo(continuumShape());
    const edit = editTerminal(fixture.repo);
    const undo = revert(fixture.repo, edit);
    const analysis = await analyzeReverts((args) => createOriginGit(fixture!.repo).run(args), "develop..HEAD");
    expect(analysis.pairs).toEqual([{ reverted: edit, revert: undo }]);
    expect([...analysis.cleared].sort()).toEqual([edit, undo].sort());
    expect(analysis.inexact).toEqual([]);
  });
});

describe("RFC-0088 AC-4: everything short of an exact revert stays blocking", () => {
  it("a revert that also changes another file is not the exact inverse", async () => {
    fixture = makeRepo(continuumShape());
    const edit = editTerminal(fixture.repo);
    sh(fixture.repo, ["revert", "--no-commit", edit]);
    commit(fixture.repo, `Revert "fix: edit RFC-0004"\n\nThis reverts commit ${edit}.\n`, { "packages/app/src/index.ts": "export const x = 9;\n" });
    const result = await terminal(fixture.repo);
    expect(result.reverted).toEqual([]);
    expect(result.blocking.length).toBeGreaterThanOrEqual(2);
    expect(result.inexactReverts.map((p) => p.reverted)).toEqual([edit]);
    expect(result.blocking.some((v) => v.reason?.includes("not the exact inverse"))).toBe(true);
  });

  it("a hand-written inverse without the revert line is not accepted", async () => {
    fixture = makeRepo(continuumShape());
    const original = sh(fixture.repo, ["show", `HEAD:${RFC}`]) + "\n";
    editTerminal(fixture.repo);
    commit(fixture.repo, "fix: put RFC-0004 back", { [RFC]: original });
    const result = await terminal(fixture.repo);
    expect(result.reverted).toEqual([]);
    expect(result.blocking.length).toBeGreaterThanOrEqual(2);
  });

  it("a revert of the revert re-arms the original violation", async () => {
    fixture = makeRepo(continuumShape());
    const edit = editTerminal(fixture.repo);
    const undo = revert(fixture.repo, edit);
    revert(fixture.repo, undo);
    const result = await terminal(fixture.repo);
    expect(result.blocking.some((v) => v.commit === edit)).toBe(true);
  });

  it("a revert does not clear when the net delta of the terminal RFC is still semantic", async () => {
    fixture = makeRepo(continuumShape());
    const edit = editTerminal(fixture.repo);
    const reworded = sh(fixture.repo, ["show", `HEAD:${RFC}`]) + "\n";
    // a second, unreverted semantic edit keeps the net delta dirty
    commit(fixture.repo, "docs: second edit", { [RFC]: reworded.replace("## Risks\n\nFixture.", "## Risks\n\nChanged in place.") });
    revert(fixture.repo, edit);
    const result = await terminal(fixture.repo);
    expect(result.blocking.some((v) => v.commit === edit)).toBe(true);
    expect(result.reverted.some((v) => v.commit === edit)).toBe(false);
  });
});
