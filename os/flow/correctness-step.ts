/*
<MODULE_CONTRACT>
<purpose>RFC-1580: the flow.integrate correctness step — spawn the PRIMARY
checkout's forge install (`<primary>/node_modules/.bin/forge correctness.gate
--base <sha> --json`) with cwd = the session worktree, after
hooks/integration-gate.sh passed and before the fast-forward, and translate
the result into a FLOW-INT-18 refusal or warning. RFC-0093: the
forge.correctness.progress line is tail-parsed from the gate's stderr as
diagnostic-only oracle-in-flight context for the timeout refusal — oracle
output could spoof the prefix, so it is never a verdict input.</purpose>
<non-goals>
  <item>Never runs the gate in-process — the code under review must not judge its own gate (RFC-1538 deviation, deliberate).</item>
  <item>Never decides a weakening — `--accept-weakening` is an operator flag passed through verbatim.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>Refuse on missing binary/spawn/parse/gate failure; "Unknown command" degrades — refusal would deadlock the installing upgrade.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-1580: close review REVIEW-CODE-2026-11-13-04 findings

F1 bootstrap degrade only on an exact unknown-command stderr line with no JSON; F2 review records count only from a verifier-trailer commit naming them; F3 any frozen substrate change or dropped capture is a weakening, declared L3 needs loaded captures; F4 requirement origin needs acceptance before --base; F5 anchor events only for L2+ runs; F6 proof oracles via proof.check only, non-self; F7 bundle naming; F8/F9 limitations; F10 every anchor copy; F11 base entry refs; F12 unreadable base manifest refuses; F13 dirty worktree warning; F14 source/statement diffs; F15 process-group kill; F16 run root cleanup; F20 review dir stripped, blob hashes. Regression tests for spoofing, plain-commit review, L3, requirement origin, rewording, timeout, formal tier, rebind, real-gate pass, accept-weakening. DEV-1..DEV-6 recorded in the RFC.</item>
  <item>RFC-1580: close review REVIEW-CODE-2026-11-13-05 findings

N1 bootstrap degrade only while the base has not adopted the contour (a forge downgrade refuses); N2 L3 on data/lifecycle counts at its attested level; N3 anchor events bound to the attested handle; N4 new support-glob files are frozen additions; N5/N6 isolated sessions may touch anchor files and only frozen forge.yaml keys; N7 RFC body amended; N8 regression tests; N9 run root in finally and grandchildren reaped; N10 every declared capture loaded. DEV-7 recorded; DEV-5 narrowed pending operator confirmation.</item>
  <item>RFC-1615: close round-21 counterexamples — YAML-loader adoption check, absent-vs-unreadable base reads</item>
  <item>RFC-1615: close round-22 counterexamples — adoption means any armed contour element</item>
  <item>RFC-1616: close RFC-1616 r3 trust-boundary counterexamples</item>
  <item>RFC-0090: --static spawn for the dry-run; violations pass-through; KERNEL-FLAG-01 on --static is staticUnsupported</item>
  <item>RFC-0089: pass the gate's admittedBranchRfcs through to flow.integrate</item>
  <history>RFC-1580</history>
</CHANGE_SUMMARY>
*/

import os from "node:os";

import { join } from "node:path";

import { parse as parseYaml } from "yaml";

import type { Diagnostic, WorkspaceIO } from "../../src/types.ts";
import { verifierSpawn } from "../../src/utils/verifier-git.ts";
import { DEFAULT_ORACLE_TIMEOUT_MS } from "../correctness/gate/types.ts";
import { normalizeTimeoutMs, parseGateTimeoutMs } from "../correctness/workspace.ts";
import { gitEvidence } from "./git.ts";
import { authorityRootResolutionForSync } from "../../src/business/runtime.ts";

export interface CorrectnessStepResult {
  status: "pass" | "fail" | "exempt" | "not-run";
  bundlePath: string | null;
  acceptedWeakening: string | null;
  /** RFC-0089: branch-added RFCs the gate admitted for CORR-03 through their independent review. */
  admittedBranchRfcs?: Array<{ rfcId: string; resolvedAt: string; review: string; refs: number }>;
  refusal?: { message: string; fixHint: string };
  warning?: Diagnostic;
  /** RFC-0090: the gate's own violations, for the dry-run's correctness-static verdict. */
  violations?: { rule: string; severity: string; message: string }[];
  /** RFC-0090: the authority forge rejected `--static` (it predates RFC-0090). */
  staticUnsupported?: true;
  /** RFC-0102: the gate's counterfactual enforce verdict — evidence output
   *  for the integration step's informational line, never a verdict input. */
  shadowEnforce?: {
    scope: string;
    verdict: string;
    refusingViolations: Array<{ rule: string; message: string }>;
  };
}

