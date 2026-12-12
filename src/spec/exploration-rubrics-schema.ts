/*
<MODULE_CONTRACT>
<purpose>Closed zod schema forge/exploration-rubrics@1 for divergent-convergent exploration rubrics (RFC-0065).</purpose>
<non-goals>
  <item>Do not parse exploration note markdown — the schema validates the embedded rubrics YAML block only.</item>
  <item>Do not score or rank variants — evaluation content is operator-facing, never machine-collapsed.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0065: initial schema — qualitative closed vocabularies, numeric weights forbidden, unknown fields rejected.</item>
</CHANGE_SUMMARY>
*/

import { z } from "zod";

export const EXPLORATION_RUBRICS_SCHEMA_ID = "forge/exploration-rubrics@1";

const kebabId = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "id must be kebab-case");

const criterionSchema = z
  .object({
    id: kebabId,
    name: z.string().min(1),
    weight: z.enum(["low", "medium", "high"]),
    description: z.string().min(1),
  })
  .strict();

const evaluationSchema = z
  .object({
    variant: kebabId,
    scores: z.record(kebabId, z.enum(["strong", "adequate", "weak", "unknown"])),
    notes: z.string().optional(),
  })
  .strict();

const collapseSchema = z
  .object({
    status: z.enum(["open", "collapsed", "bounced"]),
    chosen: z.union([kebabId, z.null()]),
    rejected: z.array(kebabId),
    rationale: z.union([z.string(), z.null()]),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.status === "collapsed" && value.chosen === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "collapsed status requires a chosen variant" });
    }
    if (value.status === "open" && value.chosen !== null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "open status must not carry a chosen variant — premature collapse" });
    }
  });

export const explorationRubricsSchema = z
  .object({
    schema: z.literal(EXPLORATION_RUBRICS_SCHEMA_ID),
    question: z.string().min(1),
    criteria: z.array(criterionSchema).min(1),
    evaluation: z.array(evaluationSchema),
    collapse: collapseSchema,
  })
  .strict();

export type ExplorationRubrics = z.infer<typeof explorationRubricsSchema>;
