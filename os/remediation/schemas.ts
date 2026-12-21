/*
<MODULE_CONTRACT>
<purpose>RFC-0087 remediation lifecycle schemas.</purpose>
<non-goals><item>No I/O or derivation logic.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial remediation schemas.</item></CHANGE_SUMMARY>
*/

import { z } from "zod";

export const REMEDIATION_EVENT_SCHEMA = "forge/remediation-event@1" as const;
export const REMEDIATION_PROPOSAL_SCHEMA = "forge/remediation-proposal@1" as const;
export const REMEDIATION_MEASUREMENT_SCHEMA = "forge/remediation-measurement@1" as const;
export const REMEDIATION_FLEET_SCHEMA = "forge/remediation-fleet-projection@1" as const;

export const remediationProposalSchema = z.object({
  schema: z.literal(REMEDIATION_PROPOSAL_SCHEMA),
  proposalId: z.string().regex(/^rmp-[0-9a-f]{16}$/),
  rootCauseHypothesis: z.string().min(1),
  findingIds: z.array(z.string().min(1)).min(1),
  riskTier: z.enum(["low", "medium", "high"]),
  dimensionImpacts: z.array(z.string().min(1)),
  evidenceRefs: z.array(z.string().min(1)),
  verificationPlanRef: z.string().min(1).optional(),
  valueEstimate: z.object({
    impact: z.enum(["low", "medium", "high"]),
    urgency: z.enum(["low", "medium", "high"]),
    recurrence: z.number().int().nonnegative(),
    rationale: z.string().min(1),
  }).strict(),
  effortEstimate: z.object({
    minMinutes: z.number().nonnegative(),
    maxMinutes: z.number().nonnegative(),
    confidence: z.number().min(0).max(1),
  }).strict(),
  groupingRationale: z.array(z.string().min(1)).min(1),
}).strict();
export type RemediationProposalV1 = z.infer<typeof remediationProposalSchema>;

export const REMEDIATION_EVENT_TYPES = [
  "finding-captured",
  "finding-reconfirmed",
  "finding-reconciled",
  "proposal-opened",
  "proposal-refreshed",
  "proposal-selected",
  "proposal-execution-linked",
  "proposal-closed",
  "proposal-reopened",
] as const;
export type RemediationEventType = (typeof REMEDIATION_EVENT_TYPES)[number];

const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const ACTOR = /^(command:remediation\.(?:capture|briefing)|human:[^\s]+|agent:fo-remediate)$/;

function payloadIssue(ctx: z.RefinementCtx, message: string): void {
  ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: ["payload"] });
}
function requirePayloadStrings(ctx: z.RefinementCtx, payload: Record<string, unknown>, keys: string[]): void {
  for (const key of keys) {
    if (typeof payload[key] !== "string" || (payload[key] as string).trim() === "") payloadIssue(ctx, `${key} must be a non-empty string`);
  }
}
function validatePlanPair(ctx: z.RefinementCtx, payload: Record<string, unknown>): void {
  const hasRef = payload["planRef"] !== undefined;
  const hasSha = payload["planSha256"] !== undefined;
  if (hasRef !== hasSha) payloadIssue(ctx, "planRef and planSha256 must appear together");
  if (hasSha && (typeof payload["planSha256"] !== "string" || !SHA256_HEX.test(payload["planSha256"] as string))) payloadIssue(ctx, "planSha256 must be lowercase sha256 hex");
}
function validateEvidenceRef(ctx: z.RefinementCtx, payload: Record<string, unknown>): void {
  const evidenceRef = payload["evidenceRef"];
  if (evidenceRef === null || typeof evidenceRef !== "object" || Array.isArray(evidenceRef)) {
    payloadIssue(ctx, "evidenceRef must be an object");
    return;
  }
  const record = evidenceRef as Record<string, unknown>;
  if (typeof record["path"] !== "string" || record["path"].trim() === "") payloadIssue(ctx, "evidenceRef.path must be a non-empty string");
  if (typeof record["sha256"] !== "string" || !SHA256_HEX.test(record["sha256"] as string)) payloadIssue(ctx, "evidenceRef.sha256 must be lowercase sha256 hex");
}

