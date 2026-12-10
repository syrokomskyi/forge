/*
<MODULE_CONTRACT>
<purpose>RFC-0045 contract 1: declarative document rulebook — schema, loader,
and interpreter. A rulebook is declared data (never hardcoded consumer
doctrine): the engine validates documents of a business-declared schema
against frontmatter required/allowed/values, required sections, and the id
pattern, in place of the product template doctrine.</purpose>
<non-goals>
  <item>No product-template validation logic — that lives in os/rfc validators.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { readFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

export const documentRulebookSchema = z
  .object({
    schema: z.literal("forge/document-rulebook@1"),
    idPattern: z.string().min(1),
    frontmatter: z
      .object({
        required: z.array(z.string()).default([]),
        allowed: z.array(z.string()).default([]),
        values: z.record(z.string(), z.array(z.string())).default({}),
      })
      .strict(),
    sections: z
      .object({
        required: z.array(z.string()).default([]),
      })
      .strict(),
  })
  .strict();
export type DocumentRulebook = z.infer<typeof documentRulebookSchema>;

export class DocumentRulebookError extends Error {
  override readonly name = "DocumentRulebookError";
}

/** Load and validate a declared rulebook file. Unreadable or invalid rulebooks throw — declared data that cannot be interpreted is never a pass. */
export async function loadDocumentRulebook(rulebookPath: string): Promise<DocumentRulebook> {
  let raw: string;
  try {
    raw = await readFile(rulebookPath, "utf8");
  } catch {
    throw new DocumentRulebookError(`declared rulebook is unreadable: ${rulebookPath}`);
  }
  let doc: unknown;
  try {
    doc = parseYaml(raw);
  } catch (error) {
    throw new DocumentRulebookError(`declared rulebook is not parseable YAML: ${rulebookPath} — ${(error as Error).message}`);
  }
  const parsed = documentRulebookSchema.safeParse(doc);
  if (!parsed.success) {
    throw new DocumentRulebookError(`invalid forge/document-rulebook@1 in ${rulebookPath}: ${parsed.error.message}`);
  }
  return parsed.data;
}

export interface RulebookViolation {
  rule: string;
  message: string;
  severity: "error" | "warning";
}

/**
 * Validate one parsed document against the rulebook. `frontmatter` is the
 * document's parsed YAML frontmatter mapping; `body` the markdown body after
 * the closing frontmatter fence.
 */
