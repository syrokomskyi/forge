/*
<MODULE_CONTRACT>
<purpose>AC-1/AC-2 (RFC-0045 phase 2): document creation at a business root
without a declared schema refuses with a typed diagnostic naming the missing
capability; when the manifest declares a documents registry, rfc.validate
validates documents of the declared schema against its declared rulebook
rather than the product template.</purpose>
<non-goals>
  <item>Not a contract source of truth — the RFC and implementation own the behaviour.</item>
</non-goals>
</MODULE_CONTRACT>
*/

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

import { runRfcCreate } from "../../os/rfc/handlers/list-create.ts";
import { runRfcValidate } from "../../os/rfc/handlers/validate.ts";
import type { ForgeRuntimeContext } from "../types.ts";

let root: string;

const context = (): ForgeRuntimeContext => ({
  workspaceRoot: root,
  dryRun: false,
  logger: {
    info: () => {},
    warn: () => {},
    error: () => {},
    success: () => {},
    section: () => {},
    getEvents: () => [],
  } as never,
  outputFormat: "json",
  io: undefined as never,
});

const BUSINESS_MANIFEST = `schema: forge/config@1
business:
  schema: forge/business@1
  role: business-control-plane
  mode: direct
  forgeVersion: 11.0.0
  productsDir: products
  roster: system/business-products.yaml
`;

async function seed(forgeYaml: string) {
  root = await mkdtemp(join(tmpdir(), "bizdoc-"));
  execFileSync("git", ["init", "-b", "develop"], { cwd: root, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: root });
  await mkdir(join(root, "docs", "rfcs"), { recursive: true });
  await mkdir(join(root, "system"), { recursive: true });
  await writeFile(join(root, "forge.yaml"), forgeYaml, "utf8");
  await writeFile(
    join(root, "system", "business-products.yaml"),
    "schema: forge/business-roster@1\nproducts: []\n",
    "utf8",
  );
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["commit", "-qm", "seed"], { cwd: root, stdio: "ignore" });
  return root;
}

const createFlags = (extra: Record<string, unknown> = {}) => ({
  title: "serializable operator decision windows",
  kind: "policy",
  scope: "workspace",
  ...extra,
});

