/*
<MODULE_CONTRACT>
<purpose>RFC-0107 REVIEW-LINT-09: copy-staleness detection — the lint recomputes the
implementation-surface hash at the report's candidate and warns on pasted/stale values,
carrying the correct mechanical value in the fixHint.</purpose>
<non-goals><item>Gate semantics — implement-stamp-content-freshness.posix.test.ts owns those.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0107: lint hash-verification probes</item>
</CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lintReviewReport } from "../review-lint.ts";
import { implementationSurfaceHash } from "../implementation-surface-hash.ts";
import { createOriginGit } from "../verification-origin.ts";

const REL = "docs/reviews/code/packages-forge/review-2026-12-27-06-00-packages-forge.md";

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

function report(candidateSha: string, hashLine?: string): string {
  return `---
reviewId: REVIEW-LINT-HASH
rfcId: RFC-9002
candidateSha: ${candidateSha}
${hashLine ?? ""}reviewer:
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
  root = await fs.mkdtemp(path.join(os.tmpdir(), "lint-hash-"));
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
  git("add", "-A");
  git("commit", "-qm", "fixture");
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("REVIEW-LINT-09 copy-staleness (RFC-0107)", () => {
  it("a correct embedded hash produces no LINT-09 finding", async () => {
    const candidate = git("rev-parse", "HEAD");
    const hash = await implementationSurfaceHash(createOriginGit(root), candidate, "docs/reviews");
    await put(REL, report(candidate, `candidateSurfaceHash: ${hash}\n`));
    const result = await lintReviewReport({ workspaceRoot: root, file: REL });
    expect(result.findings.filter((f) => f.rule === "REVIEW-LINT-09")).toEqual([]);
  });

  it("a pasted or stale hash warns and carries the correct mechanical value in the fixHint", async () => {
    const candidate = git("rev-parse", "HEAD");
    const stale = "f".repeat(64);
    await put(REL, report(candidate, `candidateSurfaceHash: ${stale}\n`));
    const result = await lintReviewReport({ workspaceRoot: root, file: REL });
    const finding = result.findings.find((f) => f.rule === "REVIEW-LINT-09");
    expect(finding).toBeDefined();
    expect(finding!.severity).toBe("warning");
    const expected = await implementationSurfaceHash(createOriginGit(root), candidate, "docs/reviews");
    expect(finding!.fixHint).toContain(expected!);
    expect(finding!.fixHint).toContain("rfc.review.surface-hash");
  });

  it("a malformed hash field warns as inert rather than crashing the lint", async () => {
    const candidate = git("rev-parse", "HEAD");
    await put(REL, report(candidate, "candidateSurfaceHash: not-a-hash\n"));
    const result = await lintReviewReport({ workspaceRoot: root, file: REL });
    const finding = result.findings.find((f) => f.rule === "REVIEW-LINT-09");
    expect(finding).toBeDefined();
    expect(finding!.message).toContain("inert");
  });

  it("a report without the field stays silent — the legacy transition is not noise", async () => {
    const candidate = git("rev-parse", "HEAD");
    await put(REL, report(candidate));
    const result = await lintReviewReport({ workspaceRoot: root, file: REL });
    expect(result.findings.filter((f) => f.rule === "REVIEW-LINT-09")).toEqual([]);
  });
});
