/*
<MODULE_CONTRACT>
<purpose>RFC-0088 AC-1/AC-2: rfc.validate branch-delta rules on throwaway
repositories — V-59 for evidence of a terminal RFC removed by the branch, and
V-60 rendering exactly the FLOW-INT-22 verdicts of the same range.</purpose>
<non-goals>
  <item>Revert clearing is covered by rfc-artifact-delta-revert.posix.test.ts.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0088: AC-1/AC-2 probes</item>
  <item>review r1 F-1/F-2/F-4: whole-corpus delta under --id, merge-base removal, info delta-not-evaluated</item>
</CHANGE_SUMMARY>
*/

import { afterEach, describe, expect, it } from "vitest";

import { runRfcValidate } from "./validate.ts";
import { evaluateIntegrationReviewEvidence } from "../review-evidence-gate.ts";
import type { RfcValidationResult } from "../types.ts";
import { commit, continuumShape, makeRepo, quietContext, rfcDoc, rfcPath, sh, type FixtureRepo } from "../tests/terminal-fixtures.ts";

const TEST_FILE = "packages/app/test/marketplace-preview.test.ts";
let fixture: FixtureRepo | undefined;

afterEach(() => {
  fixture?.cleanup();
  fixture = undefined;
});

async function validate(repo: string, flags: Record<string, string | boolean> = {}): Promise<{ data: RfcValidationResult; exitCode: number }> {
  const result = await runRfcValidate({ argv: [], flags }, quietContext(repo));
  return { data: result.data as RfcValidationResult, exitCode: result.exitCode ?? 0 };
}

const byRule = (data: RfcValidationResult, rule: string) => data.violations.filter((v) => v.rule === rule);