describe("AC-1: schema-less creation at a business root refuses at creation time", () => {
  beforeEach(async () => {
    await seed(BUSINESS_MANIFEST);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("rfc.create refuses typed BIZ-DOC-01 naming the missing documents declaration", async () => {
    const result = await runRfcCreate({ flags: createFlags() } as never, context());
    expect(result.exitCode).toBe(1);
    const diagnostics = (result.data as { diagnostics?: Array<{ ruleId?: string; message?: string }> })?.diagnostics ?? [];
    const doc = diagnostics.find((d) => d.ruleId === "BIZ-DOC-01");
    expect(doc, JSON.stringify(result.data)).toBeTruthy();
    expect(doc!.message).toMatch(/documents/);
    // Nothing scaffolded — creation never admits a shape the lifecycle cannot execute.
    const { readdir } = await import("node:fs/promises");
    const files = await readdir(join(root, "docs", "rfcs"));
    expect(files.filter((f) => f.endsWith(".md"))).toEqual([]);
  });
});


describe("round-0 F5: creation refuses on uncertain topology even with a declared registry", () => {
  beforeEach(async () => {
    await seed(MANIFEST_WITH_DOCS);
    await mkdir(join(root, "system", "templates"), { recursive: true });
    await writeFile(join(root, "system", "templates", "business-rfc.rulebook.yaml"), RULEBOOK, "utf8");
    await writeFile(
      join(root, "system", "templates", "business-rfc.md"),
      "---\nid: BRFC-0000\ntitle: template\nstatus: draft\nschema: warpgogol/business-rfc@1\n---\n\n## Context\n\n## Decision\n",
      "utf8",
    );
    // Malformed intermediate evidence makes discovery uncertain beneath the valid root.
    await mkdir(join(root, "products", "broken"), { recursive: true });
    await writeFile(join(root, "products", "broken", "forge.yaml"), "- not-a-mapping\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "uncertain"], { cwd: root, stdio: "ignore" });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("rfc.create refuses typed BIZ-DOC-01 rather than trusting unproven declarations", async () => {
    const nested = join(root, "products", "broken", "deep");
    await mkdir(nested, { recursive: true });
    const nestedContext = { ...context(), workspaceRoot: nested };
    const result = await runRfcCreate(
      { flags: { title: "serializable operator decision windows", kind: "policy", scope: "workspace" } } as never,
      nestedContext,
    );
    expect(result.exitCode).toBe(1);
    expect((result.data as { status?: string })?.status).toBe("blocked");
  });
});

const MANIFEST_WITH_DOCS = `schema: forge/config@1
business:
  schema: forge/business@1
  role: business-control-plane
  mode: direct
  forgeVersion: 11.0.0
  productsDir: products
  roster: system/business-products.yaml
  documents:
    rfc:
      schema: warpgogol/business-rfc@1
      template: system/templates/business-rfc.md
      rulebook: system/templates/business-rfc.rulebook.yaml
`;

const RULEBOOK = `schema: forge/document-rulebook@1
idPattern: "^BRFC-\\\\d{4}$"
frontmatter:
  required:
    - id
    - status
  allowed:
    - id
    - title
    - status
    - schema
  values:
    status:
      - draft
      - accepted
      - implemented
sections:
  required:
    - "## Context"
    - "## Decision"
`;

const CONFORMING_DOC = `---
id: BRFC-0001
title: "Serializable operator decision windows"
status: draft
schema: warpgogol/business-rfc@1
---

## Context

Operators decide in conversation; nothing survives.

## Decision

Decisions become ledger records.
`;

describe("AC-2: declared schema validates against its declared rulebook", () => {
  beforeEach(async () => {
    await seed(MANIFEST_WITH_DOCS);
    await mkdir(join(root, "system", "templates"), { recursive: true });
    await writeFile(join(root, "system", "templates", "business-rfc.rulebook.yaml"), RULEBOOK, "utf8");
    await writeFile(
      join(root, "system", "templates", "business-rfc.md"),
      "---\nid: BRFC-0000\ntitle: template\nstatus: draft\nschema: warpgogol/business-rfc@1\n---\n\n## Context\n\n## Decision\n",
      "utf8",
    );
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "templates"], { cwd: root, stdio: "ignore" });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("a conforming document of the declared schema passes without product-template violations", async () => {
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), CONFORMING_DOC, "utf8");
    const result = await runRfcValidate({ flags: { id: "BRFC-0001" } } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string; message?: string }> })?.violations ?? [];
    // Product rules (V-xx frontmatter/section doctrine) must not fire on a
    // rulebook-conforming business document.
    expect(violations.filter((v) => /missing.*section|unknown.*key|invalid scope/i.test(v.message ?? ""))).toEqual([]);
  });

  test("a document violating the declared rulebook reports rulebook violations", async () => {
    const bad = CONFORMING_DOC.replace("## Decision", "## Resolution");
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), bad, "utf8");
    const result = await runRfcValidate({ flags: { id: "BRFC-0001" } } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string; message?: string }> })?.violations ?? [];
    // Discriminating assertion: the violation must come from the declared
    // rulebook (BIZ-DOC-V*), never from product template doctrine.
    expect(
      violations.some((v) => v.rule === "BIZ-DOC-V5" && /Decision/.test(v.message ?? "")),
      JSON.stringify(violations),
    ).toBe(true);
    expect(violations.filter((v) => /^V-\d+$/.test(v.rule ?? ""))).toEqual([]);
  });

  test("creation refuses when the generated content would fail its own declared rulebook (round-0 F3)", async () => {
    // Template missing the rulebook-required "## Decision" section — every
    // generated document would violate, so creation must refuse rather than
    // materialize an unexecutable shape.
    await writeFile(
      join(root, "system", "templates", "business-rfc.md"),
      "---\nid: BRFC-0000\ntitle: template\nstatus: draft\nschema: warpgogol/business-rfc@1\n---\n\n## Context\n",
      "utf8",
    );
    await expect(
      runRfcCreate(
        { flags: { title: "serializable operator decision windows", kind: "policy", scope: "workspace" } } as never,
        context(),
      ),
    ).rejects.toThrow(/rulebook/);
    const { readdir } = await import("node:fs/promises");
    const files = await readdir(join(root, "docs", "rfcs"));
    expect(files.filter((f) => f.endsWith(".md"))).toEqual([]);
  });

  test("a schema-less document in declared business territory violates BIZ-DOC-V6, never laundered through product rules (round-0 F2)", async () => {
    const productShaped = CONFORMING_DOC.replace("schema: warpgogol/business-rfc@1\n", "").replace("id: BRFC-0001", "id: RFC-0007");
    await writeFile(join(root, "docs", "rfcs", "rfc-0007-product-shaped.md"), productShaped, "utf8");
    const result = await runRfcValidate({ flags: {} } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string }> })?.violations ?? [];
    expect(violations.some((v) => v.rule === "BIZ-DOC-V6"), JSON.stringify(violations)).toBe(true);
  });

  test("duplicate ids across rulebook documents violate BIZ-DOC-V7 (round-0 F2)", async () => {
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-alpha.md"), CONFORMING_DOC, "utf8");
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-beta.md"), CONFORMING_DOC, "utf8");
    const result = await runRfcValidate({ flags: {} } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string }> })?.violations ?? [];
    expect(violations.some((v) => v.rule === "BIZ-DOC-V7"), JSON.stringify(violations)).toBe(true);
  });

  test("creation WITH declaration uses the declared template and schema-derived id allocation", async () => {
    const result = await runRfcCreate(
      { flags: { title: "serializable operator decision windows", kind: "policy", scope: "workspace" } } as never,
      context(),
    );
    expect((result.data as { status?: string })?.status, JSON.stringify(result.data)).toBe("ok");
    const file = (result.data as { file?: string })?.file ?? "";
    expect(file).toMatch(/brfc-0001-/);
    const { readFile } = await import("node:fs/promises");
    const content = await readFile(join(root, file), "utf8");
    expect(content).toContain("id: BRFC-0001");
    expect(content).toContain("schema: warpgogol/business-rfc@1");
  });
});
