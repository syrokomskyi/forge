/*
<MODULE_CONTRACT>
<purpose>Closed zod schema forge/proto-report@1 for sensing-probe evidence reports (RFC-0067).</purpose>
<non-goals>
  <item>Do not verify probe deletion or reproduction quality — schema validates structure, not honesty of content.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0067: initial schema — findings non-empty, disposal.deleted literal true, unknown fields rejected.</item>
</CHANGE_SUMMARY>
*/

import { z } from "zod";

export const PROTO_REPORT_SCHEMA_ID = "forge/proto-report@1";

const kebabId = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "id must be kebab-case");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be ISO date (YYYY-MM-DD)");

const findingSchema = z
  .object({
    statement: z.string().min(1),
    spec_impact: z.enum(["confirms", "contradicts", "extends", "irrelevant"]),
    amendment_ref: z.union([z.string(), z.null()]),
  })
  .strict();

const integritySchema = z
  .object({
    tree_sha256: z.string().regex(/^[0-9a-f]{64}$/, "tree digest must be lowercase sha256 hex"),
    manifest: z.string().min(1),
  })
  .strict();

const disposalSchema = z
  .object({
    deleted: z.literal(true),
    deleted_at: isoDate,
  })
  .strict();

export const protoReportSchema = z
  .object({
    schema: z.literal(PROTO_REPORT_SCHEMA_ID),
    seam: kebabId,
    spec_revision: z.string().min(1),
    created: isoDate,
    question: z.string().min(1),
    method: z.string().min(1),
    environment: z.string().min(1),
    findings: z.array(findingSchema).min(1),
    reproduction: z.string().min(1),
    integrity: integritySchema,
    disposal: disposalSchema,
    notes: z.string().optional(),
  })
  .strict();

export type ProtoReport = z.infer<typeof protoReportSchema>;
