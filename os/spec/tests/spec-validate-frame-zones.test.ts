/*
<MODULE_CONTRACT>
<purpose>Prove RFC-0066 frame-zone behaviors — mockups/evidence exclusion, frame-block schema validation, closed-vocabulary strictness.</purpose>
<non-goals><item>Do not duplicate existing consumer/integrity rule tests.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
<item>RFC-0066: initial coverage — AC-1/AC-2/AC-3/AC-6 behaviors.</item>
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

async function run(workspaceRoot: string) {
  const result = await runSpecValidate({ argv: [], flags: { spec: "example" } }, ctx(workspaceRoot));
  return result.data as {
    status: string;
    specs: Array<{ violations: Array<{ rule: string; message: string }> }>;
  };
}

describe("spec.validate frame zones (RFC-0066)", () => {
  it("AC-1: files under mockups/ and evidence/ do not fail SPEC-01", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spec-frame-zones-"));
    roots.push(workspaceRoot);
    const specDir = await writeSpec(workspaceRoot);
    await fs.mkdir(path.join(specDir, "amendments"), { recursive: true });
    await fs.writeFile(path.join(specDir, "amendments", "note.txt"), "x");
    await fs.mkdir(path.join(specDir, "mockups"), { recursive: true });
    await fs.writeFile(path.join(specDir, "mockups", "form.html"), "<html></html>");
    await fs.mkdir(path.join(specDir, "evidence", "prototypes"), { recursive: true });
    await fs.writeFile(path.join(specDir, "evidence", "prototypes", "note.txt"), "x");
    const result = await run(workspaceRoot);
    const violations = result.specs[0]?.violations ?? [];
    expect(violations.filter((v) => v.rule === "SPEC-01")).toEqual([]);
  });

  it("RFC-0070 AC-2: nested lookalike zone names do not escape SPEC-01", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spec-frame-zones-"));
    roots.push(workspaceRoot);
    const specDir = await writeSpec(workspaceRoot);
    for (const zone of ["amendments", "mockups", "evidence"]) {
      const dir = path.join(specDir, "snapshot", zone);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, `${zone}.txt`), "unmanifested");
    }
    const result = await run(workspaceRoot);
    const spec01 = (result.specs[0]?.violations ?? []).filter((v) => v.rule === "SPEC-01");
    for (const zone of ["amendments", "mockups", "evidence"]) {
      expect(spec01.some((v) => v.message.includes(`snapshot/${zone}/${zone}.txt`))).toBe(true);
    }
    expect(result.status).toBe("fail");
  });

  it("AC-2: unknown lane or seam status fails with schema error naming the value", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spec-frame-zones-"));
    roots.push(workspaceRoot);
    await writeSpec(workspaceRoot, `frame:
  lane: heavy
  seams: []
`);
    const result = await run(workspaceRoot);
    const messages = (result.specs[0]?.violations ?? []).map((v) => v.message).join("\n");
    expect(messages).toContain("heavy");
    expect(result.status).toBe("fail");
  });

  it("AC-2b: unknown seam status fails naming the value", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spec-frame-zones-"));
    roots.push(workspaceRoot);
    await writeSpec(workspaceRoot, `frame:
  lane: standard
  seams:
    - id: api-behavior
      surface: backend
      status: guessed
`);
    const result = await run(workspaceRoot);
    const messages = (result.specs[0]?.violations ?? []).map((v) => v.message).join("\n");
    expect(messages).toContain("guessed");
  });

  it("AC-3: files outside the closed zone vocabulary still fail SPEC-01", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spec-frame-zones-"));
    roots.push(workspaceRoot);
    const specDir = await writeSpec(workspaceRoot);
    await fs.writeFile(path.join(specDir, "stray-notes.md"), "not in manifest");
    const result = await run(workspaceRoot);
    const spec01 = (result.specs[0]?.violations ?? []).filter((v) => v.rule === "SPEC-01");
    expect(spec01.some((v) => v.message.includes("stray-notes.md"))).toBe(true);
  });

  it("AC-6: absent frame block passes exactly as before", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spec-frame-zones-"));
    roots.push(workspaceRoot);
    await writeSpec(workspaceRoot);
    const result = await run(workspaceRoot);
    expect(result.status).toBe("pass");
  });

  it("valid frame block passes", async () => {
    const workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "spec-frame-zones-"));
    roots.push(workspaceRoot);
    await writeSpec(workspaceRoot, `frame:
  lane: program
  seams:
    - id: api-behavior
      surface: backend
      status: approved
`);
    const result = await run(workspaceRoot);
    expect(result.status).toBe("pass");
  });
});
