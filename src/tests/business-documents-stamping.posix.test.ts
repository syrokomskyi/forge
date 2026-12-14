/*
<MODULE_CONTRACT>
<purpose>POSIX-only schema-aware implementation stamping in declared business territory. The stamp command is a governed verdict surface backed by trusted repository evidence and is excluded from the native win32 portable subset until RFC-0075.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0074: split verifier-backed business-document stamping out of the portable document lifecycle suite.</item>
</CHANGE_SUMMARY>
*/

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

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
  root = await mkdtemp(join(tmpdir(), "bizdoc-stamp-"));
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

