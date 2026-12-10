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
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

import { runRfcCreate } from "../../os/rfc/handlers/list-create.ts";
import { runRfcValidate } from "../../os/rfc/handlers/validate.ts";
import { runRfcImplementStamp } from "../../os/rfc/handlers/implement-stamp.ts";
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
    // Round-9 observation: the diagnostic must name the ACTUAL cause —
    // uncertain discovery, not a missing registry this fixture does have.
    const diagnostics = (result.data as { diagnostics?: Array<{ message?: string; fixHint?: string }> })?.diagnostics ?? [];
    expect(diagnostics.some((d) => /uncertain/.test(d.message ?? "") && !/no declared documents/.test(d.message ?? ""))).toBe(true);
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

describe("round-3 regression pins", () => {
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

  test("a required heading inside a code fence does not satisfy the section requirement", async () => {
    // The heading exists ONLY inside a fenced sample — it is prose evidence,
    // not a section of this document.
    const fenced = CONFORMING_DOC.replace("## Decision\n", "notes follow\n\n```markdown\n## Decision\n```\n");
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), fenced, "utf8");
    const result = await runRfcValidate({ flags: { id: "BRFC-0001" } } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string; message?: string }> })?.violations ?? [];
    expect(
      violations.some((v) => v.rule === "BIZ-DOC-V5" && /Decision/.test(v.message ?? "")),
      JSON.stringify(violations),
    ).toBe(true);
  });

  test("creation refuses when the template does not bind the declared schema", async () => {
    await writeFile(
      join(root, "system", "templates", "business-rfc.md"),
      "---\nid: BRFC-0000\ntitle: template\nstatus: draft\n---\n\n## Context\n\n## Decision\n",
      "utf8",
    );
    await expect(
      runRfcCreate(
        { flags: { title: "serializable operator decision windows", kind: "policy", scope: "workspace" } } as never,
        context(),
      ),
    ).rejects.toThrow(/schema/);
  });

  test("allocation sees frontmatter-carried identity in arbitrarily-named files (round-4)", async () => {
    // notes.md does not encode its id in the filename — allocation must still
    // see BRFC-0001 and allocate BRFC-0002, never duplicate the identity.
    await writeFile(join(root, "docs", "rfcs", "notes.md"), CONFORMING_DOC, "utf8");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "notes"], { cwd: root, stdio: "ignore" });
    await runRfcCreate(
      { flags: { title: "serializable operator decision windows", kind: "policy", scope: "workspace" } } as never,
      context(),
    );
    const { readdir, readFile } = await import("node:fs/promises");
    const files = (await readdir(join(root, "docs", "rfcs"))).filter((f) => f.endsWith(".md") && f !== "notes.md");
    expect(files.length).toBe(1);
    const created = await readFile(join(root, "docs", "rfcs", files[0]!), "utf8");
    expect(created).toMatch(/^id: BRFC-0002$/m);
  });

  test("a four-backtick fence is not closed by a three-backtick line (round-4)", async () => {
    // The heading is inside a four-backtick block — the three-backtick line is
    // content, not a close, so "## Decision" never becomes a real section.
    const fenced = CONFORMING_DOC.replace("## Decision\n", "notes\n\n````markdown\n```\n## Decision\n````\n");
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), fenced, "utf8");
    const result = await runRfcValidate({ flags: { id: "BRFC-0001" } } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string; message?: string }> })?.violations ?? [];
    expect(
      violations.some((v) => v.rule === "BIZ-DOC-V5" && /Decision/.test(v.message ?? "")),
      JSON.stringify(violations),
    ).toBe(true);
  });

  test("a fence run followed by content is not a closing fence (round-5)", async () => {
    // "```not-a-close" is content inside the block — the heading after it is
    // still fenced and must not satisfy the required section.
    const fenced = CONFORMING_DOC.replace("## Decision\n", "notes\n\n```\n```not-a-close\n## Decision\n```\n");
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), fenced, "utf8");
    const result = await runRfcValidate({ flags: { id: "BRFC-0001" } } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string; message?: string }> })?.violations ?? [];
    expect(
      violations.some((v) => v.rule === "BIZ-DOC-V5" && /Decision/.test(v.message ?? "")),
      JSON.stringify(violations),
    ).toBe(true);
  });

  test("single-quoted frontmatter ids are visible to allocation (round-5)", async () => {
    await writeFile(
      join(root, "docs", "rfcs", "notes.md"),
      CONFORMING_DOC.replace("id: BRFC-0001", "id: 'BRFC-0001'"),
      "utf8",
    );
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "notes"], { cwd: root, stdio: "ignore" });
    await runRfcCreate(
      { flags: { title: "serializable operator decision windows", kind: "policy", scope: "workspace" } } as never,
      context(),
    );
    const { readdir, readFile } = await import("node:fs/promises");
    const files = (await readdir(join(root, "docs", "rfcs"))).filter((f) => f.endsWith(".md") && f !== "notes.md");
    expect(files.length).toBe(1);
    const created = await readFile(join(root, "docs", "rfcs", files[0]!), "utf8");
    expect(created).toMatch(/^id: BRFC-0002$/m);
  });

  test("inline-commented frontmatter ids are visible to allocation (round-6)", async () => {
    // YAML scalar semantics: the comment is not part of the id value.
    await writeFile(
      join(root, "docs", "rfcs", "notes.md"),
      CONFORMING_DOC.replace("id: BRFC-0001", "id: BRFC-0001 # note"),
      "utf8",
    );
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "notes"], { cwd: root, stdio: "ignore" });
    await runRfcCreate(
      { flags: { title: "serializable operator decision windows", kind: "policy", scope: "workspace" } } as never,
      context(),
    );
    const { readdir, readFile } = await import("node:fs/promises");
    const files = (await readdir(join(root, "docs", "rfcs"))).filter((f) => f.endsWith(".md") && f !== "notes.md");
    expect(files.length).toBe(1);
    const created = await readFile(join(root, "docs", "rfcs", files[0]!), "utf8");
    expect(created).toMatch(/^id: BRFC-0002$/m);
  });

  test("--revisit refuses typed in declared territory rather than being silently ignored (round-2, supersedes round-6)", async () => {
    // Round-6 established the machinery is inert; round-2 established that
    // inert-but-silent is dishonest — a caller requesting acknowledgement of a
    // precedent must not get a successful creation without that acknowledgement.
    // The flag now joins the BIZ-DOC-02 product-doctrine refusal.
    const result = await runRfcCreate(
      { flags: { title: "serializable operator decision windows", kind: "policy", scope: "workspace", revisit: "BRFC-0001" } } as never,
      context(),
    );
    expect(result.exitCode).toBe(1);
    const diagnostics = (result.data as { diagnostics?: Array<{ ruleId?: string }> })?.diagnostics ?? [];
    expect(diagnostics.some((d) => d.ruleId === "BIZ-DOC-02"), JSON.stringify(result.data)).toBe(true);
    const { readdir } = await import("node:fs/promises");
    const files = (await readdir(join(root, "docs", "rfcs"))).filter((f) => f.endsWith(".md"));
    expect(files.length).toBe(0);
  });

  test("the product near-duplicate machinery is inert for declared-schema creation (round-6)", async () => {
    // Declared creation without any product-doctrine flags proceeds with no
    // decision-log scoring, no related injection, no Decision markers.
    const result = await runRfcCreate(
      { flags: { title: "serializable operator decision windows", kind: "policy", scope: "workspace" } } as never,
      context(),
    );
    expect((result.data as { status?: string })?.status).not.toBe("blocked");
    const { readdir } = await import("node:fs/promises");
    const files = (await readdir(join(root, "docs", "rfcs"))).filter((f) => f.endsWith(".md"));
    expect(files.length).toBe(1);
  });

  test("generated documents carry the requested title, not the stale template title (round-7)", async () => {
    await runRfcCreate(
      { flags: { title: "serializable operator decision windows", kind: "policy", scope: "workspace" } } as never,
      context(),
    );
    const { readdir, readFile } = await import("node:fs/promises");
    const files = (await readdir(join(root, "docs", "rfcs"))).filter((f) => f.endsWith(".md"));
    expect(files.length).toBe(1);
    const created = await readFile(join(root, "docs", "rfcs", files[0]!), "utf8");
    expect(created).toMatch(/^title: "serializable operator decision windows"$/m);
    expect(created).not.toMatch(/^title: template$/m);
  });

  test("unterminated frontmatter fails allocation closed (round-7)", async () => {
    // An opening fence without a close is malformed evidence — allocation must
    // refuse rather than risk duplicating an uninterpretable claimed identity.
    await writeFile(join(root, "docs", "rfcs", "broken.md"), "---\nid: BRFC-0007\nno closing fence\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "broken"], { cwd: root, stdio: "ignore" });
    await expect(
      runRfcCreate(
        { flags: { title: "serializable operator decision windows", kind: "policy", scope: "workspace" } } as never,
        context(),
      ),
    ).rejects.toThrow(/unterminated|unparseable|uniqueness/);
  });

  test("rfc.validate --id targets frontmatter-carried identity in arbitrarily named files (round-7)", async () => {
    await writeFile(join(root, "docs", "rfcs", "notes.md"), CONFORMING_DOC, "utf8");
    const result = await runRfcValidate({ flags: { id: "BRFC-0001" } } as never, context());
    // The file is FOUND by identity — no "No RFC file found" throw, and the
    // conforming document validates clean of rulebook violations.
    const violations = (result.data as { violations?: Array<{ rule?: string }> })?.violations ?? [];
    expect(violations.filter((v) => v.rule === "BIZ-DOC-V5")).toEqual([]);
  });

  test("an unanchored declared idPattern still requires whole-string identity (round-8)", async () => {
    await writeFile(
      join(root, "system", "templates", "business-rfc.rulebook.yaml"),
      RULEBOOK.replace('idPattern: "^BRFC-\\\\d{4}$"', 'idPattern: "^BRFC-\\\\d{4}"'),
      "utf8",
    );
    const suffixed = CONFORMING_DOC.replace("id: BRFC-0001", "id: BRFC-0001-extra");
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-extra-x.md"), suffixed, "utf8");
    const result = await runRfcValidate({ flags: {} } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string; message?: string }> })?.violations ?? [];
    expect(
      violations.some((v) => v.rule === "BIZ-DOC-V1"),
      JSON.stringify(violations),
    ).toBe(true);
  });

  test("a bare declared section means heading text, never a plain prose line (round-8)", async () => {
    await writeFile(
      join(root, "system", "templates", "business-rfc.rulebook.yaml"),
      RULEBOOK.replace('"## Decision"', '"Decision"'),
      "utf8",
    );
    // The word Decision appears as a plain body line, never as a heading.
    const prosaic = CONFORMING_DOC.replace("## Decision\n", "Decision\n");
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), prosaic, "utf8");
    const result = await runRfcValidate({ flags: { id: "BRFC-0001" } } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string; message?: string }> })?.violations ?? [];
    expect(
      violations.some((v) => v.rule === "BIZ-DOC-V5" && /Decision/.test(v.message ?? "")),
      JSON.stringify(violations),
    ).toBe(true);
  });

  test("creation refuses up front when the declared fixed-width id space is exhausted", async () => {
    await writeFile(
      join(root, "system", "templates", "business-rfc.rulebook.yaml"),
      RULEBOOK.replace("\\\\d{4}", "\\\\d{1}"),
      "utf8",
    );
    // BRFC-9 already exists — the next number 10 cannot fit the 1-digit width.
    await writeFile(
      join(root, "docs", "rfcs", "brfc-9-existing.md"),
      CONFORMING_DOC.replace("BRFC-0001", "BRFC-9"),
      "utf8",
    );
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "brfc9"], { cwd: root, stdio: "ignore" });
    await expect(
      runRfcCreate(
        { flags: { title: "serializable operator decision windows", kind: "policy", scope: "workspace" } } as never,
        context(),
      ),
    ).rejects.toThrow(/exhausted/);
    // No new document materialized.
    const { readdir } = await import("node:fs/promises");
    const files = (await readdir(join(root, "docs", "rfcs"))).filter((f) => f.endsWith(".md"));
    expect(files).toEqual(["brfc-9-existing.md"]);
  });
});

