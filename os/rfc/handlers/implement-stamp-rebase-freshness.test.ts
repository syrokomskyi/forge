/*
<MODULE_CONTRACT>
<purpose>Real-git RFC-IMP-17 freshness tests: equivalent linear patches survive
the flow rebase comparison, while merge-containing candidate ranges fail closed
because plain rebase linearizes merge-only semantic changes away.</purpose>
<non-goals><item>No mocked review verdict matrix — implement-stamp-independent-review.test.ts owns that surface.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0029: witnessed generated-manifest provenance regression tests</item>  <item>RFC-0029: real-git noncanonical review evidence visibility regression test</item>  <item>RFC-0029: real-git rebase and merge freshness tests</item></CHANGE_SUMMARY>
*/

// @vitest-environment node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { stringify as yamlStringify } from "yaml";

import type { OriginGit } from "../verification-origin.ts";
import { evaluateIndependentReviewGate } from "./implement-stamp-deviations.ts";
import { byteHashHex, normalizeProbes } from "../verification-evidence.ts";

function git(root: string, args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
}

function originGit(root: string): OriginGit {
  return {
    run: async (args) => {
      try {
        return git(root, args);
      } catch {
        return null;
      }
    },
    runExit: async (args) => {
      try {
        return { code: 0, stdout: git(root, args) };
      } catch (error) {
        const failed = error as { status?: number; stdout?: string | Buffer };
        return {
          code: typeof failed.status === "number" ? failed.status : 1,
          stdout: typeof failed.stdout === "string" ? failed.stdout : failed.stdout?.toString("utf8") ?? "",
        };
      }
    },
  };
}

async function write(root: string, rel: string, content: string): Promise<void> {
  const abs = path.join(root, rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content);
}

function commitAll(root: string, message: string): string {
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", message]);
  return git(root, ["rev-parse", "HEAD"]).trim();
}

function reviewReport(candidateSha: string): string {
  return `---
reviewId: REVIEW-CODE-2026-12-04-90
date: 2026-12-04
reviewer:
  skill: fo-review
  isolation: subagent
  model: test-model
blockLevel: pass
findingsSchema: forge/review-findings@2
verdict: approved
escalation: none
observations: []
diffRange: fixture...HEAD
candidateSha: ${candidateSha}
filesReviewed:
  - implementation.txt
rfcId: RFC-9002
contractSemantics: none
---

# fixture review
`;
}

async function writeReview(root: string, candidateSha: string): Promise<void> {
  await write(
    root,
    "docs/reviews/code/packages-demo/review-2026-12-04-10-00-packages-demo.md",
    reviewReport(candidateSha),
  );
}

