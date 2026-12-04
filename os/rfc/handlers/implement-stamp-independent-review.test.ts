/*
<MODULE_CONTRACT>
<purpose>RFC-IMP-17 tests (RFC-0029): stamping requires newest committed
independent review evidence to be closable, honestly isolated, and explicit
about contract-semantics scope.</purpose>
<non-goals><item>RFC-IMP-15 deviation bookkeeping stays in implement-stamp-deviations.test.ts.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0029: independent review stamp gate tests</item></CHANGE_SUMMARY>
  <item>RFC-0029: freshness certification-mutation and semantic-invalidation tests</item>
*/

import { describe, expect, it } from "vitest";

import type { OriginGit } from "../verification-origin.ts";
import { evaluateIndependentReviewGate } from "./implement-stamp-deviations.ts";

const RFC_ID = "RFC-9002";
const REVIEWS_DIR = "docs/reviews";

function fakeGit(files: Record<string, string>, diffSinceCandidate = "", diffDetails: Record<string, string> = {}): OriginGit {
  return {
    run: async (args: string[]) => {
      if (args[0] === "ls-tree") return `${Object.keys(files).join("\n")}\n`;
      if (args[0] === "show") {
        const spec = String(args[1] ?? "");
        return files[spec] ?? files[spec.replace(/^[^:]*:/, "")] ?? null;
      }
      if (args[0] === "diff") {
        const separator = args.indexOf("--");
        if (separator !== -1) return diffDetails[args[separator + 1] ?? ""] ?? "";
        return diffSinceCandidate;
      }
      return null;
    },
  };
}

function report(opts: {
  id: string;
  isolation?: string;
  fallback?: string;
  blockLevel?: string;
  semantics?: string;
  surfaces?: string[];
  rfcIds?: string[];
}): string {
  const lines = [
    "---",
    `reviewId: ${opts.id}`,
    `rfcId: ${RFC_ID}`,
    "candidateSha: 0123456789abcdef0123456789abcdef01234567",
    "reviewer:",
    "  skill: fo-review",
    ...(opts.isolation ? [`  isolation: ${opts.isolation}`] : []),
    ...(opts.fallback ? [`  isolationFallback: ${opts.fallback}`] : []),
    "  model: test-model",
    "verdict: approved",
    "diffRange: base...HEAD",
    "filesReviewed:",
    "  - packages/forge/os/rfc/review-evidence-gate.ts",
    ...(opts.blockLevel ? [`blockLevel: ${opts.blockLevel}`] : []),
    ...(opts.semantics ? [`contractSemantics: ${opts.semantics}`] : []),
  ];
  if (opts.surfaces) {
    lines.push("contractImpactSurfaces:");
    for (const surface of opts.surfaces) lines.push(`  - ${surface}`);
  }
  if (opts.rfcIds) {
    lines.push("rfcIds:");
    for (const id of opts.rfcIds) lines.push(`  - ${id}`);
  }
  lines.push("---", "", "# review");
  return `${lines.join("\n")}\n`;
}

const gate = (files: Record<string, string>, reviewsDir: string | null = REVIEWS_DIR) =>
  evaluateIndependentReviewGate({ rfcId: RFC_ID, git: fakeGit(files), reviewsDir });

