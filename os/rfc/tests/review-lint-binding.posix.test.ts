/*
<MODULE_CONTRACT>
<purpose>RFC-0108 AC-1/AC-2/AC-3: target-mode committed-binding verdict — the gate's
own evaluator replays against committed state at HEAD; binding-missing surfaces as a
lint finding with non-zero exit; a closed binding exits 0 with honest notEvaluated
annotation of the integration-time questions.</purpose>
<non-goals><item>File-mode semantics — the RFC-0092 lint tests own those.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0108: target-mode probes</item>
</CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lintReviewBinding } from "../review-lint.ts";
import { runRfcReviewLint } from "../handlers/review-lint.ts";
import { implementationSurfaceHash } from "../implementation-surface-hash.ts";
import { createOriginGit } from "../verification-origin.ts";
import { ambientIo } from "../../../src/utils/io.ts";

const RFC_ID = "RFC-9002";
const REPORT_PATH = "docs/reviews/code/packages-forge/review-2026-12-27-07-00-packages-forge.md";

let root: string;
const git = (...a: string[]) =>
  execFileSync(
    "git",
    ["-c", `core.hooksPath=${path.join(root, ".git", "empty-hooks")}`, "-c", "user.email=t@t", "-c", "user.name=T", ...a],
    { cwd: root, encoding: "utf8" },
  ).trim();

async function put(rel: string, body: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
  await fs.writeFile(path.join(root, rel), body);
}
async function commitAll(message: string): Promise<string> {
  git("add", "-A");
  git("commit", "-qm", message);
  return git("rev-parse", "HEAD");
}

function report(candidateSha: string, rfcId: string | null, surfaceHash?: string): string {
  return `---
reviewId: REVIEW-BINDING-TEST
${rfcId !== null ? `rfcId: ${rfcId}\n` : ""}candidateSha: ${candidateSha}
${surfaceHash !== undefined ? `candidateSurfaceHash: ${surfaceHash}\n` : ""}reviewer:
  skill: fo-review
  isolation: subagent
  model: test-model
date: 2026-12-27
findingsSchema: forge/review-findings@2
verdict: approved
escalation: none
observations: []
diffRange: base...HEAD
filesReviewed:
  - src/impl.ts
blockLevel: pass
contractSemantics: none
---

# review
`;
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "lint-binding-"));
  git("init", "-q", "-b", "main");
  await fs.writeFile(path.join(root, "forge.yaml"), [
    "schema: forge/config@1",
    "project:",
    "  name: fixture",
    "paths: {}",
    "bindings:",
    "  schema: forge/bindings@1",
    "  commands: {}",
    "  paths:",
    "    reviewsDir: docs/reviews",
    "",
  ].join("\n"));
  await put("src/impl.ts", "export const x = 1;\n");
  await commitAll("fixture");
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function handlerContext() {
  return {
    workspaceRoot: root,
    logger: { info() {}, success() {}, warn() {}, error() {}, section() {} },
    dryRun: false,
    outputFormat: "json" as const,
    io: ambientIo,
  };
}

describe("RFC-0108 AC-2: binding-missing surfaces as a lint finding with non-zero exit", () => {
  it("no committed report binding the target fails with the gate's own message", async () => {
    const result = await lintReviewBinding({ workspaceRoot: root, target: RFC_ID });
    expect(result.verdict).toBe("fail");
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.findings[0]!.message).toContain("no committed independent fo-review report");
    expect(result.findings[0]!.fixHint).toContain(`rfc.review.lint --target ${RFC_ID}`);
    expect(result.findings[0]!.gateRule).toBe("RFC-IMP-17");
  });

  it("a committed report that does not bind the target id still fails", async () => {
    const candidate = git("rev-parse", "HEAD");
    await put(REPORT_PATH, report(candidate, "RFC-9999"));
    await commitAll("review: foreign binding");
    const result = await lintReviewBinding({ workspaceRoot: root, target: RFC_ID });
    expect(result.verdict).toBe("fail");
    expect(result.findings[0]!.message).toContain(RFC_ID);
  });

  it("the handler exits non-zero in target mode when binding is missing", async () => {
    const result = await runRfcReviewLint({ argv: [], flags: { target: RFC_ID } }, handlerContext());
    expect(result.exitCode).toBe(1);
    const data = result.data as { mode: string; verdict: string };
    expect(data.mode).toBe("target");
    expect(data.verdict).toBe("fail");
  });
});

describe("RFC-0108 AC-3: a closed binding exits 0 with honest coverage annotation", () => {
  it("a committed hash-carrying report binding the target passes with notEvaluated truth", async () => {
    const origin = createOriginGit(root);
    const candidate = git("rev-parse", "HEAD");
    const hash = await implementationSurfaceHash(origin, candidate, "docs/reviews");
    await put(REPORT_PATH, report(candidate, RFC_ID, hash!));
    await commitAll("review: evidence");
    const result = await lintReviewBinding({ workspaceRoot: root, target: RFC_ID });
    expect(result.verdict).toBe("pass");
    expect(result.closingReview).toBe(REPORT_PATH);
    expect(result.notEvaluated.length).toBeGreaterThan(0);
    expect(result.notEvaluated[0]!.reason).toContain("integration-base ancestry");
  });

  it("the RFC-0107 dividend: bookkeeping after the review still passes — content freshness is a local question", async () => {
    const origin = createOriginGit(root);
    const candidate = git("rev-parse", "HEAD");
    const hash = await implementationSurfaceHash(origin, candidate, "docs/reviews");
    await put(REPORT_PATH, report(candidate, RFC_ID, hash!));
    await commitAll("review: evidence");
    await put("docs/frictions/F-0001.yaml", "id: F-0001\n");
    await commitAll("chore: bookkeeping after review");
    const result = await lintReviewBinding({ workspaceRoot: root, target: RFC_ID });
    expect(result.verdict).toBe("pass");
  });

  it("a post-review semantic mutation fails in target mode exactly as the gate would refuse it", async () => {
    const origin = createOriginGit(root);
    const candidate = git("rev-parse", "HEAD");
    const hash = await implementationSurfaceHash(origin, candidate, "docs/reviews");
    await put(REPORT_PATH, report(candidate, RFC_ID, hash!));
    await commitAll("review: evidence");
    await put("src/impl.ts", "export const x = 2;\n");
    await commitAll("feat: post-review mutation");
    const result = await lintReviewBinding({ workspaceRoot: root, target: RFC_ID });
    expect(result.verdict).toBe("fail");
    expect(result.findings[0]!.message).toContain("content hash changed");
  });

  it("the handler exits 0 in target mode when the binding closes", async () => {
    const origin = createOriginGit(root);
    const candidate = git("rev-parse", "HEAD");
    const hash = await implementationSurfaceHash(origin, candidate, "docs/reviews");
    await put(REPORT_PATH, report(candidate, RFC_ID, hash!));
    await commitAll("review: evidence");
    const result = await runRfcReviewLint({ argv: [], flags: { target: RFC_ID } }, handlerContext());
    expect(result.exitCode).toBe(0);
    const data = result.data as { closingReview?: string };
    expect(data.closingReview).toBe(REPORT_PATH);
  });
});

describe("RFC-0108 mode discipline", () => {
  it("--file and --target together are a usage error", async () => {
    const result = await runRfcReviewLint({ argv: [], flags: { target: RFC_ID, file: "x.md" } }, handlerContext());
    expect(result.exitCode).toBe(2);
    expect((result.data as { error: string }).error).toContain("mutually exclusive");
  });

  it("a malformed target id is a usage error", async () => {
    const result = await runRfcReviewLint({ argv: [], flags: { target: "rfc-107" } }, handlerContext());
    expect(result.exitCode).toBe(2);
  });
});
