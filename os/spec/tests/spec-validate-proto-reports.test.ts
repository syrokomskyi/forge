/*
<MODULE_CONTRACT>
<purpose>Prove RFC-0067 proto-report validation behaviors — malformed reports fail, orphan seams fail, absence is lawful.</purpose>
<non-goals><item>Do not duplicate frame-zone exclusion or schema unit tests.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
<item>RFC-0067: initial coverage — AC-3/AC-4/AC-7 behaviors.</item>
</CHANGE_SUMMARY>
*/

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ForgeRuntimeContext } from "../../../src/types.ts";
import { runSpecValidate } from "../spec-validate.ts";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

function ctx(workspaceRoot: string): ForgeRuntimeContext {
  return { workspaceRoot, dryRun: false, outputFormat: "json",
    logger: { section() {}, info() {}, warn() {}, error() {}, success() {} } } as ForgeRuntimeContext;
}

async function writeSpec(workspaceRoot: string, frameYaml = ""): Promise<string> {
  const specDir = path.join(workspaceRoot, "docs/specs/example");
  await fs.mkdir(specDir, { recursive: true });
  await fs.writeFile(path.join(specDir, "forge-spec.yaml"), `schema: forge/spec@1
id: example
title: Example
version: 1.0.0
status: accepted
reviewers: []
sourceNote: test fixture
vendoredAt: 2026-10-09
documents: {}
decisions: []
rfcs: []
waves: []
${frameYaml}`);
  await fs.writeFile(path.join(specDir, "integrity.yaml"), "schema: forge/spec-integrity@1\nfiles: {}\n");
  return specDir;
}

const validReport = `schema: forge/proto-report@1
seam: api-behavior
spec_revision: sha256:abc
created: "2026-12-12"
question: Does the API paginate as assumed?
method: minimal probe script
environment: node 24 staging
findings:
  - statement: cursor expires after 60s
    spec_impact: contradicts
    amendment_ref: AMD-003
reproduction: rebuild tree at manifest digest
integrity:
  tree_sha256: ${"a".repeat(64)}
  manifest: "probe.ts:deadbeef"
disposal:
  deleted: true
  deleted_at: "2026-12-12"
`;

async function run(workspaceRoot: string) {
  const result = await runSpecValidate({ argv: [], flags: { spec: "example" } }, ctx(workspaceRoot));
  return result.data as {
    status: string;
    specs: Array<{ violations: Array<{ rule: string; message: string }> }>;
  };
}

const FRAME = `frame:
  lane: standard
  seams:
    - id: api-behavior
      surface: backend
      status: approved
`;

describe("spec.validate proto-reports (RFC-0067)", () => {
  it("AC-3: schema-violating report fails naming file and rule", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spec-proto-"));
    roots.push(workspaceRoot);
    const specDir = await writeSpec(workspaceRoot, FRAME);
    const dir = path.join(specDir, "evidence", "prototypes");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "api-behavior-proto-report.yaml"), validReport.replace("findings:", "findings: [] #").replace("    spec_impact", "x").slice(0, 0) + "schema: forge/proto-report@1\nseam: api-behavior\nfindings: []\n");
    const result = await run(workspaceRoot);
    const spec19 = (result.specs[0]?.violations ?? []).filter((v) => v.rule === "SPEC-19");
    expect(spec19.length).toBeGreaterThan(0);
    expect(spec19[0]!.message).toContain("api-behavior-proto-report.yaml");
    expect(result.status).toBe("fail");
  });

  it("AC-4: report naming unlisted seam fails as orphan evidence", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spec-proto-"));
    roots.push(workspaceRoot);
    const specDir = await writeSpec(workspaceRoot, FRAME);
    const dir = path.join(specDir, "evidence", "prototypes");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "ghost-proto-report.yaml"), validReport.replace("seam: api-behavior", "seam: ghost-seam"));
    const result = await run(workspaceRoot);
    const spec20 = (result.specs[0]?.violations ?? []).filter((v) => v.rule === "SPEC-20");
    expect(spec20.length).toBe(1);
    expect(spec20[0]!.message).toContain("ghost-seam");
  });

  it("valid report for a listed seam passes", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spec-proto-"));
    roots.push(workspaceRoot);
    const specDir = await writeSpec(workspaceRoot, FRAME);
    const dir = path.join(specDir, "evidence", "prototypes");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "api-behavior-proto-report.yaml"), validReport);
    const result = await run(workspaceRoot);
    expect(result.status).toBe("pass");
  });

  it("RFC-0071 AC-2: frameless non-prototype evidence does not trigger SPEC-21", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spec-proto-"));
    roots.push(workspaceRoot);
    const specDir = await writeSpec(workspaceRoot);
    const dir = path.join(specDir, "evidence", "critiques");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "cold-read.md"), "critique record");
    const result = await run(workspaceRoot);
    expect((result.specs[0]?.violations ?? []).filter((v) => v.rule === "SPEC-21")).toEqual([]);
    expect(result.status).toBe("pass");
  });

  it("RFC-0071 AC-1: empty prototypes zone without a frame fails closed with SPEC-21", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spec-proto-"));
    roots.push(workspaceRoot);
    const specDir = await writeSpec(workspaceRoot);
    await fs.mkdir(path.join(specDir, "evidence", "prototypes"), { recursive: true });
    const result = await run(workspaceRoot);
    const spec21 = (result.specs[0]?.violations ?? []).filter((v) => v.rule === "SPEC-21");
    expect(spec21.length).toBe(1);
    expect(spec21[0]!.message).toContain("no frame block");
    expect(result.status).toBe("fail");
  });

  it("RFC-0071 AC-1/AC-3: malformed report without a frame keeps SPEC-19 and adds SPEC-21", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spec-proto-"));
    roots.push(workspaceRoot);
    const specDir = await writeSpec(workspaceRoot);
    const dir = path.join(specDir, "evidence", "prototypes");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "broken-proto-report.yaml"), "schema: forge/proto-report@1\nseam: ghost\n");
    const result = await run(workspaceRoot);
    const rules = (result.specs[0]?.violations ?? []).map((v) => v.rule);
    expect(rules).toContain("SPEC-21");
    expect(rules).toContain("SPEC-19");
  });

  it("RFC-0071: prototypes zone with a frame does not trigger SPEC-21", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spec-proto-"));
    roots.push(workspaceRoot);
    const specDir = await writeSpec(workspaceRoot, FRAME);
    await fs.mkdir(path.join(specDir, "evidence", "prototypes"), { recursive: true });
    const result = await run(workspaceRoot);
    expect((result.specs[0]?.violations ?? []).filter((v) => v.rule === "SPEC-21")).toEqual([]);
    expect(result.status).toBe("pass");
  });

  it("AC-7: spec with no frame zones at all passes exactly as before", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spec-proto-"));
    roots.push(workspaceRoot);
    await writeSpec(workspaceRoot);
    const result = await run(workspaceRoot);
    expect(result.status).toBe("pass");
  });
});