const ACCEPTED_DOC = `---
id: BRFC-0001
title: "Serializable operator decision windows"
status: accepted
schema: warpgogol/business-rfc@1
---

## Context

Operators decide in conversation; nothing survives.

## Decision

Decisions become ledger records.
`;

describe("OBS-P2-2: schema-aware stamping in declared business territory", () => {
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

  test("stamp resolves a declared document by frontmatter identity, not filename", async () => {
    // Arbitrarily named — filename carries no identity evidence.
    await writeFile(join(root, "docs", "rfcs", "notes.md"), ACCEPTED_DOC, "utf8");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "doc"], { cwd: root, stdio: "ignore" });
    const result = await runRfcImplementStamp({ flags: { id: "BRFC-0001" } } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string; message?: string }> })?.violations ?? [];
    // Product evidence gates (RFC-IMP-xx) are product doctrine — none may fire
    // on a declared business document; and "not found" must not fire either.
    expect(violations.filter((v) => /^RFC-IMP-\d+$/.test(v.rule ?? "")), JSON.stringify(violations)).toEqual([]);
  });

  test("stamp transitions accepted to implemented per the declared rulebook values", async () => {
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), ACCEPTED_DOC, "utf8");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "doc"], { cwd: root, stdio: "ignore" });
    await runRfcImplementStamp({ flags: { id: "BRFC-0001" } } as never, context());
    const { readFile } = await import("node:fs/promises");
    const after = await readFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), "utf8");
    expect(after).toMatch(/^status: implemented$/m);
  });

  test("frontmatter identity wins over a colliding filename shape (round-0)", async () => {
    // brfc-0001-wrong.md CARRIES BRFC-0002 — the filename lies. notes.md carries
    // the real BRFC-0001. Stamping BRFC-0001 must select the truthful file.
    await writeFile(
      join(root, "docs", "rfcs", "brfc-0001-wrong.md"),
      ACCEPTED_DOC.replace("id: BRFC-0001", "id: BRFC-0002"),
      "utf8",
    );
    await writeFile(join(root, "docs", "rfcs", "notes.md"), ACCEPTED_DOC, "utf8");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "docs"], { cwd: root, stdio: "ignore" });
    await runRfcImplementStamp({ flags: { id: "BRFC-0001" } } as never, context());
    const { readFile } = await import("node:fs/promises");
    const truthful = await readFile(join(root, "docs", "rfcs", "notes.md"), "utf8");
    const liar = await readFile(join(root, "docs", "rfcs", "brfc-0001-wrong.md"), "utf8");
    expect(truthful).toMatch(/^status: implemented$/m);
    expect(liar).toMatch(/^status: accepted$/m);
  });

  test("a draft cannot jump to implemented — the transition source is accepted (round-0)", async () => {
    await writeFile(
      join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"),
      ACCEPTED_DOC.replace("status: accepted", "status: draft"),
      "utf8",
    );
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "doc"], { cwd: root, stdio: "ignore" });
    const result = await runRfcImplementStamp({ flags: { id: "BRFC-0001" } } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string; message?: string }> })?.violations ?? [];
    expect(
      violations.some((v) => v.rule === "BIZ-DOC-S3" && /accepted/.test(v.message ?? "")),
      JSON.stringify(violations),
    ).toBe(true);
    const { readFile } = await import("node:fs/promises");
    const after = await readFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), "utf8");
    expect(after).toMatch(/^status: draft$/m);
  });

  test("uncertain discovery refuses stamping before any doctrine (round-0)", async () => {
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), ACCEPTED_DOC, "utf8");
    // Uncertainty in the root's own upward chain: a business-shaped but
    // schema-invalid root manifest is uncertain evidence — no valid root can
    // be proven, enforcement activates fail-closed.
    await writeFile(join(root, "forge.yaml"), "schema: forge/config@1\nbusiness:\n  schema: forge/business@1\n  role: business-control-plane\n", "utf8");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "uncertain"], { cwd: root, stdio: "ignore" });
    const result = await runRfcImplementStamp({ flags: { id: "BRFC-0001" } } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string; message?: string }> })?.violations ?? [];
    expect(
      violations.some((v) => v.rule === "BIZ-DOC-S5" && /uncertain/.test(v.message ?? "")),
      JSON.stringify(violations),
    ).toBe(true);
    // Product doctrine must not fire either — no RFC-IMP evidence gates.
    expect(violations.filter((v) => /^RFC-IMP-(0[6789]|1\d)$/.test(v.rule ?? ""))).toEqual([]);
  });

  test("dry-run mutates nothing (round-0)", async () => {
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), ACCEPTED_DOC, "utf8");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "doc"], { cwd: root, stdio: "ignore" });
    await runRfcImplementStamp({ flags: { id: "BRFC-0001", "dry-run": true } } as never, context());
    const { readFile } = await import("node:fs/promises");
    const after = await readFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), "utf8");
    expect(after).toMatch(/^status: accepted$/m);
  });

  test("a file with mismatched frontmatter identity is never a fallback candidate (round-1)", async () => {
    // Only brfc-0001-wrong.md exists, carrying BRFC-0002 — no true BRFC-0001
    // anywhere. Filename fallback must NOT select the lying file.
    await writeFile(
      join(root, "docs", "rfcs", "brfc-0001-wrong.md"),
      ACCEPTED_DOC.replace("id: BRFC-0001", "id: BRFC-0002"),
      "utf8",
    );
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "doc"], { cwd: root, stdio: "ignore" });
    const result = await runRfcImplementStamp({ flags: { id: "BRFC-0001" } } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string; message?: string }> })?.violations ?? [];
    expect(violations.some((v) => /not found/.test(v.message ?? "")), JSON.stringify(violations)).toBe(true);
    const { readFile } = await import("node:fs/promises");
    const after = await readFile(join(root, "docs", "rfcs", "brfc-0001-wrong.md"), "utf8");
    expect(after).toMatch(/^status: accepted$/m);
  });

  test("dry-run leaves no lock artifacts on disk (round-1)", async () => {
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), ACCEPTED_DOC, "utf8");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "doc"], { cwd: root, stdio: "ignore" });
    const result = await runRfcImplementStamp({ flags: { id: "BRFC-0001", "dry-run": true } } as never, context());
    expect((result.data as { status?: string })?.status).toBe("pass");
    expect((result.data as { data?: { dryRun?: boolean } })?.data?.dryRun).toBe(true);
    const { readdir } = await import("node:fs/promises");
    const gitDir = join(root, ".git");
    const entries = await readdir(gitDir).catch(() => [] as string[]);
    expect(entries.filter((e) => /lock/i.test(e))).toEqual([]);
    const rootEntries = await readdir(root);
    expect(rootEntries.filter((e) => /rfc-locks|\.lock/i.test(e))).toEqual([]);
  });

  test("an identityless declared document is never stamped by filename shape (round-2)", async () => {
    // The file is named brfc-0001-x.md and carries the declared schema plus
    // accepted status — but NO frontmatter id. In declared territory the
    // frontmatter id is the identity; its absence is schema-violating
    // evidence, not a stampable document.
    await writeFile(
      join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"),
      ACCEPTED_DOC.replace("id: BRFC-0001\n", ""),
      "utf8",
    );
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "doc"], { cwd: root, stdio: "ignore" });
    const result = await runRfcImplementStamp({ flags: { id: "BRFC-0001" } } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string; message?: string }> })?.violations ?? [];
    expect(
      violations.some((v) => v.rule === "BIZ-DOC-S5" || /not found/.test(v.message ?? "")),
      JSON.stringify(violations),
    ).toBe(true);
    const { readFile } = await import("node:fs/promises");
    const after = await readFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), "utf8");
    expect(after).toMatch(/^status: accepted$/m);
  });

  test("a document whose frontmatter id differs from the filename shape refuses typed (round-2)", async () => {
    // Named brfc-0001-x.md but carries BRFC-0002 — even when it is the ONLY
    // candidate, stamping BRFC-0001 must never certify the wrong document.
    await writeFile(
      join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"),
      ACCEPTED_DOC.replace("id: BRFC-0001", "id: BRFC-0002"),
      "utf8",
    );
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "doc"], { cwd: root, stdio: "ignore" });
    const result = await runRfcImplementStamp({ flags: { id: "BRFC-0001" } } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string; message?: string }> })?.violations ?? [];
    expect(violations.length).toBeGreaterThan(0);
    const { readFile } = await import("node:fs/promises");
    const after = await readFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), "utf8");
    expect(after).toMatch(/^status: accepted$/m);
  });

  test("a malformed-frontmatter file never shadows the fallback candidate set (round-3)", async () => {
    // malformed.md parses to a probe failure — it must not enter the fallback
    // even though its filename shape does not collide; the legitimate unnamed
    // candidate must still be the one selected (and then refused only because
    // it carries no identity, not because malformed evidence shadowed it).
    await writeFile(
      join(root, "docs", "rfcs", "brfc-0001-malformed.md"),
      "---\nschema: brfc\nid: \"unterminated\nstatus: accepted\n---\n\nbody\n",
      "utf8",
    );
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), ACCEPTED_DOC, "utf8");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "docs"], { cwd: root, stdio: "ignore" });
    const result = await runRfcImplementStamp({ flags: { id: "BRFC-0001" } } as never, context());
    expect(result.exitCode).toBe(0);
    const { readFile } = await import("node:fs/promises");
    const stamped = await readFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), "utf8");
    expect(stamped).toMatch(/^status: implemented$/m);
  });

  test("no-registry business-shaped corpus falls through to product doctrine (documented RFC-0045 fallback)", async () => {
    // RFC-0045 documents the fallback: without a declared documents.rfc registry
    // the product rulebook governs. This pin fixes the behavior explicitly so a
    // future design change is a deliberate contract edit, not silent drift.
    // We probe only that the product path is reached: the product refusal for
    // non-accepted/custom-id evidence differs from every BIZ-DOC-S* signal.
    await writeFile(join(root, "forge.yaml"), BUSINESS_MANIFEST, "utf8");
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), ACCEPTED_DOC, "utf8");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "docs"], { cwd: root, stdio: "ignore" });
    const result = await runRfcImplementStamp({ flags: { id: "BRFC-0001" } } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string }> })?.violations ?? [];
    expect(violations.every((v) => !(v.rule ?? "").startsWith("BIZ-DOC-S")), JSON.stringify(violations)).toBe(true);
  });

  test("stamp refuses typed when the declared rulebook does not admit the implemented status", async () => {
    await writeFile(
      join(root, "system", "templates", "business-rfc.rulebook.yaml"),
      RULEBOOK.replace("      - implemented\n", ""),
      "utf8",
    );
    await writeFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), ACCEPTED_DOC, "utf8");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "doc"], { cwd: root, stdio: "ignore" });
    const result = await runRfcImplementStamp({ flags: { id: "BRFC-0001" } } as never, context());
    const violations = (result.data as { violations?: Array<{ rule?: string; message?: string }> })?.violations ?? [];
    expect(
      violations.some((v) => /^BIZ-DOC/.test(v.rule ?? "") && /implemented/.test(v.message ?? "")),
      JSON.stringify(violations),
    ).toBe(true);
    // The document is untouched — a refused stamp never mutates.
    const { readFile } = await import("node:fs/promises");
    const after = await readFile(join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"), "utf8");
    expect(after).toMatch(/^status: accepted$/m);
  });
});

