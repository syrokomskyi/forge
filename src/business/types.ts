/*
<MODULE_CONTRACT>
<purpose>RFC-0043 business control-plane domain types and schemas — repository roles, operating modes, manifests, roster entries, command results, and lifecycle operation journals.</purpose>
<non-goals>
  <item>No lifecycle filesystem mutations — handlers own those.</item>
  <item>No stack-specific profile knowledge — DNA-16 keeps that in plugins.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>The business block embeds in forge.yaml — one file remains the repository manifest; schema ids make payloads machine-checkable.</item>
  <item>Operation journals are schema-versioned because adoption/extraction can be interrupted between filesystem phases.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-0047: export-zone manifest literal and export-line registry contracts</item>
  <item>RFC-0047 review r1: constrain export-line ids to safe path segments</item>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
</MODULE_CONTRACT>
*/

import { z } from "zod";
import type { Diagnostic } from "../types.ts";

export const repositoryRoleSchema = z.enum([
  "business-control-plane",
  "managed-product",
  "standalone-project",
]);
export type RepositoryRole = z.infer<typeof repositoryRoleSchema>;

export const operatingModeSchema = z.enum(["direct", "session"]);
export type OperatingMode = z.infer<typeof operatingModeSchema>;

export const productIdSchema = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .min(1)
  .max(64);

const businessRosterPathSchema = z.string().min(1).refine(
  (value) =>
    !value.startsWith("/") &&
    !value.startsWith("\\") &&
    !/^[A-Za-z]:[\\/]/.test(value) &&
    !value.split(/[\\/]/).includes(".."),
  { message: "roster must be a repository-relative path inside the business root" },
);

/** Repository-relative path inside the business root — no absolute paths, no
 * drive letters, no parent traversal. Declared registry paths are evidence
 * the engine reads; a `../` escape would read files outside the root's
 * authority, so containment is enforced at declaration parse time. */
const rootContainedPathSchema = z
  .string()
  .min(1)
  .refine(
    (value) =>
      !value.startsWith("/") &&
      !value.startsWith("\\") &&
      !/^[A-Za-z]:[\\/]/.test(value) &&
      !value.split(/[\\/]/).includes(".."),
    { message: "path must be repository-relative inside the business root" },
  );

/** RFC-0045 contract 1: declared document schema for one document kind. Paths are repository-relative inside the business root. */
export const businessDocumentSchemaEntrySchema = z
  .object({
    schema: z.string().min(1),
    template: rootContainedPathSchema,
    rulebook: rootContainedPathSchema,
  })
  .strict();
export type BusinessDocumentSchemaEntry = z.infer<typeof businessDocumentSchemaEntrySchema>;

export const businessDocumentsSchema = z
  .object({
    rfc: businessDocumentSchemaEntrySchema.optional(),
  })
  .strict();
export type BusinessDocuments = z.infer<typeof businessDocumentsSchema>;

/** RFC-0045 contract 3: one declared validation surface — a consumer-owned
 * command the root artifact gate executes. The command is data declared by
 * the consumer and runs with the consumer's own authority, exactly like an
 * npm script; the engine never interprets its content. */
export const businessValidationSurfaceSchema = z
  .object({
    id: z.string().min(1),
    // Trimmed-nonempty: a whitespace-only command is a no-op the shell would
    // execute as success — a vacuous surface must not pass the gate.
    run: z.string().refine((v) => v.trim().length > 0, { message: "run must not be empty or whitespace-only" }),
  })
  .strict();
export type BusinessValidationSurface = z.infer<typeof businessValidationSurfaceSchema>;

export const businessValidationSchema = z
  .object({
    surfaces: z.array(businessValidationSurfaceSchema).min(1),
  })
  .strict();
export type BusinessValidation = z.infer<typeof businessValidationSchema>;

export const businessManifestSchema = z
  .object({
    schema: z.literal("forge/business@1"),
    role: z.literal("business-control-plane"),
    mode: z.literal("direct"),
    forgeVersion: z.string().min(1),
    productsDir: z.literal("products"),
    roster: businessRosterPathSchema,
    exportsDir: z.literal("exports").optional(),
    documents: businessDocumentsSchema.optional(),
    validation: businessValidationSchema.optional(),
    decisionsDir: rootContainedPathSchema.optional(),
  })
  .strict();
