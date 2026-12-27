/*
<MODULE_CONTRACT>
<purpose>RFC-1580: contracts of `correctness.gate` — rule ids, violations,
oracle origins, the `forge/oracle-review@1` record schema, and the
`forge/correctness-bundle@1` evidence bundle.</purpose>
<non-goals>
  <item>No logic — types, schemas, constants.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0100: outcome capture — OracleOutcome/OracleOutputTail/CoveredReason contracts, verifierTrailer on weakening records</item>
  <item>RFC-0102: ShadowEnforceVerdict — the counterfactual enforce verdict recorded on warn-mode bundles</item>
  <item>RFC-0094: bundle cost record vocabulary (oracleReferences/oracleRuns/gitReads/gitReadsMemoised/gitReadsByOp/elapsedMs) and optional reusedFrom on oracle records</item>
  <item>RFC-1580: initial gate contracts.</item>
  <item>RFC-1580: correctness.gate and the flow.integrate step

Add os/correctness/gate (frozen set at --base, weakening diff incl. byte changes without verifier trailers and frozen exempt mode, git-derived oracle origin with forge/oracle-review@1 records, argv oracle runner with timeout, schema-hash substrate attestation, anchor events, tier high/formal, forge/correctness-bundle@1), the correctness.gate command, test-side helpers @warpgogol/forge/correctness, bindings.paths.oracleReviewsDir, and flow.integrate spawning the primary install's gate after hooks/integration-gate.sh (FLOW-INT-18, --accept-weakening with an X-Correctness-Weakening trailer commit). Flow and system test primaries get a stand-in forge binary; integration warnings now survive the cleanup report.</item>
  <item>RFC-1580: close review REVIEW-CODE-2026-11-13-04 findings

F1 bootstrap degrade only on an exact unknown-command stderr line with no JSON; F2 review records count only from a verifier-trailer commit naming them; F3 any frozen substrate change or dropped capture is a weakening, declared L3 needs loaded captures; F4 requirement origin needs acceptance before --base; F5 anchor events only for L2+ runs; F6 proof oracles via proof.check only, non-self; F7 bundle naming; F8/F9 limitations; F10 every anchor copy; F11 base entry refs; F12 unreadable base manifest refuses; F13 dirty worktree warning; F14 source/statement diffs; F15 process-group kill; F16 run root cleanup; F20 review dir stripped, blob hashes. Regression tests for spoofing, plain-commit review, L3, requirement origin, rewording, timeout, formal tier, rebind, real-gate pass, accept-weakening. DEV-1..DEV-6 recorded in the RFC.</item>
  <item>RFC-1580: close review REVIEW-CODE-2026-11-13-05 findings

N1 bootstrap degrade only while the base has not adopted the contour (a forge downgrade refuses); N2 L3 on data/lifecycle counts at its attested level; N3 anchor events bound to the attested handle; N4 new support-glob files are frozen additions; N5/N6 isolated sessions may touch anchor files and only frozen forge.yaml keys; N7 RFC body amended; N8 regression tests; N9 run root in finally and grandchildren reaped; N10 every declared capture loaded. DEV-7 recorded; DEV-5 narrowed pending operator confirmation.</item>
  <item>RFC-1615: close RFC-1615 round-12 counterexamples (CX-68..72)</item>
  <item>RFC-0089: admittedBranchRfcs result field</item>
  <item>RFC-0090: static and oracles result fields</item>
</CHANGE_SUMMARY>
*/

import { z } from "zod";

export type GateRuleId =
  | "CORR-GATE-01"
  | "CORR-GATE-02"
  | "CORR-GATE-03"
  | "CORR-GATE-04"
  | "CORR-GATE-05"
  | "CORR-GATE-06"
  | "CORR-GATE-07"
  | "CORR-GATE-08";

export const GATE_RULE_IDS: readonly GateRuleId[] = [
  "CORR-GATE-01",
  "CORR-GATE-02",
  "CORR-GATE-03",
  "CORR-GATE-04",
  "CORR-GATE-05",
  "CORR-GATE-06",
  "CORR-GATE-07",
  "CORR-GATE-08",
];