describe("RFC-IMP-17 — independent review truth", () => {
  it("refuses when no committed review binds the RFC", async () => {
    const res = await gate({});
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.message).toContain("no committed independent fo-review report");
  });

  it("refuses when reviewsDir is not bound", async () => {
    const res = await gate({}, null);
    expect(res.errors[0]!.message).toContain("no reviewsDir binding");
  });

  it("passes for a newest subagent pass verdict with contractSemantics none", async () => {
    const res = await gate({
      "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-1",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
      }),
    });
    expect(res.errors).toEqual([]);
  });

  it("refuses inline self-review even when the verdict is pass", async () => {
    const res = await gate({
      "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-1",
        isolation: "inline",
        blockLevel: "pass",
        semantics: "none",
      }),
    });
    expect(res.errors[0]!.message).toContain("isolation=inline");
  });

  it("refuses isolated-inline without an approved platform fallback reason", async () => {
    const res = await gate({
      "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-1",
        isolation: "isolated-inline",
        blockLevel: "pass",
        semantics: "none",
      }),
    });
    expect(res.errors[0]!.message).toContain("isolationFallback=missing");
  });

  it("passes isolated-inline only with a platform/policy fallback reason", async () => {
    const res = await gate({
      "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-1",
        isolation: "isolated-inline",
        fallback: "no-subagent-primitive",
        blockLevel: "warning",
        semantics: "none",
      }),
    });
    expect(res.errors).toEqual([]);
  });

  it("uses the newest timestamped report, so a later hard-block invalidates an older pass", async () => {
    const res = await gate({
      "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-OLD",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
      }),
      "docs/reviews/code/review-2026-12-04-11-00-packages-forge.md": report({
        id: "REVIEW-NEW",
        isolation: "subagent",
        blockLevel: "hard-block",
        semantics: "none",
      }),
    });
    expect(res.errors[0]!.message).toContain("REVIEW-NEW");
    expect(res.errors[0]!.message).toContain("blockLevel=hard-block");
  });

  it("a newer independent warning closes an older hard-block", async () => {
    const res = await gate({
      "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-OLD",
        isolation: "subagent",
        blockLevel: "hard-block",
        semantics: "none",
      }),
      "docs/reviews/code/review-2026-12-04-11-00-packages-forge.md": report({
        id: "REVIEW-NEW",
        isolation: "subagent",
        blockLevel: "warning",
        semantics: "none",
      }),
    });
    expect(res.errors).toEqual([]);
  });

  it("refuses reviewed contract semantics without the inspected impact surfaces", async () => {
    const res = await gate({
      "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-1",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "reviewed",
      }),
    });
    expect(res.errors[0]!.message).toContain("contract-semantics");
  });

  it("passes reviewed contract semantics with explicit impact surfaces", async () => {
    const res = await gate({
      "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-1",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "reviewed",
        surfaces: ["packages/contracts/src/pulse.ts", "apps/dashboard/src/pulse/fixtures.test.ts"],
      }),
    });
    expect(res.errors).toEqual([]);
  });

  it("orders by report timestamp rather than module-folder lexical order", async () => {
    const res = await gate({
      "docs/reviews/code/aaa/review-2026-12-04-11-00-aaa.md": report({
        id: "REVIEW-NEW-BAD",
        isolation: "subagent",
        blockLevel: "hard-block",
        semantics: "none",
      }),
      "docs/reviews/code/zzz/review-2026-12-04-12-00-zzz.md": report({
        id: "REVIEW-NEWER-GOOD",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
      }),
    });
    expect(res.errors).toEqual([]);
  });

  it("fails closed when committed evidence bound to the RFC is malformed", async () => {
    const res = await gate({
      "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-GOOD",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
      }),
      "docs/reviews/code/review-2026-12-04-11-00-packages-forge.md": `---\nrfcId: ${RFC_ID}\nreviewer: [broken\n---\n`,
    });
    expect(res.errors[0]!.message).toContain("unparseable");
  });

  it("binds a batch review through rfcIds", async () => {
    const res = await gate({
      "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-BATCH",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
        rfcIds: [RFC_ID],
      }),
    });
    expect(res.errors).toEqual([]);
  });


  it("refuses a positive review when implementation-surface files changed after candidateSha", async () => {
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "none",
          }),
        },
        "packages/forge/os/friction/types.ts\n",
      ),
    });
    expect(res.errors[0]!.message).toContain("implementation surface changed after reviewed candidate");
  });

  it("review-only evidence commits after candidateSha do not invalidate freshness", async () => {
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "none",
          }),
        },
        "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md\n",
      ),
    });
    expect(res.errors).toEqual([]);
  });

  it("post-review RFC contract edits invalidate freshness even though docs-only authoring is not implementation", async () => {
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "reviewed",
            surfaces: ["docs/rfcs/rfc-9002-demo.md"],
          }),
        },
        "docs/rfcs/rfc-9002-demo.md\n",
      ),
    });
    expect(res.errors[0]!.message).toContain("implementation surface changed after reviewed candidate");
  });


  it("stamp certification metadata in the RFC does not invalidate freshness", async () => {
    const path = "docs/rfcs/rfc-9002-demo.md";
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "reviewed",
            surfaces: [path],
          }),
          [`0123456789abcdef0123456789abcdef01234567:${path}`]: `---\nstatus: accepted\nupdatedAt: 2026-12-04\nimplementedAt: \n---\n\n## Acceptance criteria\n\n- [ ] AC-1: same criterion\n`,
          [`HEAD:${path}`]: `---\nstatus: implemented\nupdatedAt: 2026-12-05\nimplementedAt: 2026-12-05\n---\n\n## Acceptance criteria\n\n- [x] AC-1: same criterion\n`,
        },
        `${path}\n`,
        {},
      ),
    });
    expect(res.errors).toEqual([]);
  });

  it("semantic RFC edits still invalidate freshness even when checkboxes were stamped", async () => {
    const path = "docs/rfcs/rfc-9002-demo.md";
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "reviewed",
            surfaces: [path],
          }),
          [`0123456789abcdef0123456789abcdef01234567:${path}`]: `---\nstatus: accepted\nupdatedAt: 2026-12-04\nimplementedAt: \n---\n\n## Acceptance criteria\n\n- [ ] AC-1: same criterion\n`,
          [`HEAD:${path}`]: `---\nstatus: implemented\nupdatedAt: 2026-12-05\nimplementedAt: 2026-12-05\n---\n\n## Acceptance criteria\n\n- [x] AC-1: changed semantic requirement\n`,
        },
        `${path}\n`,
        {},
      ),
    });
    expect(res.errors[0]!.message).toContain("implementation surface changed after reviewed candidate");
  });
});