export const remediationEventSchema = z.object({
  schema: z.literal(REMEDIATION_EVENT_SCHEMA),
  eventId: z.string().regex(/^rme-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  eventType: z.enum(REMEDIATION_EVENT_TYPES),
  occurredAt: z.string().regex(UTC_INSTANT),
  actor: z.string().regex(ACTOR),
  payload: z.record(z.string(), z.unknown()),
}).strict().superRefine((event, ctx) => {
  const payload = event.payload;
  if (event.eventType === "finding-captured" || event.eventType === "finding-reconfirmed" || event.eventType === "finding-reconciled") {
    requirePayloadStrings(ctx, payload, ["reportPath", "reportSha256", "reviewId", "candidateSha", "findingId", "reportLocalId", "status", "severity", "claimSha256"]);
    if (typeof payload["reportSha256"] === "string" && !SHA256_HEX.test(payload["reportSha256"] as string)) payloadIssue(ctx, "reportSha256 must be lowercase sha256 hex");
    if (typeof payload["claimSha256"] === "string" && !SHA256_HEX.test(payload["claimSha256"] as string)) payloadIssue(ctx, "claimSha256 must be lowercase sha256 hex");
    if (typeof payload["candidateSha"] === "string" && !/^[0-9a-f]{40}$/.test(payload["candidateSha"] as string)) payloadIssue(ctx, "candidateSha must be lowercase full commit hex");
    if (!["open", "deferred", "resolved", "disputed", "waived"].includes(String(payload["status"]))) payloadIssue(ctx, "status outside the closed vocabulary");
    if (!["critical", "warning", "observation"].includes(String(payload["severity"]))) payloadIssue(ctx, "severity outside the closed vocabulary");
    if (!["open", "deferred", "resolved", "disputed", "waived"].includes(String(payload["toStatus"]))) payloadIssue(ctx, "toStatus outside the closed vocabulary");
    if ((event.eventType === "finding-captured" || event.eventType === "finding-reconfirmed") && payload["toStatus"] !== "deferred") payloadIssue(ctx, `${event.eventType} must carry toStatus deferred`);
    if (payload["toStatus"] === "deferred" && payload["severity"] !== "observation") payloadIssue(ctx, "deferred remediation transitions require observation severity");
    if (payload["status"] !== payload["toStatus"]) payloadIssue(ctx, "status and toStatus must agree for an immutable finding transition");
    return;
  }
  requirePayloadStrings(ctx, payload, ["proposalId", "proposalDigest"]);
  if (typeof payload["proposalDigest"] === "string" && !SHA256_HEX.test(payload["proposalDigest"] as string)) payloadIssue(ctx, "proposalDigest must be lowercase sha256 hex");
  if (event.eventType === "proposal-opened" || event.eventType === "proposal-refreshed") {
    const parsed = remediationProposalSchema.safeParse(payload["proposal"]);
    if (!parsed.success) payloadIssue(ctx, "proposal must be a complete forge/remediation-proposal@1 snapshot");
    return;
  }
  if (event.eventType === "proposal-selected") {
    requirePayloadStrings(ctx, payload, ["selectedBy", "reason"]);
    if (!/^human:[^\s]+$/.test(String(payload["selectedBy"]))) payloadIssue(ctx, "selectedBy must be human:<handle>");
    if (payload["riskTier"] !== undefined && !["low", "medium", "high"].includes(String(payload["riskTier"]))) payloadIssue(ctx, "riskTier outside the closed vocabulary");
    validatePlanPair(ctx, payload);
    return;
  }
  if (event.eventType === "proposal-execution-linked") {
    requirePayloadStrings(ctx, payload, ["executionId", "selectionEventId"]);
    const lock = payload["lock"];
    if (lock === null || typeof lock !== "object" || Array.isArray(lock)) payloadIssue(ctx, "lock must be an object");
    else {
      const record = lock as Record<string, unknown>;
      for (const key of ["startedAt", "heartbeatAt", "agent"]) {
        if (typeof record[key] !== "string" || (record[key] as string).trim() === "") payloadIssue(ctx, `lock.${key} must be a non-empty string`);
      }
    }
    validatePlanPair(ctx, payload);
    return;
  }
  requirePayloadStrings(ctx, payload, ["executionId"]);
  validateEvidenceRef(ctx, payload);
  if (event.eventType === "proposal-reopened" && (typeof payload["reason"] !== "string" || payload["reason"].trim() === "")) payloadIssue(ctx, "proposal-reopened requires a non-empty reason");
});
export type RemediationEvent = z.infer<typeof remediationEventSchema>;


const nullableNonnegative = z.number().nonnegative().nullable();
export const remediationMeasurementSchema = z.object({
  schema: z.literal(REMEDIATION_MEASUREMENT_SCHEMA),
  generatedAt: z.string().regex(UTC_INSTANT),
  reviewRounds: z.record(z.string(), z.number().int().nonnegative()),
  reviewRoundWallClockHours: z.record(z.string(), nullableNonnegative),
  observationOnlyRounds: z.number().int().nonnegative(),
  rounds: z.array(z.object({
    target: z.string().min(1),
    reportPath: z.string().min(1),
    seriousCount: z.number().int().nonnegative(),
    deferredCount: z.number().int().nonnegative(),
    observationOnly: z.boolean(),
  }).strict()),
  seriousDeferredCounts: z.object({
    serious: z.number().int().nonnegative(),
    deferred: z.number().int().nonnegative(),
    openDeferred: z.number().int().nonnegative(),
  }).strict(),
  backlogAgeHours: nullableNonnegative,
  captureCompleteness: z.number().min(0).max(1).nullable(),
  proposalReopenRate: z.number().min(0).max(1).nullable(),
  falseDeferralCount: z.number().int().nonnegative(),
  falseDeferralRatesByReviewerModel: z.array(z.object({
    reviewerModel: z.string().min(1).nullable(),
    deferred: z.number().int().nonnegative(),
    falseDeferrals: z.number().int().nonnegative(),
    rate: z.number().min(0).max(1).nullable(),
  }).strict()),
  inputEventDigests: z.array(z.object({
    path: z.string().min(1),
    sha256: z.string().regex(SHA256_HEX),
  }).strict()),
}).strict();
export type RemediationMeasurementV1 = z.infer<typeof remediationMeasurementSchema>;


export const remediationFleetProjectionSchema = z.object({
  schema: z.literal(REMEDIATION_FLEET_SCHEMA),
  generatedAt: z.string().regex(UTC_INSTANT),
  products: z.array(z.object({
    product: z.string().min(1),
    root: z.string().min(1),
    head: z.string().min(1),
    eventCount: z.number().int().nonnegative(),
    proposalCount: z.number().int().nonnegative(),
    malformed: z.string().nullable(),
    inputEventDigests: z.array(z.object({ path: z.string().min(1), sha256: z.string().regex(SHA256_HEX) }).strict()),
    actionableProposalDigests: z.array(z.object({
      proposalId: z.string().regex(/^rmp-[0-9a-f]{16}$/),
      digest: z.string().regex(SHA256_HEX),
      riskTier: z.enum(["low", "medium", "high"]),
      findingCount: z.number().int().positive(),
    }).strict()),
    backlogAgeHours: nullableNonnegative,
    reopenCount: z.number().int().nonnegative(),
    derivationErrors: z.array(z.string()),
  }).strict()),
}).strict();
export type RemediationFleetProjectionV1 = z.infer<typeof remediationFleetProjectionSchema>;

export interface StoredRemediationEvent {
  path: string;
  sha256: string;
  event: RemediationEvent;
}

export function payloadString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" ? value : undefined;
}
export function payloadNumber(payload: Record<string, unknown>, key: string): number | undefined {
  const value = payload[key];
  return typeof value === "number" ? value : undefined;
}
