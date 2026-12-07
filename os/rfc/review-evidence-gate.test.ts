/*
<MODULE_CONTRACT>
<purpose>Tests for RFC-0029 integration review evidence detection: explicit
implementation commits, RFC+implementation-surface inference, docs-only exemption,
and fail-closed unverifiable git evidence.</purpose>
<non-goals><item>Frontmatter verdict semantics are covered by implement-stamp-independent-review.test.ts.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0029: implemented-archive detection regression test</item>  <item>RFC-0029: integration review evidence gate tests</item>  <item>RFC-0029: X-RFC trailer and prose-mention detection tests</item>
</CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";

import type { OriginGit } from "./verification-origin.ts";
import { detectRfcImplementationIds, evaluateIntegrationReviewEvidence } from "./review-evidence-gate.ts";

function gitFor(opts: { log?: string | null; diff?: string | null; files?: Record<string, string> }): OriginGit {
  return {
    run: async (args: string[]) => {
      if (args[0] === "log") return opts.log === undefined ? "" : opts.log;
      if (args[0] === "rev-list") return "\n";
      if (args[0] === "ls-tree" && args[1] === "-r" && args[4] === "docs/rfcs") return "\n";
      if (args[0] === "diff") return opts.diff === undefined ? "" : opts.diff;
      if (args[0] === "ls-tree") return `${Object.keys(opts.files ?? {}).join("\n")}\n`;
      if (args[0] === "show") return opts.files?.[String(args[1] ?? "").replace(/^HEAD:/, "")] ?? null;
      return null;
    },
  };
}

describe("detectRfcImplementationIds", () => {
  it("detects explicit implement subjects", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({ log: "implement: RFC-0028 — federate frictions\nfix: unrelated\n", diff: "" }),
      "base",
      "HEAD",
    );
    expect(res).toEqual({ ids: ["RFC-0028"], unverifiable: false });
  });


  it("parses implement subjects in later terminator-framed git log records", async () => {
    const log = "chore: review evidence\n\x1e\nimplement: RFC-0029 — review truth\n\x1e\n";
    const res = await detectRfcImplementationIds(gitFor({ log, diff: "" }), "base", "HEAD");
    expect(res.ids).toEqual(["RFC-0029"]);
  });

  it("detects an RFC artifact changed together with implementation surfaces", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({
        log: "feat: federate friction ownership\n",
        diff: "docs/rfcs/rfc-0028-federate.md\npackages/forge/os/friction/types.ts\n",
      }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual(["RFC-0028"]);
  });

  it("detects an implemented-archive RFC artifact changed with implementation surfaces", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({
        log: "feat: federate friction ownership\n",
        diff: "docs/rfcs/archive/implemented/rfc-0028-federate.md\npackages/forge/os/friction/types.ts\n",
      }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual(["RFC-0028"]);
  });

  it("detects every RFC id in a multi-RFC implement subject", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({ log: "implement: RFC-0028 RFC-0029 — federation and review truth\n", diff: "" }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual(["RFC-0028", "RFC-0029"]);
  });

  it("detects feat-prefixed implementation subjects with an RFC id", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({ log: "feat: RFC-0028 federate friction ownership\n", diff: "" }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual(["RFC-0028"]);
  });

  it("detects ordinary feat commits through an X-RFC trailer", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({ log: "feat: federate friction ownership\n\nX-RFC: RFC-0028\n", diff: "" }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual(["RFC-0028"]);
  });

  it("does not treat a prose RFC mention without implement shape or X-RFC trailer as implementation", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({ log: "docs: discuss RFC-0028 rollout\n", diff: "" }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual([]);
  });

  it("treats consumer src/ dependency and script surfaces as implementation", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({
        log: "feat: implement contract\n",
        diff: "docs/rfcs/rfc-0028-federate.md\nsrc/index.ts\npackage.json\n",
      }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual(["RFC-0028"]);
  });

  it("does not require review evidence for docs-only RFC authoring", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({ log: "docs: draft RFC\n", diff: "docs/rfcs/rfc-0028-federate.md\n" }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual([]);
  });

  it("fails closed when the branch delta cannot be read", async () => {
    const res = await detectRfcImplementationIds(gitFor({ log: null, diff: null }), "base", "HEAD");
    expect(res.unverifiable).toBe(true);
  });
});

describe("evaluateIntegrationReviewEvidence", () => {
  it("reports the independent-review failure for a detected RFC", async () => {
    const res = await evaluateIntegrationReviewEvidence({
      workspaceRoot: "/unused",
      base: "base",
      head: "HEAD",
      reviewsDir: "docs/reviews",
      git: gitFor({
        log: "implement: RFC-0028 — federate frictions\n",
        diff: "packages/forge/os/friction/types.ts\n",
        files: {},
      }),
    });
    expect(res.required).toEqual(["RFC-0028"]);
    expect(res.failures).toHaveLength(1);
    expect(res.failures[0]!.rfcId).toBe("RFC-0028");
    expect(res.failures[0]!.message).toContain("no committed independent fo-review report");
  });
});
