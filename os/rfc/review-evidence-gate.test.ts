/*
<MODULE_CONTRACT>
<purpose>Tests for RFC-0029/RFC-0031 integration review evidence detection: explicit
implementation commits, RFC+implementation-surface inference, docs-only exemption,
and fail-closed unverifiable git evidence.</purpose>
<non-goals><item>Frontmatter verdict semantics are covered by implement-stamp-independent-review.test.ts.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0048: integration-facing dispatch receipt gate tests</item>
  <item>RFC-0029: implemented-archive detection regression test</item>
  <item>RFC-0029: integration review evidence gate tests</item>
  <item>RFC-0029: X-RFC trailer and prose-mention detection tests</item>
  <item>RFC-0031: per-commit claim-evidence harness without the bulk-message seam</item>
</CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import type { OriginGit } from "./verification-origin.ts";
import { detectRfcImplementationIds, evaluateIntegrationReviewEvidence } from "./review-evidence-gate.ts";
import { evaluateIndependentReviewGate } from "./handlers/implement-stamp-deviations.ts";
import { implementationSurface, reviewDispatchReceiptSurface, provenReviewDispatchReceiptBlob } from "./implementation-surface.ts";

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
        return `${subject}\x1f${trailingTrailerValues(message, "X-RFC").join("\x00")}\x1f${trailingTrailerValues(message, "Implements").join("\x00")}\x1f${trailingTrailerValues(message, "X-ADR").join("\x00")}\x1f${message}`;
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


describe("RFC-0048 dispatch receipt freshness classification", () => {
  it("treats canonical dispatch receipts as process evidence, not implementation mutation", () => {
    expect(reviewDispatchReceiptSurface("docs/reviews/dispatch/test.yaml")).toBe(true);
    expect(implementationSurface("docs/reviews/dispatch/test.yaml")).toBe(true);
    expect(implementationSurface("docs/reviews/dispatch/nested/test.yaml")).toBe(true);
    expect(provenReviewDispatchReceiptBlob("docs/reviews/dispatch/test.yaml", "schema: forge/review-dispatch@1\n")).toBe(false);
  });
});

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




  it("detects implementation-bearing ADR claims at the integration backstop", async () => {
    const res = await evaluateIntegrationReviewEvidence({
      workspaceRoot: "/unused",
      base: "base",
      head: "HEAD",
      reviewsDir: "docs/reviews",
      git: gitFor({
        commits: ["implement: ADR-0028 — runtime decision"],
        diff: "packages/forge/os/runtime.ts\n",
        files: {},
      }),
    });
    expect(res.requiredAdrs).toEqual(["ADR-0028"]);
    expect(res.failures[0]!.adrId).toBe("ADR-0028");
    expect(res.failures[0]!.message).toContain("no committed independent fo-review report");
  });

  it("detects an X-ADR trailer as first-class implementation provenance", async () => {
    const res = await evaluateIntegrationReviewEvidence({
      workspaceRoot: "/unused",
      base: "base",
      head: "HEAD",
      reviewsDir: "docs/reviews",
      git: gitFor({
        commits: ["fix: correct runtime behavior\n\nX-ADR: ADR-0030"],
        diff: "packages/forge/os/runtime.ts\n",
        files: {},
      }),
    });
    expect(res.requiredAdrs).toEqual(["ADR-0030"]);
  });

  it("does not require review for a docs-only ADR implementation claim", async () => {
    const res = await evaluateIntegrationReviewEvidence({
      workspaceRoot: "/unused",
      base: "base",
      head: "HEAD",
      reviewsDir: "docs/reviews",
      git: gitFor({
        commits: ["implement: ADR-0028 — documentation decision"],
        diff: "docs/adrs/adr-0028-documentation-decision.md\ndocs/guides/decision-notes.md\n",
        files: {},
      }),
    });
    expect(res.requiredAdrs).toEqual([]);
    expect(res.failures).toEqual([]);
  });

  it("detects an ADR artifact changed together with implementation surfaces", async () => {
    const res = await evaluateIntegrationReviewEvidence({
      workspaceRoot: "/unused",
      base: "base",
      head: "HEAD",
      reviewsDir: "docs/reviews",
      git: gitFor({
        commits: ["feat: runtime wiring"],
        diff: "docs/adrs/adr-0029-runtime.md\npackages/forge/os/runtime.ts\n",
        files: {},
      }),
    });
    expect(res.requiredAdrs).toEqual(["ADR-0029"]);
  });


describe("RFC-0048 — dispatch receipt truth at the integration review gate", () => {
  const RFC0048_TEST_ID = "RFC-9002";
  const reviewPath = "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md";
  const receiptPath = "docs/reviews/dispatch/test.yaml";

  function receiptYaml(outcome: string): string {
    const h = "0".repeat(64);
    return [
      "schema: forge/review-dispatch@1",
      "dispatchId: test-dispatch",
      "backend: opencode",
      `binary: ${outcome === "binary-missing" ? "null" : "/tmp/opencode"}`,
      "model: test-model",
      "cwd: /tmp/worktree",
      `promptSha256: '${h}'`,
      `stdoutSha256: '${h}'`,
      `stderrSha256: '${h}'`,
      "startedAt: 2026-12-10T00:00:00.000Z",
      "finishedAt: 2026-12-10T00:00:01.000Z",
      "durationMs: 1000",
      `permissionOverlaySha256: '${h}'`,
      `outcome: ${outcome}`,
      `exitCode: ${outcome === "success" ? "0" : outcome === "execution-failed" ? "1" : "null"}`,
      `error: ${outcome === "success" ? "null" : "dispatch failed"}`,
      "",
    ].join("\n");
  }

  function fallbackReport(receipt?: string): string {
    const receiptLines = receipt === undefined ? [] : [
      `  dispatchReceipt: ${receiptPath}`,
      `  dispatchReceiptSha256: ${createHash("sha256").update(receipt).digest("hex")}`,
    ];
    return [
      "---",
      "reviewId: REVIEW-FALLBACK",
      `rfcId: ${RFC0048_TEST_ID}`,
      "candidateSha: 0123456789abcdef0123456789abcdef01234567",
      "reviewer:",
      "  skill: fo-review",
      "  isolation: isolated-inline",
      "  isolationFallback: no-subagent-primitive",
      "  model: test-model",
      ...receiptLines,
      "date: 2026-12-04",
      "findingsSchema: forge/review-findings@2",
      "verdict: approved",
      "escalation: none",
      "observations: []",
      "diffRange: base...HEAD",
      "filesReviewed:",
      "  - packages/forge/os/rfc/review-evidence-gate.ts",
      "blockLevel: pass",
      "contractSemantics: none",
      "---",
      "",
      "# review",
    ].join("\n");
  }

  function committedReviewGit(files: Record<string, string>): OriginGit {
    const paths = Object.keys(files);
    const commitFor = (path: string) => `${String(paths.indexOf(path) + 1).padStart(40, "0")}`;
    return {
      run: async (args: string[]) => {
        if (args[0] === "ls-tree") return `${paths.join("\n")}\n`;
        if (args[0] === "show") {
          const rel = String(args[1] ?? "").replace(/^HEAD:/, "");
          return files[rel] ?? null;
        }
        if (args[0] === "rev-list" && args.includes("--merges")) return "0\n";
        if (args[0] === "rev-list" && args.some((arg) => arg.includes("..HEAD"))) return "\n";
        if (args[0] === "rev-list") return `${paths.map((_, index) => commitFor(paths[paths.length - 1 - index]!)).join("\n")}\n`;
        if (args[0] === "log") {
          const path = String(args[args.length - 1] ?? "");
          return paths.includes(path) ? `${commitFor(path)}\n` : null;
        }
        if (args[0] === "diff") return "";
        return null;
      },
      runExit: async () => ({ code: 0, stdout: "" }),
    };
  }

  async function evaluate(files: Record<string, string>) {
    return evaluateIndependentReviewGate({
      rfcId: RFC0048_TEST_ID,
      git: committedReviewGit(files),
      reviewsDir: "docs/reviews",
    });
  }

  it("rejects no-subagent-primitive when no valid receipt is bound", async () => {
    const res = await evaluate({ [reviewPath]: fallbackReport() });
    expect(res.errors[0]!.message).toContain("no-subagent-primitive fallback lacks a bound dispatch receipt");
  });

  it("accepts binary-missing but rejects execution-failed as fallback proof", async () => {
    const missing = receiptYaml("binary-missing");
    const ok = await evaluate({ [receiptPath]: missing, [reviewPath]: fallbackReport(missing) });
    expect(ok.errors).toEqual([]);

    for (const outcome of ["execution-failed", "spawn-failed", "timeout", "reviewer-mutated"]) {
      const failed = receiptYaml(outcome);
      const res = await evaluate({ [receiptPath]: failed, [reviewPath]: fallbackReport(failed) });
      expect(res.errors[0]!.message).toContain("not binary-missing");
    }
  });
});