export type OracleOrigin = "verified" | "requirement" | "self";

/** RFC-0102: the counterfactual enforce verdict over the identical judgement
 *  inputs — computed in warn mode only, never a verdict input. `scope:
 *  "static"` marks an oracle-free pass (RFC-0090 --static, --policy-only,
 *  exempt contour) whose shadow covers only the static-derivable subset:
 *  CORR-GATE-04/05/07 require executed oracles and are structurally absent
 *  there, so a green static shadow means "enforce would pass on everything
 *  a static pass can see", never "enforce would pass". */
export interface ShadowEnforceVerdict {
  scope: "full" | "static";
  verdict: "pass" | "refuse";
  refusingViolations: { rule: GateRuleId; message: string }[];
}

/** RFC-0100: bundle-facing projection of the runner's `failureClass`
 *  ("none" | "exit" | "timeout" | "spawn") — one computation, documented
 *  mapping: none→pass, exit→fail, timeout→timeout, spawn→spawn-error. */
export type OracleOutcome = "pass" | "fail" | "timeout" | "spawn-error";

/** RFC-0100: bounded evidence of a failing oracle run — the merged
 *  arrival-order tail (stdout+stderr, the runner's existing capture), a
 *  truncation flag, and the sha256 of the complete untruncated stream. */
export interface OracleOutputTail {
  tail: string;
  truncated: boolean;
  combinedSha256: string;
}

/** RFC-0100: why an entry is not covered — the first matching cause in the
 *  gate's judgement order (the enum order is normative). `origin-tier` and
 *  `no-proof` complete the standard-tier-designed enum for high/formal
 *  tiers, where coverage can fail on origin provenance or a missing proved
 *  proof oracle even when every run passed. */
export type CoveredReason =
  | "no-oracles"
  | "all-self"
  | "no-proof"
  | "origin-tier"
  | "oracle-failing"
  | "attestation-mismatch"
  | "substrate-shortfall"
  | "anchor-events-missing";

export interface GateViolation {
  rule: GateRuleId;
  severity: "error" | "warning";
  entry?: string;
  check?: string;
  message: string;
}

export interface Weakening {
  kind: string;
  subject: string;
  message: string;
  /** RFC-0100: the verdict of the trailer-pair check for the weakening's
   *  subject file. For `frozen-file`/`policy-file` the gate already performed
   *  the check and a recorded weakening means it failed — the field is
   *  definitionally false there (a trailer-present change is never recorded
   *  as a weakening). For `oracle-removed` no check runs in the diff, so the
   *  gate computes it: the check file's last touch may still be a verifier
   *  commit even though the manifest lagged behind. */
  verifierTrailer?: boolean;
}

export const ORACLE_REVIEW_SCHEMA = "forge/oracle-review@1" as const;
export const CORRECTNESS_BUNDLE_SCHEMA = "forge/correctness-bundle@1" as const;
export const DEFAULT_ORACLE_REVIEWS_DIR = "docs/correctness/reviews";
export const DEFAULT_ORACLE_TIMEOUT_MS = 300_000;

export const oracleReviewSchema = z
  .object({
    schema: z.literal(ORACLE_REVIEW_SCHEMA),
    reviewedAt: z.string().min(1),
    isolation: z.string().min(1),
    candidate: z.string().min(1),
    export: z.string().optional(),
    verdict: z.enum(["pass", "fail"]),
    oracles: z
      .array(
        z
          .object({
            check: z.string().min(1),
            sha256: z.string().regex(/^[0-9a-f]{64}$/),
            verdict: z.enum(["pass", "fail"]),
            attestedHandleIsUnderTest: z.boolean().optional(),
            notes: z.string().optional(),
          })
          .passthrough(),
      )
      .min(1),
  })
  .passthrough();

export type OracleReview = z.infer<typeof oracleReviewSchema>;

