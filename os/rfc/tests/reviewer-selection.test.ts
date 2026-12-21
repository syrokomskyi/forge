/*
<MODULE_CONTRACT>
<purpose>RFC-0081 AC-6 — reviewer cost is mechanically ordered: a platform-native
review report without a fallback-answering dispatch receipt or an operator-override
selection is non-closing evidence; either justification lets the report past the
RFC-0081 gate check.</purpose>
<non-goals><item>Receipt freshness shape validation stays in ../review-evidence-gate.test.ts; the dispatch command surface is registered in rfc.module.ts.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0081: reviewer selection closing-rule probes</item></CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { OriginGit } from "../verification-origin.ts";
import { evaluateIndependentReviewGate } from "../handlers/implement-stamp-deviations.ts";

const RFC_ID = "RFC-0099";
const CANDIDATE = "abcdef7" + "0".repeat(33);
const REVIEW_PATH = "docs/reviews/code/forge/review-2026-12-16-10-30-forge.md";

function reviewReport(reviewerExtra: string): string {
  return `---
reviewId: rev-1
rfcId: ${RFC_ID}
verdict: approved
blockLevel: pass
findingsSchema: forge/review-findings@2
contractSemantics: none
candidateSha: ${CANDIDATE}
date: 2026-12-16
diffRange: ${CANDIDATE}...HEAD
filesReviewed:
  - packages/forge/os/flow/git.ts
observations: []
escalation: none
reviewer:
  skill: fo-review
  isolation: subagent
  model: claude-opus-4
  backend: platform-native
${reviewerExtra}---
# review body
`;
}

function receiptYaml(outcome: string): string {
  const hex = (seed: string) => createHash("sha256").update(seed).digest("hex");
  return [
    "schema: forge/review-dispatch@1",
    "dispatchId: d-1",
    "backend: opencode",
    outcome === "binary-missing" ? "binary: null" : "binary: /usr/bin/opencode",
    "model: opencode-go/gpt-6-luna",
    "cwd: /x",
    `promptSha256: ${hex("p")}`,
    outcome === "success" ? `stdoutSha256: ${hex("o")}\nstderrSha256: ${hex("e")}` : "stdoutSha256: null\nstderrSha256: null",
    "startedAt: 2026-12-16T10:00:00Z",
    "finishedAt: 2026-12-16T10:01:00Z",
    "durationMs: 60000",
    `permissionOverlaySha256: ${hex("perm")}`,
    `outcome: ${outcome}`,
    outcome === "success" ? "exitCode: 0\nerror: null" : `exitCode: null\nerror: ${outcome}`,
    "",
  ].join("\n");
}

function gitFor(files: Record<string, string>): OriginGit {
  const commit = String(1).padStart(40, "0");
  return {
    run: async (args: string[]) => {
      if (args[0] === "ls-tree") return `${Object.keys(files).join("\n")}\n`;
      if (args[0] === "show") return files[String(args[1] ?? "").replace(/^HEAD:/, "")] ?? null;
      if (args[0] === "rev-list") return `${commit}\n`;
      if (args[0] === "log" && args.includes("--format=%H")) return `${commit}\n`;
      return null;
    },
  };
}

const NON_CLOSING = "platform-native without a fallback-answering dispatch receipt or an operator-override selection";

describe("reviewer selection closing rule (RFC-0081 AC-6)", () => {
  it("platform-native without justification is non-closing evidence", async () => {
    const result = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      git: gitFor({ [REVIEW_PATH]: reviewReport("") }),
      reviewsDir: "docs/reviews",
    });
    expect(result.errors.some((e) => e.message.includes(NON_CLOSING))).toBe(true);
  });

  it("operator-override selection carries the report past the RFC-0081 check", async () => {
    const report = reviewReport("  selection:\n    source: operator-override\n");
    const result = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      git: gitFor({ [REVIEW_PATH]: report }),
      reviewsDir: "docs/reviews",
    });
    expect(result.errors.some((e) => e.message.includes(NON_CLOSING))).toBe(false);
  });

  it("a fallback-answering receipt reference carries the report past the RFC-0081 check", async () => {
    const receipt = receiptYaml("binary-missing");
    const hash = createHash("sha256").update(receipt).digest("hex");
    const report = reviewReport(
      "  dispatchReceipt: docs/reviews/dispatch/d-1.yaml\n" + `  dispatchReceiptSha256: ${hash}\n`,
    );
    const result = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      git: gitFor({ [REVIEW_PATH]: report, "docs/reviews/dispatch/d-1.yaml": receipt }),
      reviewsDir: "docs/reviews",
    });
    expect(result.errors.some((e) => e.message.includes(NON_CLOSING))).toBe(false);
  });

  it("a success-outcome receipt is not a dispatch failure and cannot justify platform-native", async () => {
    const receipt = receiptYaml("success");
    const hash = createHash("sha256").update(receipt).digest("hex");
    const report = reviewReport(
      "  dispatchReceipt: docs/reviews/dispatch/d-1.yaml\n" + `  dispatchReceiptSha256: ${hash}\n`,
    );
    const result = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      git: gitFor({ [REVIEW_PATH]: report, "docs/reviews/dispatch/d-1.yaml": receipt }),
      reviewsDir: "docs/reviews",
    });
    expect(result.errors.some((e) => e.message.includes(NON_CLOSING))).toBe(true);
  });

  it("rfc.review.dispatch is the registered mechanical dispatch with the configured default model", async () => {
    const { createForgeRfcModule } = await import("../rfc.module.ts");
    const commands = (await createForgeRfcModule()).commands as Array<{ name: string; flags?: Record<string, { default?: unknown }> }>;
    const dispatch = commands.find((c) => c.name === "rfc.review.dispatch");
    expect(dispatch).toBeDefined();
    expect(dispatch?.flags?.["model"]?.default).toBe("opencode-go/gpt-6-luna");
  });
});