describe("RFC-IMP-17 real-git rebase freshness", () => {
  it("accepts an equivalent linear patch after rebase but fails closed for a merge-containing reviewed range", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "forge-rebase-freshness-"));
    git(root, ["init", "-q", "-b", "develop"]);
    git(root, ["config", "user.email", "freshness@example.invalid"]);
    git(root, ["config", "user.name", "freshness-test"]);
    await write(root, "seed.txt", "seed\n");
    commitAll(root, "base");

    git(root, ["checkout", "-qb", "topic"]);
    await write(root, "implementation.txt", "implementation v1\n");
    const linearCandidate = commitAll(root, "implement: RFC-9002 linear patch");

    git(root, ["checkout", "-qb", "side"]);
    await write(root, "side.txt", "side\n");
    commitAll(root, "side work");
    git(root, ["checkout", "-q", "topic"]);
    git(root, ["merge", "--no-ff", "--no-commit", "side"]);
    await write(root, "implementation.txt", "merge-only semantic removal\n");
    const mergeCandidate = commitAll(root, "merge side with semantic resolution");

    git(root, ["checkout", "-q", "develop"]);
    await write(root, "upstream.txt", "upstream\n");
    const integrationBase = commitAll(root, "upstream develop work");
    git(root, ["checkout", "-qb", "rebased-topic"]);
    await write(root, "implementation.txt", "implementation v1\n");
    commitAll(root, "implement: RFC-9002 linear patch");

    await writeReview(root, linearCandidate);
    commitAll(root, "review: independent evidence");
    const gateInput = {
      rfcId: "RFC-9002",
      reviewsDir: "docs/reviews",
      git: originGit(root),
      integrationBase,
    };
    const linear = await evaluateIndependentReviewGate(gateInput);
    expect(linear.errors, linear.errors.map((e) => e.message).join("\n")).toEqual([]);

    await writeReview(root, mergeCandidate);
    commitAll(root, "review: evidence retargeted to merge candidate");
    const merged = await evaluateIndependentReviewGate(gateInput);
    expect(merged.errors).toHaveLength(1);
    expect(merged.errors[0]!.message).toContain("implementation surface changed after reviewed candidate");
  });

  it("real git evidence enumeration fails closed for a wrong-extension review-shaped file", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "forge-review-evidence-shape-"));
    git(root, ["init", "-q", "-b", "develop"]);
    git(root, ["config", "user.email", "freshness@example.invalid"]);
    git(root, ["config", "user.name", "freshness-test"]);
    await write(root, "implementation.txt", "implementation v1\n");
    const candidate = commitAll(root, "implement: RFC-9002 candidate");
    await writeReview(root, candidate);
    await write(root, "docs/reviews/code/packages-demo/not-a-review.yaml", "not: canonical review evidence\n");
    commitAll(root, "review: independent evidence plus malformed shape");

    const res = await evaluateIndependentReviewGate({
      rfcId: "RFC-9002",
      reviewsDir: "docs/reviews",
      git: originGit(root),
    });
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.message).toContain("not-a-review.yaml");
  });

  it("invalidates freshness when post-review implementation mutation is later reverted", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "forge-revert-freshness-"));
    git(root, ["init", "-q", "-b", "develop"]);
    git(root, ["config", "user.email", "freshness@example.invalid"]);
    git(root, ["config", "user.name", "freshness-test"]);
    await write(root, "implementation.txt", "implementation v1\n");
    const candidate = commitAll(root, "implement: RFC-9002 candidate");
    await writeReview(root, candidate);
    commitAll(root, "review: independent evidence");
    await write(root, "implementation.txt", "post-review semantic mutation\n");
    commitAll(root, "fix: mutate implementation after review");
    await write(root, "implementation.txt", "implementation v1\n");
    commitAll(root, "fix: revert implementation bytes");

    const res = await evaluateIndependentReviewGate({
      rfcId: "RFC-9002",
      reviewsDir: "docs/reviews",
      git: originGit(root),
    });
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.message).toContain("implementation surface changed after reviewed candidate");
    expect(res.errors[0]!.message).toContain("implementation.txt");
  });


  it("rejects self-certified command/ecosystem manifest mutations unless owner regeneration is witnessed", async () => {
    for (const generatedPath of ["docs/ecosystem.generated.yaml", "docs/command-manifest.generated.yaml"]) {
      const root = await mkdtemp(path.join(os.tmpdir(), "forge-generated-provenance-"));
      git(root, ["init", "-q", "-b", "develop"]);
      git(root, ["config", "user.email", "freshness@example.invalid"]);
      git(root, ["config", "user.name", "freshness-test"]);
      await write(root, "implementation.txt", "implementation v1\n");
      const candidate = commitAll(root, "implement: RFC-9002 candidate");
      await writeReview(root, candidate);
      commitAll(root, "review: independent evidence");

      const forged: Record<string, unknown> = {
        meta: { schemaVersion: generatedPath.includes("ecosystem") ? 3 : 1, deterministic: true, generatedAt: null, contentHash: "" },
        generatedOwnership: [{ path: generatedPath, command: generatedPath.includes("ecosystem") ? "ecosystem.manifest.generate" : "command.manifest.generate" }],
        commands: generatedPath.includes("command-manifest") ? [{ name: "forged.edge" }] : [],
      };
      const copy = JSON.parse(JSON.stringify(forged)) as Record<string, unknown>;
      const copyMeta = copy.meta as Record<string, unknown>;
      const isEcosystem = generatedPath.includes("ecosystem");
      if (isEcosystem) copyMeta.contentHash = "";
      else delete copyMeta.contentHash;
      const canonicalization = isEcosystem ? JSON.stringify(copy) : yamlStringify(copy);
      (forged.meta as Record<string, unknown>).contentHash = createHash("sha256").update(canonicalization).digest("hex");
      const generatedHeader = isEcosystem
        ? ""
        : "# GENERATED. Do not change this line unless the file contains project specific changes.\n# DO NOT EDIT THIS FILE. Changes are overwritten on the next build.\n# Owner command: command.manifest.generate\n";
      await write(root, generatedPath, generatedHeader + yamlStringify(forged));
      commitAll(root, "chore: mutate generated manifest after review");

      const input = { rfcId: "RFC-9002", reviewsDir: "docs/reviews", git: originGit(root) };
      const unproven = await evaluateIndependentReviewGate(input);
      expect(unproven.errors).toHaveLength(1);
      expect(unproven.errors[0]!.message).toContain(generatedPath);

      const witnessed = await evaluateIndependentReviewGate({
        ...input,
        provenGeneratedPaths: new Set([generatedPath]),
      });
      expect(witnessed.errors).toEqual([]);
    }
  });

  it("refuses a reviewsDir overlapping implementation trees before trusting evidence", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "forge-reviewsdir-overlap-"));
    git(root, ["init", "-q", "-b", "develop"]);
    git(root, ["config", "user.email", "freshness@example.invalid"]);
    git(root, ["config", "user.name", "freshness-test"]);
    await write(root, "packages/forge/os/implementation.ts", "export {};");
    commitAll(root, "implement: candidate");

    const res = await evaluateIndependentReviewGate({
      rfcId: "RFC-9002",
      reviewsDir: "packages",
      git: originGit(root),
    });
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.message).toContain("overlaps implementation trees");
  });

  it("accepts a real stamp-shaped certification commit with regeneration-proven generated evidence", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "forge-stamp-freshness-"));
    git(root, ["init", "-q", "-b", "develop"]);
    git(root, ["config", "user.email", "freshness@example.invalid"]);
    git(root, ["config", "user.name", "freshness-test"]);
    const before = `---\nid: RFC-9002\ntitle: Generated proof\nstatus: accepted\nimplementedAt: null\nkind: command\ncreatedAt: 2026-12-01\nupdatedAt: 2026-12-01\nacceptance:\n  - probe: file-exists\n    path: src/index.ts\n    criterion: AC-1\n---\n\n# RFC\n\n## Acceptance criteria\n\n- [ ] AC-1: works\n`;
    await write(root, "docs/rfcs/rfc-9002-generated-proof.md", before);
    await write(root, "src/index.ts", "export {};\n");
    const candidate = commitAll(root, "implement: RFC-9002 candidate");
    await writeReview(root, candidate);
    commitAll(root, "review: independent evidence");
    const after = before
      .replace("status: accepted\nimplementedAt: null", "status: implemented\nimplementedAt: 2026-12-05")
      .replace("updatedAt: 2026-12-01", "updatedAt: 2026-12-05")
      .replace("- [ ] AC-1", "- [x] AC-1");
    await write(root, "docs/rfcs/rfc-9002-generated-proof.md", after);
    const probes = [{ probe: "file-exists" as const, path: "src/index.ts", criterion: "AC-1" }];
    await write(root, "docs/rfcs/verification/rfc-9002.generated.yaml", `generatedMarker: GENERATED. Do not change this line unless the file contains project specific changes.\ndoNotEdit: DO NOT EDIT THIS FILE. Changes are overwritten on the next build.\nownerCommand: rfc.verification.emit\nrfcId: RFC-9002\nrfcFileHash: ${byteHashHex(after)}\nacceptanceHash: ${byteHashHex(normalizeProbes(probes))}\nprobes:\n  - ok: true\noverall: pass\n`);
    await write(root, "docs/rfcs/index.yaml", `command: rfc.index.generate\ngeneratedAt: 2026-12-05\ncount: 1\nentries:\n  - id: RFC-9002\n    title: Generated proof\n    status: implemented\n    kind: command\n    createdAt: 2026-12-01\n    implementedAt: 2026-12-05\n    closedAt: ""\n    supersedes: []\n    supersededBy: ""\n    amends: []\n    amendedBy: []\n    related: []\n    file: docs/rfcs/rfc-9002-generated-proof.md\n`);
    commitAll(root, "stamp: certify RFC-9002");

    const res = await evaluateIndependentReviewGate({
      rfcId: "RFC-9002",
      reviewsDir: "docs/reviews",
      git: originGit(root),
      provenGeneratedPaths: new Set(["docs/rfcs/verification/rfc-9002.generated.yaml"]),
    });
    expect(res.errors).toEqual([]);
  });

  it("AC-11: fails closed when a landed candidate reaches freshness evaluation", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "forge-landed-candidate-"));
    git(root, ["init", "-q", "-b", "develop"]);
    git(root, ["config", "user.email", "freshness@example.invalid"]);
    git(root, ["config", "user.name", "freshness-test"]);
    await write(root, "implementation.txt", "implementation v1\n");
    const candidate = commitAll(root, "implement: RFC-9002 landed candidate");
    await writeReview(root, candidate);
    const integrationBase = commitAll(root, "review: landed independent evidence");

    const res = await evaluateIndependentReviewGate({
      rfcId: "RFC-9002",
      reviewsDir: "docs/reviews",
      git: originGit(root),
      integrationBase,
    });
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.message).toContain("already contained in the integration base");
  });
});
