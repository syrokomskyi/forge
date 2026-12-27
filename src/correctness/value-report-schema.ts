/*
<MODULE_CONTRACT>
<purpose>RFC-0101: the `forge/correctness-value-report@1` schema — the
closed metric catalog of the correctness contour's observational value
measurement, with per-metric fidelity classification. Pure contract; the
computation lives in value-report.ts.</purpose>
<non-goals>
  <item>No significance statistics, no causal-claim fields, no per-agent
  breakdowns — the RFC-0063 observational doctrine is schema-enforced.</item>
  <item>No aggregate "value score" — small numbers stay visible.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0101: forge/correctness-value-report@1 — closed metric catalog with fidelity labels</item>
</CHANGE_SUMMARY>
*/

import { z } from "zod";

export const CORRECTNESS_VALUE_REPORT_SCHEMA = "forge/correctness-value-report@1";

/** The RFC-0049 telemetry fidelity vocabulary, reused rather than redefined.
 *  `derived-weak` marks projections over pre-RFC-0100 bundles (no output
 *  evidence) or pre-RFC-0102 series (no shadow verdicts). */
export const VALUE_FIDELITIES = [
  "derived",
  "derived-weak",
  "client-reported",
  "provider-reported",
  "estimated",
  "unknown",
] as const;

export const EPISODE_CLASSIFICATIONS = [
  "genuine-catch",
  "oracle-repair",
  "environmental-or-flake",
  "confounded",
  "unresolved",
] as const;

export const EPISODE_CLASSIFICATION_DESCRIPTIONS: Record<(typeof EPISODE_CLASSIFICATIONS)[number], string> = {
  "genuine-catch":
    "the window contains implementation-surface commits and no commit touching the failing check file; the episode ended green — the oracle held, the implementation moved",
  "oracle-repair":
    "the window contains commits touching the check file itself — the oracle was corrected, not the implementation",
  "environmental-or-flake":
    "the window contains no commits at all — nothing changed and the failure disappeared, or the output tail evidences machine-state causes",
  confounded: "both surfaces moved in the same window — honest classification impossible",
  unresolved: "no green ending inside the data window",
};

const fidelity = z.enum(VALUE_FIDELITIES);

const episodeSchema = z
  .object({
    check: z.string().min(1),
    firstFailingHead: z.string().min(1),
    firstPassingHead: z.string().nullable(),
    bundlesInEpisode: z.number().int().nonnegative(),
    oracleReferencesFailing: z.number().int().nonnegative(),
    classification: z.enum(EPISODE_CLASSIFICATIONS),
    fidelity: fidelity,
    windowCommitCount: z.number().int().nonnegative(),
    oracleSurfaceTouched: z.boolean(),
    implementationSurfaceTouched: z.boolean(),
  })
  .strict();

const metric = <T extends z.ZodTypeAny>(value: T) =>
  z.object({ fidelity: fidelity, value }).strict();

export const correctnessValueReportSchema = z
  .object({
    schema: z.literal(CORRECTNESS_VALUE_REPORT_SCHEMA),
    product: z.string().min(1),
    window: z.object({ from: z.string().min(1), to: z.string().min(1) }).strict(),
    coverage: z
      .object({
        bundlesRead: z.number().int().nonnegative(),
        bundlesUnparseable: z.number().int().nonnegative(),
        bundlesWithOutcomeDetail: z.number().int().nonnegative(),
        bundlesWithShadow: z.number().int().nonnegative(),
        journalPresent: z.boolean(),
        lowFidelityOrdering: z.number().int().nonnegative(),
      })
      .strict(),
    metrics: z
      .object({
        "oracle-execution-volume": metric(
          z
            .object({
              oracleRuns: z.number().int().nonnegative(),
              oracleReferences: z.number().int().nonnegative(),
              dedupeRatio: z.number(),
            })
            .strict(),
        ).optional(),
        "failure-episodes": metric(z.array(episodeSchema)).optional(),
        "catch-chain-classification": metric(
          z.record(z.enum(EPISODE_CLASSIFICATIONS), z.number().int().nonnegative()),
        ).optional(),
        "ceremony-cost": metric(
          z
            .object({
              oracleReviewRecords: z.number().int().nonnegative(),
              verifierTrailerCommits: z.number().int().nonnegative(),
              gateSeconds: z.number().nonnegative(),
            })
            .strict(),
        ).optional(),
        "weakening-shape": metric(
          z.record(
            z.string().min(1),
            z
              .object({
                count: z.number().int().nonnegative(),
                withVerifierTrailer: z.number().int().nonnegative(),
                withoutVerifierTrailer: z.number().int().nonnegative(),
              })
              .strict(),
          ),
        ).optional(),
        "coverage-honesty": metric(
          z
            .object({
              entriesNeverExecuted: z.number().int().nonnegative(),
              checkRunNull: z.boolean(),
              coveredReasons: z.record(z.string().min(1), z.number().int().nonnegative()),
            })
            .strict(),
        ).optional(),
        "warn-invisibility": metric(
          z.object({ failuresWithoutRefusal: z.number().int().nonnegative() }).strict(),
        ).optional(),
        "escape-proxy": metric(
          z
            .object({
              frictionRecordsInWindow: z.number().int().nonnegative(),
              intersectingAnchoredFiles: z.number().int().nonnegative(),
            })
            .strict(),
        ).optional(),
        "shadow-enforcement": metric(
          z
            .object({
              bundlesWithShadow: z.number().int().nonnegative(),
              shadowRefusals: z.number().int().nonnegative(),
              shadowRefusalRate: z.number(),
            })
            .strict(),
        ).optional(),
      })
      .strict(),
  })
  .strict();

export type CorrectnessValueReport = z.infer<typeof correctnessValueReportSchema>;
export type FailureEpisode = z.infer<typeof episodeSchema>;
export type ValueFidelity = (typeof VALUE_FIDELITIES)[number];
export type EpisodeClassification = (typeof EPISODE_CLASSIFICATIONS)[number];
