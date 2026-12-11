/*
<MODULE_CONTRACT>
<purpose>RFC-0049 canonical forge/telemetry-event@1 envelope, closed vocabularies, typed usage measurements, and strict validation helpers.</purpose>
<non-goals><item>No transport, raw-content capture, hidden normalization, or analytics interpretation.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0049: canonical telemetry event envelope and measurement fidelity contract</item></CHANGE_SUMMARY>
*/

import { z } from "zod";

export const TELEMETRY_EVENT_SCHEMA = "forge/telemetry-event@1";

export const TELEMETRY_EVENT_KINDS = [
  "session",
  "skill",
  "command",
  "external-agent",
  "model-request",
  "tool",
  "file",
  "network",
  "browser",
  "artifact",
  "validation",
  "export",
  "telemetry-health",
] as const;

export const TELEMETRY_PHASES = ["started", "finished", "failed", "cancelled", "completed"] as const;
export const TELEMETRY_OUTCOMES = ["success", "failure", "cancelled", "timeout", "mutated", "unknown"] as const;
export const TELEMETRY_ACTOR_TYPES = ["forge", "skill", "external-agent", "operator", "system"] as const;
export const TELEMETRY_REDACTION_CLASSES = ["metadata-only", "hash-only", "classified-path", "restricted"] as const;
export const TELEMETRY_USAGE_SOURCES = [
  "forge-runtime",
  "opencode-stdout",
  "opencode-sqlite",
  "opencode-provider-export",
  "derived",
  "estimated",
  "unknown",
] as const;
export const TELEMETRY_USAGE_SEMANTICS = [
  "input",
  "visible-output",
  "reasoning",
  "cache-read",
  "cache-write",
  "provider-output-including-reasoning",
  "cost",
  "duration",
  "bytes",
  "count",
] as const;
export const TELEMETRY_USAGE_UNITS = ["token", "usd", "provider-cost-unit", "ms", "byte", "count", "ratio"] as const;
export const TELEMETRY_USAGE_FIDELITIES = ["provider-reported", "client-reported", "derived", "estimated", "unknown"] as const;

export const telemetryUsageMeasurementSchema = z.object({
  name: z.string().min(1),
  value: z.number().finite(),
  semantic: z.enum(TELEMETRY_USAGE_SEMANTICS),
  unit: z.enum(TELEMETRY_USAGE_UNITS),
  source: z.enum(TELEMETRY_USAGE_SOURCES),
  fidelity: z.enum(TELEMETRY_USAGE_FIDELITIES),
}).strict().superRefine((measurement, context) => {
  const tokenSemantics = new Set(["input", "visible-output", "reasoning", "cache-read", "cache-write", "provider-output-including-reasoning"]);
  if (tokenSemantics.has(measurement.semantic) && measurement.unit !== "token") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["unit"], message: "token semantics require token unit" });
  }
  if (measurement.semantic === "cost" && !["usd", "provider-cost-unit"].includes(measurement.unit)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["unit"], message: "cost semantics require usd or provider-cost-unit" });
  }
  if (measurement.semantic === "duration" && measurement.unit !== "ms") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["unit"], message: "duration semantics require ms unit" });
  }
  if (measurement.semantic === "bytes" && measurement.unit !== "byte") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["unit"], message: "bytes semantics require byte unit" });
  }
  if (measurement.semantic === "count" && !["count", "ratio"].includes(measurement.unit)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["unit"], message: "count semantics require count or ratio unit" });
  }
  if (["token", "byte", "count"].includes(measurement.unit) && (!Number.isInteger(measurement.value) || measurement.value < 0)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "token, byte, and count measurements must be nonnegative integers" });
  }
  if (measurement.unit === "ms" && measurement.value < 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "duration measurements must be nonnegative" });
  }
  if (measurement.unit === "ratio" && (measurement.value < 0 || measurement.value > 1)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "ratio measurements must be within [0,1]" });
  }
  if (["usd", "provider-cost-unit"].includes(measurement.unit) && measurement.value < 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "cost measurements must be nonnegative" });
  }
  if (measurement.source === "opencode-stdout" && measurement.fidelity === "provider-reported") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["fidelity"], message: "opencode-stdout measurements are client-reported, not provider-reported" });
  }
});

export const telemetryArtifactRefSchema = z.object({
  path: z.string().min(1),
  role: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  bytes: z.number().int().nonnegative().optional(),
}).strict();

export const telemetryActorSchema = z.object({
  type: z.enum(TELEMETRY_ACTOR_TYPES),
  name: z.string().min(1),
  version: z.string().regex(/^(0|[1-9]\d{0,9})\.(0|[1-9]\d{0,9})\.(0|[1-9]\d{0,9})$/).optional(),
}).strict();

