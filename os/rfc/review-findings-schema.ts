/*
<MODULE_CONTRACT>
<purpose>RFC-0087: forge/review-findings@2 schema and severity-aware verdict arithmetic.</purpose>
<non-goals><item>No review dispatch, persistence, or remediation event I/O.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial v2 findings contract.</item></CHANGE_SUMMARY>
*/

import { z } from "zod";

export const REVIEW_FINDINGS_V2_SCHEMA = "forge/review-findings@2" as const;

const DISPOSITION_RESOLUTION_PATTERN = /^operator:[^\s]+ approved disposition:(disputed|waived) at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z: .{8,}$/;

export const reviewFindingLocationV2Schema = z.object({
  path: z.string().min(1),
  line: z.number().int().positive().optional(),
}).strict();

export const reviewFindingV2Schema = z.object({
  id: z.string().min(1),
  findingId: z.string().min(1),
  kind: z.enum(["finding", "note"]),
  axis: z.enum(["A", "B", "C", "D", "E", "F", "G", "H"]),
  severity: z.enum(["critical", "warning", "observation"]),
  status: z.enum(["open", "deferred", "resolved", "disputed", "waived"]),
  claim: z.string().min(1),
  fix: z.string().min(1).optional(),
  location: reviewFindingLocationV2Schema.optional(),
  resolution: z.string().optional(),
  rootCause: z.string().optional(),
}).strict();

export type ReviewFindingV2 = z.infer<typeof reviewFindingV2Schema>;

export interface ReviewFindingsV2Analysis {
  entries: ReviewFindingV2[];
  errors: string[];
  openEntries: ReviewFindingV2[];
  openCriticalCount: number;
  openWarningCount: number;
  openObservationCount: number;
  deferredObservations: ReviewFindingV2[];
}

export function analyzeReviewFindingsV2(input: unknown): ReviewFindingsV2Analysis {
  const errors: string[] = [];
  if (!Array.isArray(input)) {
    return { entries: [], errors: ["forge/review-findings@2 observations must be an array"], openEntries: [], openCriticalCount: 0, openWarningCount: 0, openObservationCount: 0, deferredObservations: [] };
  }
  const entries: ReviewFindingV2[] = [];
  const localIds = new Set<string>();
  const durableIds = new Set<string>();
  for (const [index, raw] of input.entries()) {
    const parsed = reviewFindingV2Schema.safeParse(raw);
    if (!parsed.success) {
      const label = raw !== null && typeof raw === "object" && !Array.isArray(raw) && typeof (raw as Record<string, unknown>)["id"] === "string"
        ? String((raw as Record<string, unknown>)["id"])
        : `#${index + 1}`;
      errors.push(`forge/review-findings@2 entry ${label} malformed: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "entry"} ${issue.message}`).join("; ")}`);
      continue;
    }
    const entry = parsed.data;
    if (localIds.has(entry.id)) errors.push(`forge/review-findings@2 duplicate finding id ${entry.id}`);
    localIds.add(entry.id);
    if (durableIds.has(entry.findingId)) errors.push(`forge/review-findings@2 duplicate durable findingId ${entry.findingId}`);
    durableIds.add(entry.findingId);
    if (entry.status === "deferred" && (entry.kind !== "finding" || entry.severity !== "observation")) {
      errors.push(`forge/review-findings@2 entry ${entry.id} uses deferred outside observation findings`);
    }
    if (entry.status === "open" && entry.severity === "observation") {
      errors.push(`forge/review-findings@2 entry ${entry.id} uses open on observation severity`);
    }
    if (entry.kind === "finding" && entry.fix === undefined) {
      errors.push(`forge/review-findings@2 finding ${entry.id} missing fix`);
    }
    if (entry.kind === "note" && entry.fix !== undefined) {
      errors.push(`forge/review-findings@2 note ${entry.id} must not carry fix`);
    }
    if (entry.status === "disputed" || entry.status === "waived") {
      const match = entry.resolution === undefined ? null : DISPOSITION_RESOLUTION_PATTERN.exec(entry.resolution);
      if (match === null || match[1] !== entry.status) {
        errors.push(`forge/review-findings@2 entry ${entry.id} requires operator-attributed resolution in the form "operator:<id> approved disposition:${entry.status} at <ISO UTC timestamp>: <rationale>"`);
      }
    }
    entries.push(entry);
  }
  const openEntries = entries.filter((entry) => entry.status === "open");
  return {
    entries,
    errors,
    openEntries,
    openCriticalCount: openEntries.filter((entry) => entry.severity === "critical").length,
    openWarningCount: openEntries.filter((entry) => entry.severity === "warning").length,
    openObservationCount: openEntries.filter((entry) => entry.severity === "observation").length,
    deferredObservations: entries.filter((entry) => entry.kind === "finding" && entry.severity === "observation" && entry.status === "deferred"),
  };
}

/** Structural verdict truth only; capture completeness is evaluated by the stamping gate. */
export function reviewFindingsV2VerdictFailures(analysis: ReviewFindingsV2Analysis, blockLevel: string | undefined): string[] {
  const failures: string[] = [];
  if (analysis.openCriticalCount > 0 && blockLevel !== "hard-block" && blockLevel !== "soft-block") {
    failures.push("open critical findings require hard-block or soft-block");
  }
  if (blockLevel === "hard-block" && analysis.openCriticalCount === 0) {
    failures.push("hard-block verdict carries no open critical findings");
  }
  if (blockLevel === "warning" && analysis.openEntries.length === 0) {
    failures.push("warning verdict carries no open findings");
  }
  if (blockLevel === "pass" && analysis.openEntries.length > 0) {
    failures.push("pass verdict carries open findings");
  }
  return failures;
}