describe("OBS-P2-3: creation residue — product doctrine must not leak into declared territory", () => {
  const RULEBOOK_WITH_AMENDS = RULEBOOK.replace("    - schema\n", "    - schema\n    - amends\n    - amendedBy\n");
  beforeEach(async () => {
    await seed(MANIFEST_WITH_DOCS);
    await mkdir(join(root, "system", "templates"), { recursive: true });
    await writeFile(
      join(root, "system", "templates", "business-rfc.md"),
      "---\nid: BRFC-0000\ntitle: \"placeholder\"\nstatus: draft\nschema: warpgogol/business-rfc@1\namends: []\n---\n\n## Context\n\n## Decision\n",
      "utf8",
    );
    await writeFile(join(root, "system", "templates", "business-rfc.rulebook.yaml"), RULEBOOK_WITH_AMENDS, "utf8");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "templates"], { cwd: root, stdio: "ignore" });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("--amends accepts the declared id shape in declared territory", async () => {
    const first = await runRfcCreate({ flags: createFlags() } as never, context());
    expect((first.data as { status?: string })?.status, JSON.stringify(first.data)).toBe("ok");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "first"], { cwd: root, stdio: "ignore" });
    const second = await runRfcCreate(
      { flags: createFlags({ title: "second decision", amends: "BRFC-0001" }) } as never,
      context(),
    );
    expect((second.data as { status?: string })?.status, JSON.stringify(second.data)).toBe("ok");
    const { readFile } = await import("node:fs/promises");
    const created = await readFile(join(root, "docs", "rfcs", "brfc-0002-second-decision.md"), "utf8");
    expect(created).toMatch(/amends:\n  - BRFC-0001/);
  });

  test("--amends refuses a wrong-width id typed in declared territory", async () => {
    await expect(
      runRfcCreate({ flags: createFlags({ amends: "BRFC-001" }) } as never, context()),
    ).rejects.toThrow(/BRFC-NNNN|4 digits/);
    // And the corpus must be empty — refusal precedes any allocation.
    const { readdir } = await import("node:fs/promises");
    expect((await readdir(join(root, "docs", "rfcs"))).filter((f) => f.endsWith(".md"))).toHaveLength(0);
  });

  test("--proposed refuses typed as product doctrine in declared territory", async () => {
    const result = await runRfcCreate(
      { flags: createFlags({ proposed: "forge x" }) } as never,
      context(),
    );
    expect(result.exitCode).toBe(1);
    const diagnostics = (result.data as { diagnostics?: Array<{ ruleId?: string }> })?.diagnostics ?? [];
    expect(diagnostics.some((d) => d.ruleId === "BIZ-DOC-02"), JSON.stringify(result.data)).toBe(true);
  });

  test("--satisfies refuses typed as product doctrine in declared territory (round-0)", async () => {
    const result = await runRfcCreate(
      { flags: createFlags({ satisfies: "DNA-1" }) } as never,
      context(),
    );
    expect(result.exitCode).toBe(1);
    const diagnostics = (result.data as { diagnostics?: Array<{ ruleId?: string }> })?.diagnostics ?? [];
    expect(diagnostics.some((d) => d.ruleId === "BIZ-DOC-02"), JSON.stringify(result.data)).toBe(true);
  });

  test("counterpart amendedBy is written when the rulebook admits it (round-0)", async () => {
    const first = await runRfcCreate({ flags: createFlags() } as never, context());
    expect((first.data as { status?: string })?.status).toBe("ok");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "first"], { cwd: root, stdio: "ignore" });
    const second = await runRfcCreate(
      { flags: createFlags({ title: "second decision", amends: "BRFC-0001" }) } as never,
      context(),
    );
    expect((second.data as { status?: string })?.status, JSON.stringify(second.data)).toBe("ok");
    const sync = (second.data as { amendsSync?: { wroteCounterpart?: boolean } })?.amendsSync;
    expect(sync?.wroteCounterpart, JSON.stringify(second.data)).toBe(true);
    const { readFile } = await import("node:fs/promises");
    const counterpart = await readFile(
      join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"),
      "utf8",
    );
    expect(counterpart).toMatch(/amendedBy/);
  });

  test("counterpart amendedBy write respects empty-allowed unrestricted semantics (round-1)", async () => {
    // Rulebook WITHOUT an allowed list at all — the validator treats that as
    // unrestricted, so the counterpart write must happen.
    await writeFile(
      join(root, "system", "templates", "business-rfc.rulebook.yaml"),
      RULEBOOK_WITH_AMENDS.replace(/^  allowed:\n(    - \w+\n)+/m, ""),
      "utf8",
    );
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "rulebook-no-allowed"], { cwd: root, stdio: "ignore" });
    const first = await runRfcCreate({ flags: createFlags() } as never, context());
    expect((first.data as { status?: string })?.status, JSON.stringify(first.data)).toBe("ok");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "first"], { cwd: root, stdio: "ignore" });
    const second = await runRfcCreate(
      { flags: createFlags({ title: "second decision", amends: "BRFC-0001" }) } as never,
      context(),
    );
    const sync = (second.data as { amendsSync?: { wroteCounterpart?: boolean } })?.amendsSync;
    expect(sync?.wroteCounterpart, JSON.stringify(second.data)).toBe(true);
  });

  test("counterpart write is skipped when it would introduce a NEW rulebook violation (round-1)", async () => {
    // The rulebook allows amendedBy but constrains its values to a scalar enum
    // the list-append can never satisfy — writing would make a conforming
    // document nonconforming, so the sync must skip honestly.
    await writeFile(
      join(root, "system", "templates", "business-rfc.rulebook.yaml"),
      RULEBOOK_WITH_AMENDS.replace("    status:\n", "    amendedBy:\n      - impossible-scalar\n    status:\n"),
      "utf8",
    );
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "rulebook-constrained"], { cwd: root, stdio: "ignore" });
    const first = await runRfcCreate({ flags: createFlags() } as never, context());
    expect((first.data as { status?: string })?.status, JSON.stringify(first.data)).toBe("ok");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "first"], { cwd: root, stdio: "ignore" });
    const second = await runRfcCreate(
      { flags: createFlags({ title: "second decision", amends: "BRFC-0001" }) } as never,
      context(),
    );
    expect((second.data as { status?: string })?.status, JSON.stringify(second.data)).toBe("ok");
    const sync = (second.data as { amendsSync?: { wroteCounterpart?: boolean } })?.amendsSync;
    expect(sync?.wroteCounterpart, JSON.stringify(second.data)).toBe(false);
    const { readFile } = await import("node:fs/promises");
    const counterpart = await readFile(
      join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"),
      "utf8",
    );
    expect(counterpart).not.toMatch(/amendedBy/);
  });

  test("--amends resolves the counterpart by frontmatter identity in an arbitrarily named file (round-3)", async () => {
    const first = await runRfcCreate({ flags: createFlags() } as never, context());
    expect((first.data as { status?: string })?.status).toBe("ok");
    // Rename the created document to a filename with NO id-shaped prefix —
    // frontmatter-carried identity must still resolve the counterpart.
    const { rename } = await import("node:fs/promises");
    await rename(
      join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"),
      join(root, "docs", "rfcs", "decision-journal.md"),
    );
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "renamed"], { cwd: root, stdio: "ignore" });
    const second = await runRfcCreate(
      { flags: createFlags({ title: "second decision", amends: "BRFC-0001" }) } as never,
      context(),
    );
    expect((second.data as { status?: string })?.status, JSON.stringify(second.data)).toBe("ok");
    const sync = (second.data as { amendsSync?: { wroteCounterpart?: boolean } })?.amendsSync;
    expect(sync?.wroteCounterpart, JSON.stringify(second.data)).toBe(true);
    const { readFile } = await import("node:fs/promises");
    const counterpart = await readFile(join(root, "docs", "rfcs", "decision-journal.md"), "utf8");
    expect(counterpart).toMatch(/amendedBy/);
  });

  test("the document heading is substituted from the declared prefix, not product RFC-0000 (round-4)", async () => {
    await writeFile(
      join(root, "system", "templates", "business-rfc.md"),
      "---\nid: BRFC-0000\ntitle: \"placeholder\"\nstatus: draft\nschema: warpgogol/business-rfc@1\n---\n\n# BRFC-0000: placeholder\n\n## Context\n\n## Decision\n",
      "utf8",
    );
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "heading-template"], { cwd: root, stdio: "ignore" });
    const result = await runRfcCreate({ flags: createFlags() } as never, context());
    expect((result.data as { status?: string })?.status, JSON.stringify(result.data)).toBe("ok");
    const { readFile } = await import("node:fs/promises");
    const created = await readFile(
      join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md"),
      "utf8",
    );
    expect(created).toMatch(/^# BRFC-0001: serializable operator decision windows$/m);
    expect(created).not.toMatch(/^# BRFC-0000/m);
  });

  test("CRLF counterparts are validated, not bypassed as unparseable (round-5)", async () => {
    const first = await runRfcCreate({ flags: createFlags() } as never, context());
    expect((first.data as { status?: string })?.status).toBe("ok");
    // Rewrite the counterpart with CRLF line endings throughout.
    const { readFile, writeFile: wf } = await import("node:fs/promises");
    const counterpartPath = join(root, "docs", "rfcs", "brfc-0001-serializable-operator-decision-windows.md");
    const lf = await readFile(counterpartPath, "utf8");
    await wf(counterpartPath, lf.replace(/\n/g, "\r\n"), "utf8");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "crlf"], { cwd: root, stdio: "ignore" });
    const second = await runRfcCreate(
      { flags: createFlags({ title: "second decision", amends: "BRFC-0001" }) } as never,
      context(),
    );
    expect((second.data as { status?: string })?.status, JSON.stringify(second.data)).toBe("ok");
    const sync = (second.data as { amendsSync?: { wroteCounterpart?: boolean; warning?: string } })?.amendsSync;
    // The rulebook admits amendedBy unconditionally, so a correct validation
    // writes the counterpart — an LF-only validation would have bypassed or
    // refused through the unparseable sentinel.
    expect(sync?.wroteCounterpart, JSON.stringify(second.data)).toBe(true);
    const after = await readFile(counterpartPath, "utf8");
    expect(after).toMatch(/amendedBy/);
  });

  test("--amends refuses when the declared template cannot carry the relation (round-6)", async () => {
    // Template WITHOUT an amends line: substitution cannot materialize the
    // forward relation, so creation must refuse rather than produce a
    // one-sided counterpart edge.
    await writeFile(
      join(root, "system", "templates", "business-rfc.md"),
      "---\nid: BRFC-0000\ntitle: \"placeholder\"\nstatus: draft\nschema: warpgogol/business-rfc@1\n---\n\n## Context\n\n## Decision\n",
      "utf8",
    );
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "no-amends-template"], { cwd: root, stdio: "ignore" });
    const first = await runRfcCreate({ flags: createFlags() } as never, context());
    expect((first.data as { status?: string })?.status).toBe("ok");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "first"], { cwd: root, stdio: "ignore" });
    await expect(
      runRfcCreate({ flags: createFlags({ title: "second decision", amends: "BRFC-0001" }) } as never, context()),
    ).rejects.toThrow(/amends/);
    // No second document and no counterpart edge — the refusal precedes both.
    const { readdir, readFile } = await import("node:fs/promises");
    const files = (await readdir(join(root, "docs", "rfcs"))).filter((f) => f.endsWith(".md"));
    expect(files.length).toBe(1);
    const counterpart = await readFile(join(root, "docs", "rfcs", files[0]!), "utf8");
    expect(counterpart).not.toMatch(/amendedBy/);
  });

  test("--amends never writes a counterpart on a foreign-schema document with a colliding id (round-4)", async () => {
    // A document carrying id BRFC-0001 but a DIFFERENT schema marker — the
    // overlapping id space must not pull it under this rulebook's mutation.
    await writeFile(
      join(root, "docs", "rfcs", "brfc-0001-foreign.md"),
      "---\nid: BRFC-0001\ntitle: foreign\nstatus: accepted\nschema: foreign/other-schema@1\n---\n\n## Context\n\n## Decision\n",
      "utf8",
    );
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "foreign"], { cwd: root, stdio: "ignore" });
    const result = await runRfcCreate(
      { flags: createFlags({ amends: "BRFC-0001" }) } as never,
      context(),
    );
    expect((result.data as { status?: string })?.status, JSON.stringify(result.data)).toBe("ok");
    const sync = (result.data as { amendsSync?: { wroteCounterpart?: boolean } })?.amendsSync;
    expect(sync?.wroteCounterpart ?? false, JSON.stringify(result.data)).toBe(false);
    const { readFile } = await import("node:fs/promises");
    const foreign = await readFile(join(root, "docs", "rfcs", "brfc-0001-foreign.md"), "utf8");
    expect(foreign).not.toMatch(/amendedBy/);
  });

  test("--amends accepts a lowercase typed input through case-insensitive shape validation (round-1)", async () => {
    const first = await runRfcCreate({ flags: createFlags() } as never, context());
    expect((first.data as { status?: string })?.status).toBe("ok");
    execFileSync("git", ["add", "-A"], { cwd: root });
    execFileSync("git", ["commit", "-qm", "first"], { cwd: root, stdio: "ignore" });
    const second = await runRfcCreate(
      { flags: createFlags({ title: "second decision", amends: "brfc-0001" }) } as never,
      context(),
    );
    expect((second.data as { status?: string })?.status, JSON.stringify(second.data)).toBe("ok");
  });

  test("--added refuses typed as product doctrine in declared territory", async () => {
    const result = await runRfcCreate(
      { flags: createFlags({ added: "forge y" }) } as never,
      context(),
    );
    expect(result.exitCode).toBe(1);
  });
});
