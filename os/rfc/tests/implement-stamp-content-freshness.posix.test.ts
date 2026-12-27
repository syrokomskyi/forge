/*
<MODULE_CONTRACT>
<purpose>RFC-0107 AC-3/AC-4/AC-6: content-keyed freshness at the gate — bookkeeping
invisibility, candidate-landed closure, hash-diff diagnostics, semantic-change refusal,
legacy-path regression safety.</purpose>
<non-goals><item>Primitive-level invariants — review-surface-hash.test.ts owns those.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0107: gate-level probes</item>
</CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { evaluateIndependentReviewGate } from "../handlers/implement-stamp-deviations.ts";
import { implementationSurfaceHash } from "../implementation-surface-hash.ts";
import { createOriginGit } from "../verification-origin.ts";

const RFC_ID = "RFC-9002";
const REVIEWS_DIR = "docs/reviews";
const REPORT_PATH = "docs/reviews/code/packages-forge/review-2026-12-27-05-00-packages-forge.md";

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

const RFC_TEXT = `---
id: ${RFC_ID}
title: "Fixture contract"
status: accepted
implementedAt:
updatedAt: 2026-12-20
---
## Acceptance criteria

- [ ] AC-1: THE fixture SHALL behave
`;

function reviewReport(candidateSha: string, surfaceHash?: string): string {
  return `---
reviewId: REVIEW-HASH-TEST
rfcId: ${RFC_ID}
candidateSha: ${candidateSha}
${surfaceHash !== undefined ? `candidateSurfaceHash: ${surfaceHash}\n` : ""}reviewer:
  skill: fo-review
  isolation: subagent
  model: test-model
date: 2026-12-27
findingsSchema: forge/review-findings@2
verdict: approved
escalation: none
observations: []
diffRange: develop...HEAD
filesReviewed:
  - src/impl.ts
blockLevel: pass
contractSemantics: none
---

# review
`;
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "rfc0107-gate-"));
  git("init", "-q", "-b", "develop");
  await put("src/impl.ts", "export const impl = 1;\n");
  await put(`docs/rfcs/rfc-9002-fixture-contract.md`, RFC_TEXT);
  await commitAll("chore: base");
  git("checkout", "-q", "-b", "auto/session-fixture");
  await put("src/impl.ts", "export const impl = 2;\n");
  await commitAll("feat: implementation");
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function commitReview(hash?: string): Promise<string> {
  const candidate = git("rev-parse", "HEAD");
  await put(REPORT_PATH, reviewReport(candidate, hash));
  await commitAll("review: evidence");
  return candidate;
}

describe("RFC-0107 AC-3: hash-carrying reviews close over bookkeeping and topology", () => {
  it("bookkeeping commits after the candidate are invisible to content freshness", async () => {
    const origin = createOriginGit(root);
    const candidate = git("rev-parse", "HEAD");
    const hash = await implementationSurfaceHash(origin, candidate, REVIEWS_DIR);
    expect(hash).not.toBe(null);
    await commitReview(hash!);
    // bookkeeping storm: friction, session, evidence of a wave-mate, generated index
    await put("docs/frictions/F-0001.yaml", "id: F-0001\n");
    await put("docs/sessions/s1.yaml", "session\n");
    await put("docs/rfcs/index.yaml", "entries: []\n");
    await commitAll("chore: bookkeeping");
    const res = await evaluateIndependentReviewGate({ rfcId: RFC_ID, git: origin, reviewsDir: REVIEWS_DIR });
    expect(res.errors).toEqual([]);
    expect(res.review).toBe(REPORT_PATH);
  });

  it("a wave-mate stamp ceremony on the RFC file stays invisible — certification is not content", async () => {
    const origin = createOriginGit(root);
    const candidate = git("rev-parse", "HEAD");
    const hash = await implementationSurfaceHash(origin, candidate, REVIEWS_DIR);
    await commitReview(hash!);
    const stamped = RFC_TEXT
      .replace("status: accepted", "status: implemented")
      .replace("implementedAt:\n", "implementedAt: 2026-12-27\n")
      .replace("- [ ] AC-1", "- [x] AC-1");
    await put("docs/rfcs/rfc-9002-fixture-contract.md", stamped);
    await commitAll("rfc: implement stamp");
    const res = await evaluateIndependentReviewGate({ rfcId: RFC_ID, git: origin, reviewsDir: REVIEWS_DIR });
    expect(res.errors).toEqual([]);
  });

  it("candidate-landed stops being a refusal: ancestry is not a content question", async () => {
    const origin = createOriginGit(root);
    const candidate = git("rev-parse", "HEAD");
    const hash = await implementationSurfaceHash(origin, candidate, REVIEWS_DIR);
    await commitReview(hash!);
    // the reviewed candidate lands in develop before integration evaluates
    git("checkout", "-q", "develop");
    git("merge", "-q", "--ff-only", candidate);
    git("checkout", "-q", "auto/session-fixture");
    const base = git("rev-parse", "develop");
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      git: origin,
      reviewsDir: REVIEWS_DIR,
      integrationBase: base,
    });
    expect(res.errors).toEqual([]);
  });
});

describe("RFC-0107 AC-4/AC-6: semantic change refuses with hash-diff path truth", () => {
  it("a genuine implementation edit after review refuses, naming the divergent path", async () => {
    const origin = createOriginGit(root);
    const candidate = git("rev-parse", "HEAD");
    const hash = await implementationSurfaceHash(origin, candidate, REVIEWS_DIR);
    await commitReview(hash!);
    await put("src/impl.ts", "export const impl = 3;\n");
    await commitAll("feat: post-review semantic edit");
    const res = await evaluateIndependentReviewGate({ rfcId: RFC_ID, git: origin, reviewsDir: REVIEWS_DIR });
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.message).toContain("content hash changed");
    expect(res.errors[0]!.message).toContain("src/impl.ts");
  });

  it("a semantic edit of the RFC contract text refuses — projection is not invisibility", async () => {
    const origin = createOriginGit(root);
    const candidate = git("rev-parse", "HEAD");
    const hash = await implementationSurfaceHash(origin, candidate, REVIEWS_DIR);
    await commitReview(hash!);
    await put("docs/rfcs/rfc-9002-fixture-contract.md", RFC_TEXT.replace("SHALL behave", "SHALL behave differently"));
    await commitAll("rfc: contract edit after review");
    const res = await evaluateIndependentReviewGate({ rfcId: RFC_ID, git: origin, reviewsDir: REVIEWS_DIR });
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.message).toContain("content hash changed");
    expect(res.errors[0]!.message).toContain("rfc-9002");
  });

  it("divergence diagnostics work across a rebase where range scans cannot evaluate", async () => {
    const origin = createOriginGit(root);
    const candidate = git("rev-parse", "HEAD");
    const hash = await implementationSurfaceHash(origin, candidate, REVIEWS_DIR);
    await commitReview(hash!);
    // upstream lands independent work on develop; session rebases across it
    git("checkout", "-q", "develop");
    await put("src/upstream.ts", "export const up = 1;\n");
    await commitAll("feat: upstream work");
    git("checkout", "-q", "auto/session-fixture");
    git("rebase", "-q", "develop");
    // and a genuine mutation on top
    await put("src/impl.ts", "export const impl = 99;\n");
    await commitAll("feat: post-rebase semantic edit");
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      git: origin,
      reviewsDir: REVIEWS_DIR,
      integrationBase: git("rev-parse", "develop"),
    });
    expect(res.errors).toHaveLength(1);
    // upstream content is inside the recomputed HEAD hash but outside the
    // reviewed candidate — the diff honestly names both the genuine mutation
    // and the upstream-arrived file; neither is hidden
    expect(res.errors[0]!.message).toContain("src/impl.ts");
  });
});

describe("RFC-0107 regression safety: the legacy oracle is untouched", () => {
  it("a report without the hash evaluates by the legacy sha-scan and closes over exempt bookkeeping", async () => {
    const origin = createOriginGit(root);
    await commitReview(undefined);
    await put("docs/frictions/F-0002.yaml", "id: F-0002\n");
    await commitAll("chore: friction bookkeeping");
    const res = await evaluateIndependentReviewGate({ rfcId: RFC_ID, git: origin, reviewsDir: REVIEWS_DIR });
    expect(res.errors).toEqual([]);
  });

  it("legacy path still refuses a semantic mutation with its own oracle wording", async () => {
    const origin = createOriginGit(root);
    await commitReview(undefined);
    await put("src/impl.ts", "export const impl = 3;\n");
    await commitAll("feat: semantic edit");
    const res = await evaluateIndependentReviewGate({ rfcId: RFC_ID, git: origin, reviewsDir: REVIEWS_DIR });
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.message).toContain("implementation surface changed after reviewed candidate");
  });
});