export function validateAgainstRulebook(
  frontmatter: Record<string, unknown>,
  body: string,
  rulebook: DocumentRulebook,
): RulebookViolation[] {
  const violations: RulebookViolation[] = [];
  const fm = rulebook.frontmatter;

  const id = typeof frontmatter["id"] === "string" ? frontmatter["id"] : "";
  // Identity matching is whole-string regardless of how the declared pattern
  // is anchored: an unanchored "^BRFC-\\d{4}" must not accept "BRFC-0001-extra"
  // — partial identity is not identity.
  const idWhole = new RegExp(`^(?:${rulebook.idPattern})$`);
  if (id === "" || !idWhole.test(id)) {
    violations.push({
      rule: "BIZ-DOC-V1",
      message: `id ${JSON.stringify(id)} does not match the declared rulebook pattern ${rulebook.idPattern}`,
      severity: "error",
    });
  }

  for (const key of fm.required) {
    if (!(key in frontmatter) || frontmatter[key] === undefined || frontmatter[key] === null || frontmatter[key] === "") {
      violations.push({
        rule: "BIZ-DOC-V2",
        message: `required frontmatter key "${key}" is missing or empty`,
        severity: "error",
      });
    }
  }

  if (fm.allowed.length > 0) {
    const allowed = new Set(fm.allowed);
    for (const key of Object.keys(frontmatter)) {
      if (!allowed.has(key)) {
        violations.push({
          rule: "BIZ-DOC-V3",
          message: `frontmatter key "${key}" is not in the declared rulebook's allowed set`,
          severity: "error",
        });
      }
    }
  }

  for (const [key, permitted] of Object.entries(fm.values)) {
    const value = frontmatter[key];
    // Wrong-typed values are violations, not passes — a non-string cannot be
    // one of the declared string values, so silence would fail open.
    if (key in frontmatter && (typeof value !== "string" || !permitted.includes(value as string))) {
      violations.push({
        rule: "BIZ-DOC-V4",
        message: `frontmatter key "${key}" value ${JSON.stringify(value)} is not one of the declared values: ${permitted.join(", ")}`,
        severity: "error",
      });
    }
  }

  // Headings live outside fenced code blocks — a sample document quoted in
  // a fence is prose evidence, not a section of this document. Strip fence
  // interiors (``` or ~~~ runs) before the line-anchored heading test.
  const bodyLines = body.split("\n");
  const unfenced: string[] = [];
  // CommonMark fence semantics: a closing fence must use the same character
  // AND be at least as long as the opener — a four-backtick block is not
  // closed by a three-backtick line, so the heading after it is still inside.
  let openFence: { char: string; length: number } | null = null;
  for (const line of bodyLines) {
    if (openFence !== null) {
      // CommonMark: a CLOSING fence is only the run plus trailing whitespace —
      // a run followed by other characters is content, not a close.
      const closeMatch = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (closeMatch) {
        const run = closeMatch[1]!;
        if (run[0] === openFence.char && run.length >= openFence.length) openFence = null;
      }
      continue;
    }
    // Opening fence: run plus an optional info string (info on backtick fences
    // cannot itself contain a backtick, but the block body semantics here only
    // need the open/close boundary).
    const openMatch = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (openMatch) {
      const run = openMatch[1]!;
      openFence = { char: run[0]!, length: run.length };
      continue;
    }
    unfenced.push(line);
  }
  const headingText = unfenced.join("\n");
  for (const section of rulebook.sections.required) {
    // Section means a markdown HEADING line. A declared entry carrying its own
    // hashes ("## Decision") pins that exact heading; a bare entry ("Decision")
    // means the heading TEXT at any level — never a plain prose line.
    const escaped = section.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const heading = /^#{1,6}\s/.test(section)
      ? new RegExp(`^${escaped}\\s*$`, "m")
      : new RegExp(`^#{1,6}\\s+${escaped}\\s*$`, "m");
    if (!heading.test(headingText)) {
      violations.push({
        rule: "BIZ-DOC-V5",
        message: `required section heading ${JSON.stringify(section)} is missing from the document body`,
        severity: "error",
      });
    }
  }

  return violations;
}

/** Resolve the declared documents.rfc entry for a business root, or null when undeclared/invalid. Paths resolve against the business root. */
export function resolveRulebookPath(businessRoot: string, rulebookRel: string): string {
  return path.join(businessRoot, rulebookRel);
}

/**
 * Resolve a declared registry path to its PHYSICAL location, verifying real
 * containment: lexical checks stop `..` and absolute spellings, but an in-root
 * symlink can still direct the read outside the business root — declared
 * authority must not be escapable through the filesystem. Throws when the
 * resolved target escapes the physical root.
 */
export function resolveContainedPhysicalPath(businessRoot: string, declaredRel: string): string {
  const physicalRoot = realpathSync(businessRoot);
  const joined = path.join(businessRoot, declaredRel);
  let physicalTarget: string;
  try {
    physicalTarget = realpathSync(joined);
  } catch {
    // Unreadable or dangling — the caller's own read failure path reports it;
    // return the lexical join so the error message names the declared path.
    return joined;
  }
  const rel = path.relative(physicalRoot, physicalTarget);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new DocumentRulebookError(
      `declared path ${declaredRel} resolves outside the business root through a symlink — declared authority is root-contained`,
    );
  }
  return physicalTarget;
}
