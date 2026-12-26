/*
<MODULE_CONTRACT>
<purpose>RFC-0099 AC-1/AC-2/AC-4/AC-6: before the integration rebase the
review-evidence and terminal-RFC gates judge only what the branch itself
changed (merge-base, not two-dot), never advise `git revert` of a merge
commit, and keep refusing the branch's own terminal mutations and unreviewed
RFC work.</purpose>
<non-goals>
  <item>The flow.integrate dry-run surfaces are covered by flow-integrate-dry-run-pre-rebase.posix.test.ts.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0099: AC-1/AC-2/AC-4/AC-6 probes</item>
</CHANGE_SUMMARY>
*/

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createOriginGit } from "../verification-origin.ts";
import { evaluateIntegrationReviewEvidence, terminalViolationFixHint } from "../review-evidence-gate.ts";
import type { RfcArtifactDeltaVerdict } from "../rfc-artifact-delta.ts";
import { commit, continuumShape, makeRepo, rfcDoc, rfcPath, sh, type FixtureRepo } from "./terminal-fixtures.ts";

const BRANCH = "auto/session-261226-01-pre-rebase";
const repos: FixtureRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
});

/** develop with a terminal RFC-0004 and an accepted RFC-0020; the session branch carries one code commit. */
function branchedRepo(): FixtureRepo {
  const fixture = makeRepo(
    {
      ...continuumShape(),
      [rfcPath("RFC-0020")]: rfcDoc({ id: "RFC-0020", status: "accepted" }),
    },
    BRANCH,
  );
  repos.push(fixture);
  commit(fixture.repo, "fix: tighten the preview", { "packages/app/src/index.ts": "export const x = 2;\n" });
  return fixture;
}

/** Move develop with `files`, then return to the session branch. */
function onDevelop(repo: string, message: string, files: Record<string, string | null>): string {
  sh(repo, ["checkout", "-q", "develop"]);
  const sha = commit(repo, message, files);
  sh(repo, ["checkout", "-q", BRANCH]);
  return sha;
}

function evaluate(repo: string) {
  return evaluateIntegrationReviewEvidence({ workspaceRoot: repo, base: "develop", head: "HEAD", reviewsDir: "docs/reviews", git: createOriginGit(repo) });
}

function rewordedRfc0004(repo: string): string {
  return readFileSync(join(repo, rfcPath("RFC-0004")), "utf8").replace("THE preview SHALL show the listing", "THE card SHALL be the listing");
}

describe("RFC-0099 AC-1: develop-only RFC changes need no branch review", () => {
  it("RFCs develop accepted or edited after the fork are neither required nor refused", async () => {
    const { repo } = branchedRepo();
    onDevelop(repo, "docs(rfcs): accept RFC-0038 and amend RFC-0020", {
      [rfcPath("RFC-0038")]: rfcDoc({ id: "RFC-0038", status: "accepted" }),
      [rfcPath("RFC-0020")]: rfcDoc({ id: "RFC-0020", status: "accepted", title: "RFC-0020 edited on develop" }),
    });
    const result = await evaluate(repo);
    expect(result.unverifiable).toBe(false);
    expect(result.required).not.toContain("RFC-0038");
    expect(result.required).not.toContain("RFC-0020");
    expect(result.failures.filter((f) => f.rfcId === "RFC-0038" || f.rfcId === "RFC-0020")).toEqual([]);
    expect(result.failures).toEqual([]);
  });
});

describe("RFC-0099 AC-2: a terminal RFC develop stamped is not the branch's mutation", () => {
  it("raises no terminal violation for the branch", async () => {
    const { repo } = branchedRepo();
    onDevelop(repo, "chore(rfcs): stamp RFC-0020 implemented", {
      [rfcPath("RFC-0020")]: rfcDoc({ id: "RFC-0020", status: "implemented" }),
    });
    onDevelop(repo, "docs(rfcs): reword terminal RFC-0004 on develop", { [rfcPath("RFC-0004")]: rewordedRfc0004(repo) });
    const result = await evaluate(repo);
    expect(result.terminalViolations).toEqual([]);
    expect(result.required).not.toContain("RFC-0020");
    expect(result.failures).toEqual([]);
  });
});

describe("RFC-0099 AC-4: no revert advice for a merge commit", () => {
  const violation = (commitSha: string): RfcArtifactDeltaVerdict => ({
    rfcId: "RFC-0004",
    commit: commitSha,
    paths: [rfcPath("RFC-0004")],
    class: "terminal-semantic",
    terminalInBase: true,
    blocking: true,
  });

  it("the hint for a merge-commit violation never contains `git revert` and names the merge", () => {
    const merge = "a".repeat(40);
    const hint = terminalViolationFixHint([violation(merge)], [], [merge]);
    expect(hint).not.toContain("git revert");
    expect(hint).toContain(`${merge.slice(0, 12)} is a merge commit`);
    expect(hint).toContain("flow.integrate rebases the branch onto develop by itself");
  });

  it("a branch that merged develop gets the drop-the-merge hint from the live gate", async () => {
    const { repo } = branchedRepo();
    onDevelop(repo, "docs(rfcs): reword terminal RFC-0004 on develop", { [rfcPath("RFC-0004")]: rewordedRfc0004(repo) });
    sh(repo, ["merge", "--no-ff", "-q", "-m", "Merge develop into the session", "develop"]);
    const mergeSha = sh(repo, ["rev-parse", "HEAD"]);
    const result = await evaluate(repo);
    const mergeViolations = result.terminalViolations.filter((v) => v.commit === mergeSha);
    expect(mergeViolations.length).toBeGreaterThan(0);
    expect(result.mergeCommits).toEqual([mergeSha]);
    const hint = terminalViolationFixHint(result.terminalViolations, result.inexactReverts, result.mergeCommits);
    expect(hint).not.toContain("git revert");
    expect(hint).toContain("merge commit");
    expect(hint).toContain(`${mergeSha.slice(0, 12)}^1`);
  });
});

describe("RFC-0099 AC-6: the branch's own work is judged as before", () => {
  it("a branch-authored semantic edit of a terminal RFC still refuses FLOW-INT-22 with the RFC-0088 revert remedy", async () => {
    const { repo } = branchedRepo();
    onDevelop(repo, "chore: unrelated develop move", { "notes/develop.txt": "moved\n" });
    const edit = commit(repo, "docs: reword RFC-0004 AC-12", { [rfcPath("RFC-0004")]: rewordedRfc0004(repo) });
    const result = await evaluate(repo);
    expect(result.terminalViolations.map((v) => v.commit)).toContain(edit);
    const hint = terminalViolationFixHint(result.terminalViolations, result.inexactReverts, result.mergeCommits);
    expect(hint).toContain(`git revert ${edit.slice(0, 12)}`);
  });

  it("a branch that touches an accepted RFC together with code still needs review evidence for it", async () => {
    const { repo } = branchedRepo();
    onDevelop(repo, "chore: unrelated develop move", { "notes/develop.txt": "moved\n" });
    commit(repo, "docs: refine RFC-0020", { [rfcPath("RFC-0020")]: rfcDoc({ id: "RFC-0020", status: "accepted", title: "refined on the branch" }) });
    const result = await evaluate(repo);
    expect(result.required).toContain("RFC-0020");
    expect(result.failures.some((f) => f.rfcId === "RFC-0020")).toBe(true);
  });
});
