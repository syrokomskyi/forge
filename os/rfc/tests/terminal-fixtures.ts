/*
<MODULE_CONTRACT>
<purpose>Throwaway git repositories for the RFC-0088/RFC-0089/RFC-0090 probes:
a `develop` base with terminal and accepted RFC documents, a session branch
on top, and helpers to commit, delete and `git revert` inside it.</purpose>
<non-goals>
  <item>No production code — test scaffolding only.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0088: terminal-RFC delta fixtures</item>
</CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { ForgeRuntimeContext } from "../../../src/types.ts";

export function sh(repo: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    },
  }).trim();
}

export function writeFiles(repo: string, files: Record<string, string | null>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(repo, rel);
    if (content === null) {
      rmSync(abs, { force: true });
      continue;
    }
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

/** Write (or delete with null) and commit; returns the new HEAD sha. */
export function commit(repo: string, message: string, files: Record<string, string | null>): string {
  writeFiles(repo, files);
  sh(repo, ["add", "-A"]);
  sh(repo, ["commit", "-q", "--allow-empty", "-m", message]);
  return sh(repo, ["rev-parse", "HEAD"]);
}

export function revert(repo: string, sha: string): string {
  sh(repo, ["revert", "--no-edit", sha]);
  return sh(repo, ["rev-parse", "HEAD"]);
}

export interface RfcDocOptions {
  id: string;
  status: "draft" | "accepted" | "implemented";
  title?: string;
  /** Probe bindings: criterion → test file. */
  probes?: Record<string, string>;
  /** Criterion lines: id → text; checked when the RFC is implemented. */
  criteria?: Record<string, string>;
  /** `(evidence: test:<file>)` annotations per criterion (implemented only). */
  testAnnotations?: Record<string, string>;
  amends?: string[];
  amendedBy?: string[];
  replaces?: Array<{ criterion: string; by: string; reason: string }>;
  extraBody?: string;
  /** Default 2026-06-01 — before the metadata and probe-binding cutoffs, so fixtures stay minimal. */
  createdAt?: string;
}

export function rfcDoc(o: RfcDocOptions): string {
  const probes = Object.entries(o.probes ?? {});
  const criteria = Object.entries(o.criteria ?? { "AC-1": "THE system SHALL work" });
  for (let n = 90; criteria.length < 3; n++) criteria.push([`AC-${n}`, `THE fixture SHALL hold filler ${n}`]);
  const checked = o.status === "implemented";
  const list = (key: string, values: string[] | undefined) =>
    values === undefined || values.length === 0 ? `${key}: []\n` : `${key}:\n${values.map((v) => `  - ${v}`).join("\n")}\n`;
  const fm =
    `id: ${o.id}\n` +
    `title: "${o.title ?? `${o.id} fixture`}"\n` +
    `status: ${o.status}\n` +
    `kind: contract\nscope: workspace\nowners:\n  - architecture\n` +
    `reviewers:\n  - human:fixture\n` +
    `createdAt: ${o.createdAt ?? "2026-06-01"}\nupdatedAt: 2026-12-22\n` +
    `implementedAt: ${checked ? "2026-12-22" : ""}\nclosedAt:\n` +
    `supersedes: []\nsupersededBy:\n` +
    list("amends", o.amends) +
    list("amendedBy", o.amendedBy) +
    `related: []\nversionBump: patch\n` +
    (o.replaces !== undefined
      ? `replaces:\n${o.replaces.map((r) => `  - criterion: ${r.criterion}\n    by: ${r.by}\n    reason: "${r.reason}"`).join("\n")}\n`
      : "") +
    (probes.length > 0
      ? `acceptance:\n${probes
          .map(([criterion, file]) => `  - probe: test\n    criterion: ${criterion}\n    file: "${file}"\n    expect:\n      exitCode: 0`)
          .join("\n")}\n`
      : "");
  const lines = criteria
    .map(([id, text]) => {
      const annotation = o.testAnnotations?.[id];
      const evidence = annotation !== undefined ? `test:${annotation}` : `probe:${id}`;
      return `- [${checked ? "x" : " "}] ${id}: ${text} (evidence: ${evidence})`;
    })
    .join("\n");
  const sections = ["Context", "Problem", "Decision", "Architectural fit", "Design", "Rollout", "Alternatives considered", "Risks"]
    .map((name) => `## ${name}\n\nFixture.\n\n`)
    .join("");
  return `---\n${fm}---\n\n# ${o.id}: fixture\n\n${sections}${o.extraBody ?? ""}## Acceptance criteria\n\n${lines}\n\n## Implementation notes for agents\n\nFixture.\n`;
}

export function rfcPath(id: string, slug = "fixture"): string {
  return `docs/rfcs/rfc-${id.slice(4)}-${slug}.md`;
}

export interface FixtureRepo {
  repo: string;
  base: string;
  cleanup(): void;
}

/** `develop` with the given files committed, then a checked-out session branch. */
export function makeRepo(files: Record<string, string>, branch = "auto/session-261222-01-fixture"): FixtureRepo {
  const repo = mkdtempSync(join(tmpdir(), "forge-rfc0088-"));
  sh(repo, ["init", "-q", "-b", "develop"]);
  sh(repo, ["config", "commit.gpgsign", "false"]);
  const base = commit(repo, "chore: base", files);
  sh(repo, ["checkout", "-q", "-b", branch]);
  return { repo, base, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

export function quietContext(workspaceRoot: string): ForgeRuntimeContext {
  return {
    workspaceRoot,
    logger: { info: () => {}, success: () => {}, warn: () => {}, error: () => {}, section: () => {} },
    dryRun: false,
    outputFormat: "json",
  } as ForgeRuntimeContext;
}

/** The Continuum 2026-12-22 shape: an implemented RFC whose AC-12/AC-13 name one test file twice. */
export function continuumShape(): Record<string, string> {
  const test = "packages/app/test/marketplace-preview.test.ts";
  return {
    [rfcPath("RFC-0004")]: rfcDoc({
      id: "RFC-0004",
      status: "implemented",
      criteria: { "AC-12": "THE preview SHALL show the listing", "AC-13": "THE preview SHALL show only draft data" },
      probes: { "AC-12": test, "AC-13": test },
      testAnnotations: { "AC-13": test },
    }),
    [test]: "export {};\n",
    "packages/app/src/index.ts": "export const x = 1;\n",
  };
}
