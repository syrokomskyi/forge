/*
<MODULE_CONTRACT>
<purpose>RFC-0089 AC-5: one branch drafts, accepts, implements, stamps and
reviews an RFC whose promoted criteria carry rfc-ac manifest entries — the
stamp's promotion gate (RFC-IMP-16, judged through rfc.implement.stamp) and the
integration correctness gate (CORR-03) both pass on that branch.</purpose>
<non-goals>
  <item>The rest of the stamp ceremony (verification envelopes, metrics) is outside this probe: the stamp is asserted not to refuse on RFC-IMP-16, the rule that used to contradict CORR-03.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0089: AC-5 probe</item>
</CHANGE_SUMMARY>
*/

import { afterEach, describe, expect, it } from "vitest";

import type { ForgeCommandInput, ForgeRuntimeContext } from "../../../src/types.ts";
import { runRfcImplementStamp } from "../../rfc/handlers/implement-stamp.ts";
import { evaluatePromotesGate } from "../../rfc/handlers/implement-stamp-promotes.ts";
import { runCorrectnessGate } from "./run.ts";
import { makeGateFixture, manifestWith, RFC_ENTRY, REVIEW_PATH, reviewReport, type GateFixture } from "./tests/gate-fixture.ts";

const fixtures: GateFixture[] = [];
afterEach(() => fixtures.splice(0).forEach((f) => f.cleanup()));

const RFC_FILE = "docs/rfcs/rfc-0007-promotes.md";

const rfc = (status: "draft" | "accepted" | "implemented") => `---
id: RFC-0007
title: "Promotes on the same branch"
status: ${status}
kind: command
scope: workspace
owners:
  - architecture
reviewers:
  - human:tester
createdAt: 2026-10-01
updatedAt: 2026-10-01
promotes: [AC-1]
---

# RFC-0007

## Acceptance criteria

- [${status === "implemented" ? "x" : " "}] AC-1: THE dispatch SHALL keep one opener (evidence: test:test/dispatch.oracle.ts)
`;

const quiet = (root: string) =>
  ({
    workspaceRoot: root,
    logger: { info: () => {}, warn: () => {}, error: () => {}, section: () => {}, success: () => {} },
    outputFormat: "json",
    dryRun: false,
  }) as unknown as ForgeRuntimeContext;

describe("RFC-0089 AC-5: RFC-IMP-16 and CORR-03 are satisfiable on one branch", () => {
  it("the stamp sees the worktree entries and the gate admits the reviewed RFC", async () => {
    const f = makeGateFixture({ mode: "enforce" });
    fixtures.push(f);

    f.write(RFC_FILE, rfc("draft"));
    f.commit("rfc: draft RFC-0007");
    f.write(RFC_FILE, rfc("accepted"));
    f.commit("rfc: accept RFC-0007\n\nX-RFC: RFC-0007");
    f.write("docs/correctness.yaml", manifestWith(RFC_ENTRY("RFC-0007/AC-1")));
    const implementation = f.commit("implement: RFC-0007 manifest entry\n\nX-RFC: RFC-0007");

    // The stamp's promotion gate passes on the worktree entries …
    const promotes = evaluatePromotesGate({ targetId: "RFC-0007", frontmatter: { promotes: ["AC-1"] }, workspaceRoot: f.root });
    expect(promotes.errors).toEqual([]);
    const stamp = await runRfcImplementStamp(
      { argv: [], flags: { id: "RFC-0007", "implementation-commit": implementation, "no-repair": true, "dry-run": true } } as unknown as ForgeCommandInput,
      quiet(f.root),
    );
    expect((stamp.data?.violations ?? []).map((v) => v.rule)).not.toContain("RFC-IMP-16");

    // … the stamp flips the status, the review closes the branch …
    f.write(RFC_FILE, rfc("implemented"));
    const candidate = f.commit("rfc: stamp RFC-0007 implemented");
    f.write(REVIEW_PATH, reviewReport("RFC-0007", candidate));
    f.commit("docs: independent review of RFC-0007");

    // … and the integration correctness gate admits the RFC the base never had.
    const out = await runCorrectnessGate(f.root, { base: f.base, bundleDir: `${f.root}/.bundles` });
    if (!out.ok) throw new Error(out.usageError);
    expect(out.result.violations.filter((v) => v.message.includes("CORR-03"))).toEqual([]);
    expect(out.result.admittedBranchRfcs).toEqual([{ rfcId: "RFC-0007", resolvedAt: "head-reviewed", review: REVIEW_PATH, refs: 1 }]);
    expect(out.result.status).toBe("pass");
  }, 60_000);

  it("control: without the manifest entry the same stamp still refuses RFC-IMP-16", async () => {
    const f = makeGateFixture({ mode: "enforce" });
    fixtures.push(f);
    f.write(RFC_FILE, rfc("accepted"));
    const implementation = f.commit("implement: RFC-0007 without an entry\n\nX-RFC: RFC-0007");
    const stamp = await runRfcImplementStamp(
      { argv: [], flags: { id: "RFC-0007", "implementation-commit": implementation, "no-repair": true, "dry-run": true } } as unknown as ForgeCommandInput,
      quiet(f.root),
    );
    expect((stamp.data?.violations ?? []).map((v) => v.rule)).toContain("RFC-IMP-16");
  }, 60_000);
});