export type BusinessManifest = z.infer<typeof businessManifestSchema>;

export const managedProductManifestSchema = z
  .object({
    schema: z.literal("forge/managed-product@1"),
    role: z.literal("managed-product"),
    mode: z.literal("session"),
    id: productIdSchema,
    profile: z.string().min(1),
    businessRoot: z.string().min(1),
    generatedAt: z.string().min(1),
  })
  .strict();
export type ManagedProductManifest = z.infer<typeof managedProductManifestSchema>;

export const standaloneProjectManifestSchema = z
  .object({
    schema: z.literal("forge/standalone-project@1"),
    role: z.literal("standalone-project"),
    mode: z.literal("session"),
    generatedAt: z.string().min(1),
    provenance: z
      .object({
        businessRoot: z.string().min(1).optional(),
        extractedAt: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type StandaloneProjectManifest = z.infer<typeof standaloneProjectManifestSchema>;

export const businessRosterEntrySchema = z
  .object({
    id: productIdSchema,
    path: z.string().min(1),
    remote: z.string().nullable().default(null),
    profile: z.string().min(1),
    status: z.enum(["active", "frozen", "extracted"]).default("active"),
    federation: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type BusinessRosterEntry = z.infer<typeof businessRosterEntrySchema>;

export const businessRosterSchema = z
  .object({
    schema: z.literal("forge/business-roster@1"),
    products: z.array(businessRosterEntrySchema),
  })
  .strict();
export type BusinessRoster = z.infer<typeof businessRosterSchema>;

/** RFC-0047: one export-line registry entry. Lifecycle state is deliberately
 * absent — live/frozen is derived from source-side claimants on every read.
 * The id is also the direct child directory below the sole export zone, so
 * it is a conservative single safe path segment rather than an arbitrary
 * relative path. */
export const businessExportLineIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
  .max(128);

export const businessExportLineSchema = z
  .object({
    id: businessExportLineIdSchema,
    packageName: z.string().min(1),
    remote: z.string().min(1),
  })
  .strict();
export type BusinessExportLine = z.infer<typeof businessExportLineSchema>;

export const businessExportLinesSchema = z
  .object({
    schema: z.literal("forge/business-export-lines@1"),
    lines: z.array(businessExportLineSchema),
  })
  .strict()
  .superRefine((value, ctx) => {
    for (const [index, line] of value.lines.entries()) {
      if (value.lines.findIndex((other) => other.id === line.id) !== index) {
        ctx.addIssue({ code: "custom", message: `duplicate export-line id ${line.id}`, path: ["lines", index, "id"] });
      }
    }
  });
export type BusinessExportLines = z.infer<typeof businessExportLinesSchema>;

export const businessOperationPhaseSchema = z.enum([
  "planned",
  "preflighted",
  "root-created",
  "product-created",
  "source-moved",
  "product-registered",
  "standalone-restored",
  "completed",
  "failed",
]);
export type BusinessOperationPhase = z.infer<typeof businessOperationPhaseSchema>;

export const businessOperationSchema = z
  .object({
    schema: z.literal("forge/business-operation@1"),
    id: z.string().min(1),
    command: z.enum([
      "project.create",
      "business.create",
      "business.project.create",
      "business.project.adopt",
      "business.project.extract",
    ]),
    phase: businessOperationPhaseSchema,
    businessRoot: z.string().min(1),
    productId: productIdSchema.optional(),
    sourcePath: z.string().min(1).optional(),
    targetPath: z.string().min(1).optional(),
    createdPaths: z.array(z.string()).default([]),
    movedPaths: z.array(z.object({ from: z.string(), to: z.string() }).strict()).default([]),
    diagnostics: z.array(z.string()).default([]),
    startedAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .strict();
export type BusinessOperation = z.infer<typeof businessOperationSchema>;

export type BusinessDiagnostic = Diagnostic;

export interface BusinessCommandResult<T = unknown> {
  status: "pass" | "fail";
  diagnostics: BusinessDiagnostic[];
  result?: T;
}
