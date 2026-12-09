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
*/

import { readFile } from "node:fs/promises";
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
  if (id === "" || !new RegExp(rulebook.idPattern).test(id)) {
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

  for (const section of rulebook.sections.required) {
    if (!body.includes(section)) {
      violations.push({
        rule: "BIZ-DOC-V5",
        message: `required section ${JSON.stringify(section)} is missing from the document body`,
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