interface GateJson {
  status?: string;
  bundlePath?: string;
  acceptedWeakening?: string | null;
  admittedBranchRfcs?: Array<{ rfcId: string; resolvedAt: string; review: string; refs: number }>;
  violations?: { rule: string; severity: string; message: string }[];
  diagnostics?: { ruleId?: string; message?: string }[];
  shadowEnforce?: {
    scope?: string;
    verdict?: string;
    refusingViolations?: Array<{ rule?: string; message?: string }>;
  };
}

function parseJson(stdout: string): GateJson | null {
  const start = stdout.indexOf("{");
  if (start === -1) return null;
  try {
    const parsed = JSON.parse(stdout.slice(start)) as GateJson & { data?: GateJson };
    return parsed.data && typeof parsed.data === "object" ? parsed.data : parsed;
  } catch {
    return null;
  }
}

/**
 * Whether forge.yaml at the integration base adopted the correctness
 * contour. Three verdicts, never a boolean collapse:
 * - "adopted" — a manifest binding or a `correctness:` section parses (the
 *   gate itself binds through the full YAML loader in `sideFrom`, so a line
 *   regex misses quoted keys, flow style, and space-before-colon spellings
 *   the loader accepts — CX-130);
 * - "not-adopted" — forge.yaml is absent at base or parses without either
 *   declaration (legit bootstrap degrade);
 * - "unreadable" — the file exists but a git read or exec failed; absent ≠
 *   unreadable, a failure must never launder as "not adopted" (CX-131).
 */
async function baseAdoptedGate(
  io: WorkspaceIO,
  worktree: string,
  base: string,
): Promise<"adopted" | "not-adopted" | "unreadable"> {
  try {
    // Existence first: `ls-tree` answers 0/empty for a missing file on a
    // valid rev but non-zero on a bad rev / corrupt tree / spawn failure.
    // Boundary reads — session GIT_* / refs/replace must not redirect or
    // substitute the base document (CX-46..51).
    const ls = await gitEvidence(worktree, ["ls-tree", base, "--", "forge.yaml"]);
    if (ls.exitCode !== 0) return "unreadable";
    if (!ls.stdout.trim()) return "not-adopted";
    const shown = await gitEvidence(worktree, ["show", `${base}:forge.yaml`]);
    if (shown.exitCode !== 0) return "unreadable";
    let doc: unknown;
    try {
      doc = parseYaml(shown.stdout);
    } catch {
      // An unparseable base forge.yaml cannot prove the contour absent.
      return "adopted";
    }
    // Prototype parity with sideFrom's isPlainMap: anything that is not a
    // plain map (scalars, arrays, and tagged roots — !!set/!!omap/!!timestamp/
    // !!binary parse to Set/Map/Date/Uint8Array, all `typeof "object"`)
    // makes the base forge.yaml unreadable to the gate itself, so the
    // contour is armed, never "not adopted" (CX-132).
    const proto = doc === null || typeof doc !== "object" ? null : Object.getPrototypeOf(doc);
    if (doc === null || typeof doc !== "object" || (proto !== Object.prototype && proto !== null))
      return "adopted";
    const rec = doc as Record<string, unknown>;
    const bindings = rec["bindings"] as Record<string, unknown> | undefined;
    const bPaths = bindings?.["paths"] as Record<string, unknown> | undefined;
    const bCommands = bindings?.["commands"] as Record<string, unknown> | undefined;
    // Every judged binding row arms CORR-GATE-02 even without a manifest
    // contour — removing a bound checkRun/reviewsDir/rfcsDir/invariantsFile
    // is a weakening the gate refuses (CX-134).
    const bound =
      bPaths?.["correctnessManifest"] != null ||
      bPaths?.["oracleReviewsDir"] != null ||
      bPaths?.["invariantsFile"] != null ||
      bPaths?.["compassDocs"] != null ||
      bCommands?.["checkRun"] != null ||
      (rec["paths"] as Record<string, unknown> | undefined)?.["rfcsDir"] != null;
    // A declared `correctness:` or `policy:` section is a contour the gate
    // arms — `policy:` alone freezes hooks/workflows/pinned files, and a
    // malformed declaration refuses deny-by-default (CX-133).
    const declared = rec["correctness"] !== undefined || rec["policy"] !== undefined;
    return bound || declared ? "adopted" : "not-adopted";
  } catch {
    // An io.exec throw (spawn failure) is an unreadable read, not a verdict.
    return "unreadable";
  }
}