describe("RFC-0088 AC-1: V-59 terminal evidence removed by the delta", () => {
  it("names the RFC, the criterion, the path and the removing commit, and fails", async () => {
    fixture = makeRepo(continuumShape());
    const before = await validate(fixture.repo);
    expect(before.data.delta).toEqual({ evaluated: true, base: "develop" });
    expect(byRule(before.data, "V-59")).toEqual([]);
    const baselineErrors = before.data.violations.filter((v) => v.severity === "error");
    expect(baselineErrors).toEqual([]);

    const deleting = commit(fixture.repo, "implement: drop the preview page", { [TEST_FILE]: null });
    const after = await validate(fixture.repo);
    const v59 = byRule(after.data, "V-59").filter((v) => v.severity === "error");
    expect(v59.map((v) => v.rfcId)).toEqual(["RFC-0004", "RFC-0004"]);
    expect(v59.map((v) => /evidence of (AC-\d+)/.exec(v.message)?.[1]).sort()).toEqual(["AC-12", "AC-13"]);
    for (const v of v59) {
      expect(v.message).toContain(TEST_FILE);
      expect(v.message).toContain(deleting.slice(0, 12));
      expect(v.file).toBe(rfcPath("RFC-0004"));
    }
    expect(after.exitCode).toBe(1);
  });

  it("runs on the whole corpus under --id, reported under the RFC it concerns, and --no-delta skips it", async () => {
    fixture = makeRepo({
      ...continuumShape(),
      [rfcPath("RFC-0009", "other")]: rfcDoc({ id: "RFC-0009", status: "accepted" }),
    });
    commit(fixture.repo, "implement: drop the preview page", { [TEST_FILE]: null });
    expect(byRule((await validate(fixture.repo, { id: "RFC-0004" })).data, "V-59")).toHaveLength(2);
    // The session works on RFC-0009; the violated RFC-0004 is still reported.
    const other = await validate(fixture.repo, { id: "RFC-0009" });
    const otherV59 = byRule(other.data, "V-59");
    expect(otherV59).toHaveLength(2);
    expect(otherV59.every((v) => v.rfcId === "RFC-0004" && v.severity === "error")).toBe(true);
    expect(other.exitCode).toBe(1);
    // Only the integration preflight's per-target call scopes to its id.
    expect(byRule((await validate(fixture.repo, { id: "RFC-0009", "delta-evidence-only": true })).data, "V-59")).toEqual([]);
    const skipped = await validate(fixture.repo, { "no-delta": true });
    expect(byRule(skipped.data, "V-59")).toEqual([]);
    expect(skipped.data.delta).toEqual({ evaluated: false, reason: "--no-delta" });
  });

  it("evidence already missing at the base is a warning, not an error", async () => {
    const shape = continuumShape();
    delete shape[TEST_FILE];
    fixture = makeRepo(shape);
    commit(fixture.repo, "chore: unrelated", { "packages/app/src/index.ts": "export const x = 2;\n" });
    const result = await validate(fixture.repo);
    const v59 = byRule(result.data, "V-59");
    expect(v59.length).toBeGreaterThan(0);
    expect(v59.every((v) => v.severity === "warning")).toBe(true);
  });

  it("an archive relocation of an RFC that names its own path is not removed evidence", async () => {
    const own = rfcPath("RFC-0005", "self");
    fixture = makeRepo({
      [own]: rfcDoc({ id: "RFC-0005", status: "implemented", probes: { "AC-1": own } }).replace("probe: test", "probe: file-exists").replace(`file: "${own}"`, `path: "${own}"`).replace("    expect:\n      exitCode: 0\n", ""),
    });
    const content = sh(fixture.repo, ["show", `HEAD:${own}`]) + "\n";
    commit(fixture.repo, "docs: archive RFC-0005", { [own]: null, [`docs/rfcs/archive/implemented/${own.split("/").pop()}`]: content });
    expect(byRule((await validate(fixture.repo)).data, "V-59")).toEqual([]);
  });

  it("on develop itself the delta is not evaluated and says why in an info diagnostic", async () => {
    fixture = makeRepo(continuumShape());
    sh(fixture.repo, ["checkout", "-q", "develop"]);
    const result = await validate(fixture.repo);
    expect(result.data.delta).toEqual({ evaluated: false, reason: "HEAD is develop — no branch delta" });
    const notEvaluated = byRule(result.data, "delta-not-evaluated");
    expect(notEvaluated).toHaveLength(1);
    expect(notEvaluated[0]!.severity).toBe("info");
    expect(notEvaluated[0]!.message).toContain("HEAD is develop");
    expect(result.exitCode).toBe(0);
  });

  it("evidence develop added after the fork is no branch removal (judged at the merge-base)", async () => {
    fixture = makeRepo(continuumShape());
    const branch = sh(fixture.repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
    commit(fixture.repo, "feat: branch work", { "packages/app/src/index.ts": "export const x = 3;\n" });
    sh(fixture.repo, ["checkout", "-q", "develop"]);
    commit(fixture.repo, "feat: another session lands RFC-0050", {
      [rfcPath("RFC-0050", "other")]: rfcDoc({ id: "RFC-0050", status: "implemented", probes: { "AC-1": "packages/app/test/new.test.ts" } }),
      "packages/app/test/new.test.ts": "export {};\n",
    });
    sh(fixture.repo, ["checkout", "-q", branch]);
    expect(byRule((await validate(fixture.repo)).data, "V-59").filter((v) => v.rfcId === "RFC-0050")).toEqual([]);
    // Control: the same branch deleting evidence that existed at the fork still fails.
    commit(fixture.repo, "implement: drop the preview page", { [TEST_FILE]: null });
    expect(byRule((await validate(fixture.repo)).data, "V-59").filter((v) => v.severity === "error").map((v) => v.rfcId)).toEqual(["RFC-0004", "RFC-0004"]);
  });
});

describe("RFC-0088 AC-2: V-60 mirrors the FLOW-INT-22 verdicts", () => {
  it("a semantic edit and a terminal X-RFC claim become V-60 errors identical to the integration scan", async () => {
    fixture = makeRepo(continuumShape());
    const original = sh(fixture.repo, ["show", `HEAD:${rfcPath("RFC-0004")}`]) + "\n";
    const edit = commit(fixture.repo, "fix: RFC-0004 AC-12 follows the new page\n\nX-RFC: RFC-0004\n", {
      [rfcPath("RFC-0004")]: original.replace("THE preview SHALL show the listing", "THE card SHALL be the listing"),
    });
    const result = await validate(fixture.repo);
    const v60 = byRule(result.data, "V-60").filter((v) => v.severity === "error");
    const gate = await evaluateIntegrationReviewEvidence({ workspaceRoot: fixture.repo, base: "develop", head: "HEAD", reviewsDir: "docs/reviews" });
    expect(gate.terminalViolations.length).toBe(2);
    expect(v60).toHaveLength(gate.terminalViolations.length);
    for (const verdict of gate.terminalViolations) {
      expect(v60.some((v) => v.rfcId === verdict.rfcId && v.message.includes(verdict.commit.slice(0, 12)) && v.message.includes(verdict.reason!))).toBe(true);
    }
    expect(v60.every((v) => v.message.includes(edit.slice(0, 12)) && v.message.includes("FLOW-INT-22"))).toBe(true);
    expect(result.exitCode).toBe(1);
  });

  it("an append-only amendedBy backreference stays lifecycle bookkeeping", async () => {
    fixture = makeRepo(continuumShape());
    const original = sh(fixture.repo, ["show", `HEAD:${rfcPath("RFC-0004")}`]) + "\n";
    commit(fixture.repo, "docs: backreference", {
      [rfcPath("RFC-0004")]: original.replace("amendedBy: []", "amendedBy:\n  - RFC-0020"),
    });
    expect(byRule((await validate(fixture.repo)).data, "V-60").filter((v) => v.severity === "error")).toEqual([]);
  });
});