export const telemetryEventSchema = z.object({
  schema: z.literal(TELEMETRY_EVENT_SCHEMA),
  eventId: z.string().uuid(),
  kind: z.enum(TELEMETRY_EVENT_KINDS),
  phase: z.enum(TELEMETRY_PHASES),
  at: z.string().datetime(),
  product: z.string().min(1),
  traceId: z.string().min(1),
  invocationId: z.string().min(1),
  parentInvocationId: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  actor: telemetryActorSchema,
  outcome: z.enum(TELEMETRY_OUTCOMES).optional(),
  usage: z.array(telemetryUsageMeasurementSchema),
  artifacts: z.array(telemetryArtifactRefSchema),
  redaction: z.enum(TELEMETRY_REDACTION_CLASSES),
  payload: z.record(z.string(), z.unknown()).optional(),
}).strict().superRefine((event, context) => {
  // The metadata-only privacy floor is enforced for every declared redaction
  // class: the class is a claim about the data, never permission to bypass
  // content, path, or payload restrictions in the pilot store.
  const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,120}$/;
  const metadataIssue = (path: Array<string | number>, message: string) => context.addIssue({ code: z.ZodIssueCode.custom, path, message });
  if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(event.product)) metadataIssue(["product"], "product must be a bounded kebab-case identifier");
  if (!identifierPattern.test(event.traceId)) metadataIssue(["traceId"], "traceId must be a bounded content-free identifier");
  if (!identifierPattern.test(event.invocationId)) metadataIssue(["invocationId"], "invocationId must be a bounded content-free identifier");
  if (event.parentInvocationId !== undefined && !identifierPattern.test(event.parentInvocationId)) metadataIssue(["parentInvocationId"], "parentInvocationId must be a bounded content-free identifier");
  if (event.sessionId !== undefined && !identifierPattern.test(event.sessionId)) metadataIssue(["sessionId"], "sessionId must be a bounded content-free identifier");
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,80}$/.test(event.actor.name)) metadataIssue(["actor", "name"], "actor name must be a bounded content-free identifier");
  for (const [usageIndex, usage] of event.usage.entries()) {
    if (!/^[a-z][A-Za-z0-9]{0,80}$/.test(usage.name)) metadataIssue(["usage", usageIndex, "name"], "usage measurement name must be a bounded alphanumeric identifier");
  }
  for (const [artifactIndex, artifact] of event.artifacts.entries()) {
    if (!/^external-artifact\/[0-9a-f]{16}$/.test(artifact.path)) metadataIssue(["artifacts", artifactIndex, "path"], "artifact path must be an opaque content-free artifact reference");
    if (!/^[a-z][a-z0-9-]{0,40}$/.test(artifact.role)) metadataIssue(["artifacts", artifactIndex, "role"], "artifact role must be a bounded kebab-case identifier");
  }
  const allowedPayloadKeys = new Set(["dispatchId", "backend", "model", "externalSessionId", "exitCode", "reasonClass", "errorType", "writeOutcome", "originalInvocationIds", "commandName", "argvCount", "dryRun", "outputFormat", "modelSha256", "eventKind", "controlMode", "backfillSource"]);
  const payload = event.payload ?? {};
  for (const key of Object.keys(payload)) {
    if (!allowedPayloadKeys.has(key)) context.addIssue({ code: z.ZodIssueCode.custom, path: ["payload", key], message: "metadata-only payload key is outside the pilot allow-list" });
  }
  const issue = (key: string, message: string) => context.addIssue({ code: z.ZodIssueCode.custom, path: ["payload", key], message });
  const safeId = (value: unknown, pattern: RegExp) => typeof value === "string" && pattern.test(value);
  if (payload["dispatchId"] !== undefined && !safeId(payload["dispatchId"],/^[0-9a-fA-F-]{36}$/)) issue("dispatchId","dispatchId must be a uuid-shaped identifier");
  if (payload["backend"] !== undefined && payload["backend"] !== "opencode") issue("backend","backend outside pilot closed vocabulary");
  if (payload["model"] !== undefined && payload["model"] !== "opencode-go/gpt-6-luna") issue("model","model outside the pilot closed vocabulary");
  if (payload["modelSha256"] !== undefined && !safeId(payload["modelSha256"],/^[0-9a-f]{64}$/)) issue("modelSha256","modelSha256 must be a sha256 digest");
  if (payload["externalSessionId"] !== undefined && !safeId(payload["externalSessionId"],/^ses_[A-Za-z0-9_]{8,80}$/)) issue("externalSessionId","externalSessionId must be a bounded OpenCode session identifier");
  if (payload["exitCode"] !== undefined && (!Number.isInteger(payload["exitCode"]) || (payload["exitCode"] as number) < -1 || (payload["exitCode"] as number) > 255)) issue("exitCode","exitCode must be an integer process code");
  if (payload["reasonClass"] !== undefined && !["append-failure","write-timeout","schema-invalid","capture-dropped","capture-sampled","capture-aggregated"].includes(String(payload["reasonClass"]))) issue("reasonClass","reasonClass outside closed vocabulary");
  if (payload["errorType"] !== undefined && !safeId(payload["errorType"],/^[A-Za-z0-9_.$-]{1,80}$/)) issue("errorType","errorType must be a bounded symbolic identifier");
  if (payload["writeOutcome"] !== undefined && payload["writeOutcome"] !== "timeout-uncertain") issue("writeOutcome","writeOutcome outside closed vocabulary");
  if (payload["commandName"] !== undefined && !safeId(payload["commandName"],/^[a-z0-9][a-z0-9.-]{0,100}$/)) issue("commandName","commandName must be a bounded command identifier");
  if (payload["eventKind"] !== undefined && !TELEMETRY_EVENT_KINDS.includes(payload["eventKind"] as never)) issue("eventKind","eventKind outside the telemetry closed vocabulary");
  if (payload["controlMode"] !== undefined && !["off","sample","aggregate","individual"].includes(String(payload["controlMode"]))) issue("controlMode","controlMode outside closed vocabulary");
  if (payload["backfillSource"] !== undefined && payload["backfillSource"] !== "flow-registry") issue("backfillSource","backfillSource outside closed vocabulary");
  if (payload["argvCount"] !== undefined && (!Number.isInteger(payload["argvCount"]) || (payload["argvCount"] as number) < 0 || (payload["argvCount"] as number) > 1000)) issue("argvCount","argvCount must be a bounded nonnegative integer");
  if (payload["dryRun"] !== undefined && typeof payload["dryRun"] !== "boolean") issue("dryRun","dryRun must be boolean");
  if (payload["outputFormat"] !== undefined && !["pretty","json"].includes(String(payload["outputFormat"]))) issue("outputFormat","outputFormat outside closed vocabulary");
  if (payload["originalInvocationIds"] !== undefined && (!Array.isArray(payload["originalInvocationIds"]) || payload["originalInvocationIds"].length > 100 || payload["originalInvocationIds"].some((value) => typeof value !== "string" || !identifierPattern.test(value)))) issue("originalInvocationIds","originalInvocationIds must be a bounded identifier array");
  const forbiddenKey = /(?:^|_)(?:prompt|content|text|diff|stdout|stderr|code|secret|token)(?:$|_)/i;
  const check = (value: unknown, path: Array<string | number>, depth: number): void => {
    if (depth > 4) context.addIssue({ code: z.ZodIssueCode.custom, path, message: "metadata-only payload exceeds depth budget" });
    if (typeof value === "string" && value.length > 1024) context.addIssue({ code: z.ZodIssueCode.custom, path, message: "metadata-only string exceeds 1024 characters" });
    if (Array.isArray(value)) value.forEach((entry, index) => check(entry, [...path, index], depth + 1));
    else if (typeof value === "object" && value !== null) {
      for (const [key, entry] of Object.entries(value)) {
        if (forbiddenKey.test(key)) context.addIssue({ code: z.ZodIssueCode.custom, path: [...path, key], message: "metadata-only payload rejects content-bearing field name" });
        check(entry, [...path, key], depth + 1);
      }
    }
  };
  for (const [key, value] of Object.entries(payload)) {
    if (forbiddenKey.test(key)) context.addIssue({ code: z.ZodIssueCode.custom, path: ["payload", key], message: "metadata-only payload rejects content-bearing field name" });
    check(value, ["payload", key], 0);
  }
});

export type TelemetryUsageMeasurement = z.infer<typeof telemetryUsageMeasurementSchema>;
export type TelemetryArtifactRef = z.infer<typeof telemetryArtifactRefSchema>;
export type TelemetryEvent = z.infer<typeof telemetryEventSchema>;

export interface TelemetryValidationIssue {
  path: string;
  message: string;
}

export function validateTelemetryEvent(value: unknown): { event?: TelemetryEvent; issues: TelemetryValidationIssue[] } {
  const parsed = telemetryEventSchema.safeParse(value);
  if (parsed.success) return { event: parsed.data, issues: [] };
  return {
    issues: parsed.error.issues.map((issue) => ({
      path: issue.path.join(".") || "<root>",
      message: issue.message,
    })),
  };
}