/**
 * RFC-0093: the whole-gate budget for verifierSpawn, read from the
 * integrating committed forge.yaml (`HEAD:forge.yaml` — the CX-33 committed
 * side the gate itself judges; the worktree copy is never consulted).
 * A declared in-range `correctness.gateTimeoutMs` wins; absent, unreadable,
 * or out-of-range values derive `max(600000, oracleTimeoutMs + 120000)` with
 * the oracle knob carrying its own CX-39/CX-48 normalization — the derived
 * budget can never sit below the per-oracle timeout the gate enforces inside.
 */
export async function integrateGateBudgetMs(worktree: string): Promise<number> {
  const derive = (oracleMs: number): number => Math.max(600_000, oracleMs + 120_000);
  try {
    const shown = await gitEvidence(worktree, ["show", "HEAD:forge.yaml"]);
    if (shown.exitCode !== 0) return derive(DEFAULT_ORACLE_TIMEOUT_MS);
    let doc: unknown;
    try {
      doc = parseYaml(shown.stdout);
    } catch {
      return derive(DEFAULT_ORACLE_TIMEOUT_MS);
    }
    if (doc === null || typeof doc !== "object") return derive(DEFAULT_ORACLE_TIMEOUT_MS);
    const section = ((doc as Record<string, unknown>)["correctness"] ?? {}) as Record<string, unknown>;
    if (section["gateTimeoutMs"] !== undefined) {
      const declared = parseGateTimeoutMs(section["gateTimeoutMs"]);
      // A declared-but-invalid value is the gate's own CORR-02 verdict — the
      // step derives rather than copying the defect into its kill budget.
      if (declared !== null) return declared;
    }
    const oracleMs = normalizeTimeoutMs(section["oracleTimeoutMs"], 1) ?? DEFAULT_ORACLE_TIMEOUT_MS;
    return derive(oracleMs);
  } catch {
    return derive(DEFAULT_ORACLE_TIMEOUT_MS);
  }
}

/**
 * RFC-0093: the last `forge.correctness.progress` line of the gate's stderr,
 * or null. Tail-parse only — oracle output could spoof the prefix, so the
 * line is diagnostic context for the refusal, never a verdict input.
 */
function lastProgressLine(stderr: string): { index: number; count: number; check: string } | null {
  const prefix = "forge.correctness.progress ";
  const lines = stderr.split("\n").filter((l) => l.startsWith(prefix));
  const last = lines[lines.length - 1];
  if (last === undefined) return null;
  try {
    const parsed = JSON.parse(last.slice(prefix.length)) as Record<string, unknown>;
    if (
      typeof parsed["index"] !== "number" ||
      typeof parsed["count"] !== "number" ||
      typeof parsed["check"] !== "string"
    )
      return null;
    return { index: parsed["index"], count: parsed["count"], check: parsed["check"] };
  } catch {
    return null;
  }
}

