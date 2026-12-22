/*
<MODULE_CONTRACT>
<purpose>RFC-0088 AC-5: the FLOW-INT-22 fixHint names the offending commit and
the remedy for its shape, and never the old "restore the terminal RFC
artifact" advice — judged through the integration preflight evaluation that
both the dry-run and the real run use.</purpose>
<non-goals>
  <item>Revert classification is covered by rfc-artifact-delta-revert.posix.test.ts.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0088: AC-5 probe</item>
</CHANGE_SUMMARY>
*/

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { evaluateIntegrationPreflight } from "../integration-preflight.ts";
import { terminalViolationFixHint } from "../../rfc/review-evidence-gate.ts";
import { commit, continuumShape, makeRepo, revert, rfcPath, sh, type FixtureRepo } from "../../rfc/tests/terminal-fixtures.ts";

const OLD_HINT = "restore the terminal RFC artifact";
const BRANCH = "auto/session-261222-01-fixture";
let fixture: FixtureRepo | undefined;
afterEach(() => {
  fixture?.cleanup();
  fixture = undefined;
});

function editTerminal(repo: string): string {
  const original = sh(repo, ["show", `HEAD:${rfcPath("RFC-0004")}`]) + "\n";
  return commit(repo, "fix: edit RFC-0004\n\nX-RFC: RFC-0004\n", {
    [rfcPath("RFC-0004")]: original.replace("THE preview SHALL show the listing", "THE card SHALL be the listing"),
  });
}

async function reviewGate(repo: string) {
  const evaluation = await evaluateIntegrationPreflight({ worktree: repo, branch: BRANCH, io: ambientIo, base: "develop" });
  return evaluation.gates.find((g) => g.gate === "review-evidence");
}

describe("RFC-0088 AC-5: FLOW-INT-22 fixHint", () => {
  it("names the offending commit and the git revert remedy", async () => {
    fixture = makeRepo(continuumShape(), BRANCH);
    const edit = editTerminal(fixture.repo);
    const gate = await reviewGate(fixture.repo);
    expect(gate?.verdict).toBe("refuse");
    expect(gate?.ruleId).toBe("FLOW-INT-22");
    expect(gate?.fixHint).toContain(`git revert ${edit.slice(0, 12)}`);
    expect(gate?.fixHint).toContain("replaces:");
    expect(gate?.fixHint).not.toContain(OLD_HINT);
  }, 30_000);

  it("names the inexact revert when one exists", async () => {
    fixture = makeRepo(continuumShape(), BRANCH);
    const edit = editTerminal(fixture.repo);
    sh(fixture.repo, ["revert", "--no-commit", edit]);
    const undo = commit(fixture.repo, `Revert\n\nThis reverts commit ${edit}.\n`, { "packages/app/src/index.ts": "export const x = 5;\n" });
    const gate = await reviewGate(fixture.repo);
    expect(gate?.ruleId).toBe("FLOW-INT-22");
    expect(gate?.fixHint).toContain(`at ${undo.slice(0, 12)} is not the exact inverse of ${edit.slice(0, 12)}`);
  }, 30_000);

  it("a verified revert leaves a FLOW-INT-22 warning instead of a refusal", async () => {
    fixture = makeRepo(continuumShape(), BRANCH);
    revert(fixture.repo, editTerminal(fixture.repo));
    const gate = await reviewGate(fixture.repo);
    expect(gate?.verdict).toBe("warn");
    expect(gate?.ruleId).toBe("FLOW-INT-22");
  }, 30_000);

  it("the old advice is gone from both refusal sites", () => {
    expect(terminalViolationFixHint([])).not.toContain(OLD_HINT);
    for (const rel of ["../integration-preflight.ts", "../handlers/flow-integrate.ts"]) {
      expect(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8")).not.toContain(OLD_HINT);
    }
  });
});
