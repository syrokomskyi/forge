/*
<MODULE_CONTRACT>
<purpose>Tests for RFC-0029/RFC-0031 integration review evidence detection: explicit
implementation commits, RFC+implementation-surface inference, docs-only exemption,
and fail-closed unverifiable git evidence.</purpose>
<non-goals><item>Frontmatter verdict semantics are covered by implement-stamp-independent-review.test.ts.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0029: implemented-archive detection regression test</item>
  <item>RFC-0029: integration review evidence gate tests</item>
  <item>RFC-0029: X-RFC trailer and prose-mention detection tests</item>
  <item>RFC-0031: per-commit claim-evidence harness without the bulk-message seam</item>
</CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";

import type { OriginGit } from "./verification-origin.ts";
import { detectRfcImplementationIds, evaluateIntegrationReviewEvidence } from "./review-evidence-gate.ts";

function fakeSha(index: number): string {
  return String(index + 1).padStart(40, "0");
}

function trailingTrailerValues(message: string, key: string): string[] {
  const lines = message.replace(/\r\n/g, "\n").split("\n");
  let start = lines.length;
  while (start > 0 && lines[start - 1]!.trim() === "") start--;
  const end = start;
  while (start > 0 && /^[A-Za-z0-9-]+:\s*.*$/.test(lines[start - 1]!)) start--;
  if (start === end) return [];
  return lines.slice(start, end)
    .filter((line) => line.toLowerCase().startsWith(`${key.toLowerCase()}:`))
    .map((line) => line.slice(line.indexOf(":") + 1).trim());
}

function gitFor(opts: {
  commits?: string[];
  revList?: string | null;
  diff?: string | null;
  files?: Record<string, string>;
}): OriginGit {
  const commits = opts.commits ?? [];
  const shas = commits.map((_, index) => fakeSha(index));
  return {
    run: async (args: string[]) => {
      if (args[0] === "rev-list") {
        if (opts.revList !== undefined) return opts.revList;
        return shas.length === 0 ? "\n" : `${shas.join("\n")}\n`;
      }
      if (args[0] === "log" && args[1] === "-1" && args[2]?.startsWith("--format=")) {
        const sha = args[args.length - 1] ?? "";
        const index = shas.indexOf(sha);
        if (index < 0) return null;
        const message = commits[index]!;
        const subject = message.split("\n", 1)[0] ?? "";
        return `${subject}\x1f${trailingTrailerValues(message, "X-RFC").join("\x00")}\x1f${message}`;
      }
      if (args[0] === "diff" && args[1] === "--name-only") return opts.diff === undefined ? "" : opts.diff;
      if (args[0] === "diff" && args[1] === "--name-status") return "";
      if (args[0] === "ls-tree" && args[1] === "-r" && args[5] === "docs/rfcs") return "\n";
      if (args[0] === "ls-tree") return `${Object.keys(opts.files ?? {}).join("\n")}\n`;
      if (args[0] === "show") return opts.files?.[String(args[1] ?? "").replace(/^HEAD:/, "")] ?? null;
      return null;
    },
  };
}

describe("detectRfcImplementationIds", () => {
  it("detects explicit implement subjects", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({ commits: ["implement: RFC-0028 — federate frictions", "fix: unrelated"], diff: "" }),
      "base",
      "HEAD",
    );
    expect(res).toEqual({ ids: ["RFC-0028"], unverifiable: false });
  });

  it("parses implement subjects in later commits", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({ commits: ["chore: review evidence", "implement: RFC-0029 — review truth"], diff: "" }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual(["RFC-0029"]);
  });

  it("detects an RFC artifact changed together with implementation surfaces", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({
        commits: ["feat: federate friction ownership"],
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
        commits: ["feat: federate friction ownership"],
        diff: "docs/rfcs/archive/implemented/rfc-0028-federate.md\npackages/forge/os/friction/types.ts\n",
      }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual(["RFC-0028"]);
  });

  it("detects every RFC id in a multi-RFC implement subject", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({ commits: ["implement: RFC-0028 RFC-0029 — federation and review truth"], diff: "" }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual(["RFC-0028", "RFC-0029"]);
  });

  it("detects feat-prefixed implementation subjects with an RFC id", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({ commits: ["feat: RFC-0028 federate friction ownership"], diff: "" }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual(["RFC-0028"]);
  });

  it("detects exact conventional-commit rfc scopes", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({ commits: ["feat(rfc-0028): federate friction ownership"], diff: "" }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual(["RFC-0028"]);
  });

  it("detects ordinary feat commits through an X-RFC trailer", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({ commits: ["feat: federate friction ownership\n\nX-RFC: RFC-0028\n"], diff: "" }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual(["RFC-0028"]);
  });

  it("does not treat a prose RFC mention without implement shape or X-RFC trailer as implementation", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({ commits: ["docs: discuss RFC-0028 rollout"], diff: "" }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual([]);
  });

  it("treats consumer src/ dependency and script surfaces as implementation", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({
        commits: ["feat: implement contract"],
        diff: "docs/rfcs/rfc-0028-federate.md\nsrc/index.ts\npackage.json\n",
      }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual(["RFC-0028"]);
  });

  it("does not require review evidence for docs-only RFC authoring", async () => {
    const res = await detectRfcImplementationIds(
      gitFor({ commits: ["docs: draft RFC"], diff: "docs/rfcs/rfc-0028-federate.md\n" }),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual([]);
  });

  it("fails closed when the branch delta cannot be read", async () => {
    const res = await detectRfcImplementationIds(gitFor({ revList: null, diff: null }), "base", "HEAD");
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
        commits: ["implement: RFC-0028 — federate frictions"],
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