export async function runCorrectnessStep(
  io: WorkspaceIO,
  opts: {
    primary: string;
    worktree: string;
    base: string;
    acceptWeakening?: string;
    authorityCliPath?: string;
    /** RFC-0090: `correctness.gate --static` — no oracle execution, no bundle. */
    static?: boolean;
  },
): Promise<CorrectnessStepResult> {
  const authorityCli = opts.authorityCliPath;
  const resolution = authorityRootResolutionForSync(opts.primary);
  const authorityRoot = resolution.root;
  const bin = authorityCli ?? join(authorityRoot, "node_modules", ".bin", "forge");
  const notRun = (message: string, fixHint: string): CorrectnessStepResult => ({
    status: "not-run",
    bundlePath: null,
    acceptedWeakening: null,
    refusal: { message, fixHint },
  });
  if (authorityCli === undefined && !resolution.containmentProven) {
    return notRun(
      "business-territory discovery is uncertain (a forge.yaml on the path walk is unparseable or carries a malformed business declaration), so this checkout cannot prove it is its own authority — the correctness gate refuses rather than trusting a product-local binary",
      "repair the malformed forge.yaml business declaration or the enclosing control plane, then re-run; containment fail-closed per RFC-0045",
    );
  }
  if (!(await io.exists(bin))) {
    return notRun(
      `the primary install's forge binary is missing (${bin}) — the correctness gate cannot run`,
      `run pnpm install in ${authorityRoot}; the gate always runs from the authority-bearing root checkout`,
    );
  }
  const baseArgs = ["correctness.gate", "--base", opts.base, "--json"];
  const args = authorityCli === undefined ? baseArgs : [authorityCli, ...baseArgs];
  if (opts.acceptWeakening) args.push("--accept-weakening", opts.acceptWeakening);
  if (opts.static === true) args.push("--static");
  let result: {
    exitCode: number | null;
    stdout: string;
    stderr: string;
    timedOut?: boolean;
    signal?: string | null;
    durationMs?: number;
  };
  try {
    // The gate child runs on the allowlisted verifier env — io.exec merges
    // over process.env and could never remove a session NODE_OPTIONS/--require
    // preload or a PATH dir carrying a `git` shim that would fabricate the
    // gate's evidence reads (CX-52).
    const budgetMs = await integrateGateBudgetMs(opts.worktree);
    result = await verifierSpawn(authorityCli === undefined ? bin : process.execPath, args, {
      cwd: opts.worktree,
      timeoutMs: budgetMs,
    });
    if (result.exitCode === -1) {
      // RFC-0093: name the death honestly. A timeout kill is failureClass
      // timeout with budget/elapsed/load and the oracle in flight when the
      // gate emitted a progress line; a signal death without the timer is
      // failureClass killed. Neither may launder as "could not start" — that
      // class is reserved for a spawn that genuinely failed (FLOW-INT-18).
      const load1m = os.loadavg()[0].toFixed(2);
      if (result.timedOut === true) {
        const progress = lastProgressLine(result.stderr);
        const oracle = progress
          ? `; oracle in flight: ${progress.check} (${progress.index}/${progress.count})`
          : "; no oracle in flight (killed before the first oracle run or between runs)";
        return notRun(
          `correctness.gate exceeded its budget — failureClass timeout (budgetMs ${budgetMs}, elapsedMs ${result.durationMs ?? "unknown"}, loadAverage1m ${load1m}${oracle})`,
          "investigate the named oracle or the machine load, then re-run; the budget is correctness.gateTimeoutMs in forge.yaml (derived max(600000, oracleTimeoutMs + 120000) when undeclared)",
        );
      }
      if (result.signal) {
        return notRun(
          `correctness.gate was killed externally — failureClass killed (signal ${result.signal}, elapsedMs ${result.durationMs ?? "unknown"}, loadAverage1m ${load1m})`,
          "probe the machine for the killer (OOM, a foreign session, the operator), then re-run the integration",
        );
      }
      return notRun(
        `could not start ${bin}: ${result.stderr.trim() || "spawn failed"}`,
        "repair the primary install, then re-run",
      );
    }
  } catch (err) {
    return notRun(
      `could not start ${bin}: ${(err as Error).message}`,
      "repair the primary install, then re-run",
    );
  }
  const text = `${result.stdout}\n${result.stderr}`;
  const data = parseJson(result.stdout);
  // Bootstrap degrade only when the gate never ran: no JSON at all, a failing
  // exit, and a whole stderr line that is exactly the CLI's unknown-command
  // notice. Gate output echoes session-controlled text (exemption refs, check
  // names), so the phrase anywhere else must never switch the gate off.
  const unknownCommand =
    data === null &&
    result.exitCode !== 0 &&
    !result.stdout.includes("{") &&
    result.stderr
      .split("\n")
      .some((line) => /^\s*(?:✖\s*)?Unknown command: correctness\.gate\s*$/.test(line));
  const adopted = unknownCommand ? await baseAdoptedGate(io, opts.worktree, opts.base) : null;
  if (adopted === "adopted") {
    return notRun(
      "the primary install's forge does not know correctness.gate, but the base revision already adopted the correctness contour — a forge downgrade must not drop the gate",
      `restore an @warpgogol/forge with correctness.gate in ${opts.primary} (pnpm install), then re-run`,
    );
  }
  if (adopted === "unreadable") {
    return notRun(
      "the primary install's forge does not know correctness.gate and forge.yaml at the integration base could not be read — the contour's adoption cannot be proven absent, so the gate must not degrade",
      `fix the git read of ${opts.base}:forge.yaml (or restore an @warpgogol/forge with correctness.gate in ${opts.primary}), then re-run`,
    );
  }
  if (unknownCommand) {
    return {
      status: "not-run",
      bundlePath: null,
      acceptedWeakening: null,
      warning: {
        ruleId: "FLOW-INT-18",
        severity: "warning",
        message: `the primary install's forge predates correctness.gate (RFC-1580) — the correctness gate did not run for this integration`,
        fixHint: `upgrade @warpgogol/forge in ${opts.primary} (pnpm install after this integration lands) so later integrations are gated`,
      },
    };
  }
  if (data === null) {
    return notRun(
      `correctness.gate printed no JSON result (exit ${result.exitCode}): ${text.trim().split("\n").slice(-3).join(" | ")}`,
      "re-run the gate by hand from the session worktree to see its output",
    );
  }
  const bundlePath = data.bundlePath ? data.bundlePath : null;
  if (
    opts.static === true &&
    (data.diagnostics ?? []).some((d) => d.ruleId === "KERNEL-FLAG-01" && (d.message ?? "").includes("--static"))
  ) {
    return {
      status: "not-run",
      bundlePath: null,
      acceptedWeakening: null,
      staticUnsupported: true,
    };
  }
  if (result.exitCode !== 0 || data.status === "fail") {
    const errors = (data.violations ?? []).filter((v) => v.severity === "error");
    const detail = errors
      .slice(0, 8)
      .map((v) => `${v.rule} ${v.message}`)
      .join("; ");
    const mixed = errors.some((v) => /mixed-weakening/.test(v.message));
    return {
      status: "fail",
      bundlePath,
      acceptedWeakening: null,
      ...(data.violations !== undefined ? { violations: data.violations } : {}),
      ...parseShadow(data),
      refusal: {
        message: `correctness.gate refused the integration${mixed ? " (mixed-weakening)" : ""}: ${detail}${errors.length > 8 ? ` …and ${errors.length - 8} more` : ""}${bundlePath ? ` — bundle ${bundlePath}` : ""}`,
        fixHint:
          'fix the named entries/oracles; a weakening lands only in an isolated session via flow.integrate --accept-weakening "<reason>" (operator decision)',
      },
    };
  }
  return {
    status: data.status === "exempt" ? "exempt" : "pass",
    bundlePath,
    acceptedWeakening: data.acceptedWeakening ?? null,
    ...(data.violations !== undefined ? { violations: data.violations } : {}),
    ...parseShadow(data),
    ...(Array.isArray(data.admittedBranchRfcs) && data.admittedBranchRfcs.length > 0 ? { admittedBranchRfcs: data.admittedBranchRfcs } : {}),
  };
}

/** RFC-0102: pass the gate's shadow enforcement verdict through when present
 *  and well-formed — evidence output, never a verdict input. Returns a
 *  spreadable partial so call sites stay uniform. */
function parseShadow(data: GateJson): { shadowEnforce?: CorrectnessStepResult["shadowEnforce"] } {
  const s = data.shadowEnforce;
  if (s === null || typeof s !== "object") return {};
  if (s.verdict !== "pass" && s.verdict !== "refuse") return {};
  const refusing = Array.isArray(s.refusingViolations)
    ? s.refusingViolations
        .filter((v) => v !== null && typeof v === "object" && typeof v.rule === "string" && typeof v.message === "string")
        .map((v) => ({ rule: v.rule as string, message: v.message as string }))
    : [];
  return {
    shadowEnforce: {
      scope: typeof s.scope === "string" ? s.scope : "full",
      verdict: s.verdict,
      refusingViolations: refusing,
    },
  };
}

export const CORRECTNESS_WEAKENING_TRAILER = "X-Correctness-Weakening";