export interface BundleOracle {
  check: string;
  origin: OracleOrigin;
  originDetail: string;
  declaredSubstrate: string;
  attestation: { level: string; engine: string; schemaHash: string; matches: boolean } | null;
  command: string | null;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  anchorEvents: { anchor: string; ok: boolean; reason?: string }[];
  covers: boolean;
  /** RFC-0094: present on a deduplicated reference — logical pointer to the
      owning oracle record in the same bundle (`<entry id>/o<oracle index>` of
      the first reference that spawned the shared run), never a filesystem
      path. The reused record carries durationMs 0 and the executed run's
      command/exitCode/timedOut. */
  reusedFrom?: string;
  /** RFC-0100: present whenever the run executed — the bundle-facing
      projection of the runner's failureClass. Deduplicated references share
      the owning run's outcome and outputTail exactly as they share its
      command/exitCode/timedOut. */
  outcome?: OracleOutcome;
  /** RFC-0100: present exactly when outcome is not "pass" — bounded evidence
      of the failure, captured once per executed process. */
  outputTail?: OracleOutputTail;
}

export interface BundleEntry {
  id: string;
  ref: string | null;
  seam: string;
  covered: boolean;
  oracles: BundleOracle[];
  /** RFC-0100: present exactly when covered is false — the first matching
      cause in the gate's judgement order (the CoveredReason enum order). */
  coveredReason?: CoveredReason;
}

export interface CorrectnessBundle {
  schema: typeof CORRECTNESS_BUNDLE_SCHEMA;
  repository: string;
  base: string;
  head: string;
  mode: string;
  tier: string;
  gateBuild: { forge: string; path: string };
  entries: BundleEntry[];
  weakenings: (Weakening & { accepted: boolean })[];
  violations: GateViolation[];
  /** Git reads that failed during the judgement — evidence behind a
      `CORR-GATE-01` "a git read failed" (CX-59/CX-69). */
  unreadableReads?: string[];
  limitations: string[];
  /** RFC-0102: the counterfactual enforce verdict — present exactly when the
      gate mode is warn. Evidence output, never a verdict input. */
  shadowEnforce?: ShadowEnforceVerdict;
  /** RFC-0094: informational cost record — no rule reads it. gitReads counts
      unique memoised reads actually attempted; gitReadsMemoised counts
      lookups served from a memo without a new attempt. */
  cost?: {
    oracleReferences: number;
    oracleRuns: number;
    gitReads: number;
    gitReadsMemoised: number;
    gitReadsByOp?: Record<string, number>;
    elapsedMs: number;
  };
}

export const BUNDLE_LIMITATIONS = [
  "git trailers are agent-writable; the verifier trailer raises the cost of mislabeling, it does not prove authorship",
  "a schema-hash attestation proves the handle reported a schema matching the migrations, not that every assertion used it",
  "imports of oracle files outside the declared support globs are not frozen, and neither are runner configs outside them nor dependency patches or lockfile pins of the test-side helpers",
];

export interface CorrectnessGateResult {
  command: "correctness.gate";
  mode: "warn" | "enforce" | "exempt";
  status: "pass" | "fail" | "exempt";
  bundlePath: string;
  violations: GateViolation[];
  weakenings: (Weakening & { accepted: boolean })[];
  acceptedWeakening: string | null;
  /** RFC-0089: RFCs absent at the base whose references resolved at HEAD through a passing independent review. */
  admittedBranchRfcs?: AdmittedBranchRfc[];
  /** RFC-0090: present on a `--static` run — no oracle executed, no bundle written (bundlePath is ""). */
  static?: true;
  oracles?: "notEvaluated";
  /** RFC-0102: the counterfactual enforce verdict — present exactly when the
      gate mode is warn; scope "static" on oracle-free passes. Evidence output
      for the integration step's informational line, never a verdict input. */
  shadowEnforce?: ShadowEnforceVerdict;
}

/** RFC-0089: one branch-added RFC admitted for CORR-03 resolution. */
export interface AdmittedBranchRfc {
  rfcId: string;
  resolvedAt: "head-reviewed";
  /** The closing independent review that admitted it. */
  review: string;
  /** Manifest references resolved through the admission. */
  refs: number;
}
