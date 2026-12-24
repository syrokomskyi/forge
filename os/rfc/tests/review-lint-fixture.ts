/*
<MODULE_CONTRACT>
<purpose>RFC-0092 shared fixture helpers for review-lint probes: temp workspace plus a scriptable OriginGit stub.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0092: initial review-lint fixture helpers.</item></CHANGE_SUMMARY>
*/

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

import type { OriginGit } from "../verification-origin.ts";

export const HEAD_SHA = "a".repeat(40);
export const CANDIDATE_SHA = "b".repeat(40);

export interface FixtureWorkspace {
  root: string;
  reportPath: string;
  writeReport: (content: string) => void;
  writeReportAt: (rel: string, content: string) => void;
  writeWorktreeEvent: (name: string, content: string) => void;
  cleanup: () => void;
}

export function makeWorkspace(folder = "packages-forge"): FixtureWorkspace {
  const root = mkdtempSync(join(tmpdir(), "review-lint-"));
  writeFileSync(
    join(root, "forge.yaml"),
    [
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
    ].join("\n"),
  );
  const reportDir = join(root, "docs/reviews/code", folder);
  mkdirSync(reportDir, { recursive: true });
  const reportPath = join(reportDir, `review-2026-12-24-09-00-${folder}.md`);
  return {
    root,
    reportPath,
    writeReport: (content) => writeFileSync(reportPath, content),
    writeReportAt: (rel, content) => {
      const full = join(root, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    },
    writeWorktreeEvent: (name, content) => {
      const dir = join(root, "docs/remediation/events/2026/12");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name), content);
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

export interface GitScript {
  /** argv joined by space → stdout (string), null (read failure), or undefined (fall through to default benign answers). */
  responses?: Record<string, string | null>;
  runExitResponses?: Record<string, { code: number; stdout: string }>;
}

/** A scriptable OriginGit: exact-match on joined argv, with benign defaults for the lint's vocabulary. */
export function gitStub(script: GitScript = {}): OriginGit {
  const responses = script.responses ?? {};
  const defaultFor = (args: string[]): string | null => {
    const key = args.join(" ");
    if (key === "rev-parse HEAD") return `${HEAD_SHA}\n`;
    if (key === `rev-parse --verify -q HEAD^{commit}`) return `${HEAD_SHA}\n`;
    if (key === `rev-parse --verify -q ${HEAD_SHA}^{commit}`) return `${HEAD_SHA}\n`;
    if (key === `rev-parse --verify -q ${CANDIDATE_SHA}^{commit}`) return `${CANDIDATE_SHA}\n`;
    if (key.startsWith("ls-tree")) return "";
    if (key.startsWith("rev-list --merges --count")) return "0\n";
    if (key.startsWith("rev-list --reverse")) return "\n";
    return null;
  };
  return {
    run: async (args) => {
      const key = args.join(" ");
      if (key in responses) return responses[key] ?? null;
      return defaultFor(args);
    },
    runExit: async (args) => {
      const key = args.join(" ");
      const scripted = script.runExitResponses?.[key];
      if (scripted !== undefined) return scripted;
      if (key.startsWith("merge-base --is-ancestor")) return { code: 0, stdout: "" };
      return { code: 0, stdout: "" };
    },
  };
}

export function reportDocument(overrides: Record<string, string> = {}): string {
  const fm = [
    "---",
    "reviewId: REVIEW-CODE-2026-12-24-RFC-0092-R1",
    "rfcIds:",
    "- RFC-0092",
    `candidateSha: ${HEAD_SHA}`,
    "reviewer:",
    "  skill: fo-review",
    "  isolation: subagent",
    "  backend: platform-native",
    "  model: platform-native subagent",
    "  selection:",
    "    source: operator-override",
    "date: '2026-12-24'",
    "blockLevel: pass",
    "verdict: approved",
    "escalation: none",
    "findingsSchema: forge/review-findings@2",
    "contractSemantics: reviewed",
    "contractImpactSurfaces:",
    "- the review-lint command surface",
    "designDeviations: []",
    "diffRange: fbee490f...HEAD",
    "filesReviewed:",
    "- packages/forge/os/rfc/review-lint.ts",
    "observations: []",
    "---",
    "",
    "## Verdict: approved",
    "",
    overrides.body ?? "Body text.",
    "",
  ];
  let doc = fm.join("\n");
  for (const [key, value] of Object.entries(overrides)) {
    if (key === "body") continue;
    doc = doc.replace(new RegExp(`^${key}:.*$`, "m"), `${key}: ${value}`);
  }
  return doc;
}
