/*
<MODULE_CONTRACT>
<purpose>RFC-0101: the correctness contour's observational value measurement
— pure projections over the cwd product's correctness substrate (gate
bundles, integration journal, git history, friction records). Read-only by
construction: no write path touches the substrate it measures.</purpose>
<non-goals>
  <item>No capture, no producers, no verdict influence — measurement only.</item>
  <item>No causal claims, no significance statistics (RFC-0063 doctrine).</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0101: episode detection, classification, and the closed metric catalog projections</item>
</CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  CORRECTNESS_VALUE_REPORT_SCHEMA,
  EPISODE_CLASSIFICATION_DESCRIPTIONS,
  type CorrectnessValueReport,
  type EpisodeClassification,
  type FailureEpisode,
  type ValueFidelity,
} from "./value-report-schema.ts";

/** One parsed correctness bundle, with the run time parsed from the filename
 *  (the RFC-1532 `<branch>-<YYYYMMDDTHHMMSS>-<pid>` shape) — never a
 *  lexicographic filename sort, which interleaves sessions. Exported for the
 *  episode-algorithm probes. */
export interface BundleRecord {
  file: string;
  runMs: number;
  lowFidelityOrdering: boolean;
  head: string | null;
  mode: string | null;
  entries: Array<{
    id: string;
    covered: boolean;
    coveredReason?: string;
    oracles: Array<{
      check: string;
      exitCode: number | null;
      timedOut?: boolean;
      outcome?: string;
      covers: boolean;
    }>;
  }>;
  weakenings: Array<{ kind: string; verifierTrailer?: boolean }>;
  shadow?: { verdict: string };
  cost?: { oracleRuns?: number; oracleReferences?: number; elapsedMs?: number };
  violations: Array<{ rule: string; severity: string }>;
}

/** Parse the run timestamp out of a bundle filename — the RFC-1532 shape
 *  embeds `YYYYMMDDTHHMMSS` before the pid. Returns null when absent; the
 *  caller then falls back to the head commit time and labels the ordering
 *  lower-fidelity. */
function parseRunMs(filename: string): number | null {
  const m = /(\d{8})T(\d{6})/.exec(filename);
  if (!m) return null;
  const iso = `${m[1]!.slice(0, 4)}-${m[1]!.slice(4, 6)}-${m[1]!.slice(6, 8)}T${m[2]!.slice(0, 2)}:${m[2]!.slice(2, 4)}:${m[2]!.slice(4, 6)}Z`;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function readBundles(root: string, gateReportsDir: string): {
  bundles: BundleRecord[];
  unparseable: number;
  lowFidelityOrdering: number;
} {
  const bundles: BundleRecord[] = [];
  let unparseable = 0;
  let lowFidelityOrdering = 0;
  if (!existsSync(gateReportsDir)) return { bundles, unparseable, lowFidelityOrdering };
  for (const file of readdirSync(gateReportsDir).filter((f) => f.endsWith(".json"))) {
    const full = path.join(gateReportsDir, file);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(full, "utf8"));
    } catch {
      unparseable += 1;
      continue;
    }
    if (raw === null || typeof raw !== "object") {
      unparseable += 1;
      continue;
    }
    const b = raw as Record<string, unknown>;
    const runMs = parseRunMs(file);
    if (runMs === null) lowFidelityOrdering += 1;
    const entries = Array.isArray(b.entries) ? b.entries : [];
    // RFC-0101: a bundle whose filename carries no parseable timestamp falls
    // back to the head committer time and is labeled lower-fidelity in
    // coverage metadata.
    const head = typeof b.head === "string" ? b.head : null;
    const effectiveMs = runMs ?? (head !== null ? commitTime(root, head) : 0);
    bundles.push({
      file,
      runMs: effectiveMs,
      lowFidelityOrdering: runMs === null,
      head,
      mode: typeof b.mode === "string" ? b.mode : null,
      entries: entries.map((e) => {
        const entry = e as Record<string, unknown>;
        const oracles = Array.isArray(entry.oracles) ? entry.oracles : [];
        return {
          id: typeof entry.id === "string" ? entry.id : "?",
          covered: entry.covered === true,
          coveredReason: typeof entry.coveredReason === "string" ? entry.coveredReason : undefined,
          oracles: oracles.map((o) => {
            const oracle = o as Record<string, unknown>;
            return {
              check: typeof oracle.check === "string" ? oracle.check : "?",
              exitCode: typeof oracle.exitCode === "number" ? oracle.exitCode : null,
              timedOut: oracle.timedOut === true,
              outcome: typeof oracle.outcome === "string" ? oracle.outcome : undefined,
              covers: oracle.covers === true,
            };
          }),
        };
      }),
      weakenings: (Array.isArray(b.weakenings) ? b.weakenings : []).map((w) => {
        const weakening = w as Record<string, unknown>;
        return {
          kind: typeof weakening.kind === "string" ? weakening.kind : "?",
          verifierTrailer: weakening.verifierTrailer === true ? true : weakening.verifierTrailer === false ? false : undefined,
        };
      }),
      shadow:
        b.shadowEnforce !== null && typeof b.shadowEnforce === "object"
          ? { verdict: String((b.shadowEnforce as Record<string, unknown>).verdict ?? "?") }
          : undefined,
      cost:
        b.cost !== null && typeof b.cost === "object"
          ? (b.cost as { oracleRuns?: number; oracleReferences?: number; elapsedMs?: number })
          : undefined,
      violations: (Array.isArray(b.violations) ? b.violations : []).map((v) => {
        const violation = v as Record<string, unknown>;
        return {
          rule: typeof violation.rule === "string" ? violation.rule : "?",
          severity: typeof violation.severity === "string" ? violation.severity : "?",
        };
      }),
    });
  }
  bundles.sort((a, b2) => a.runMs - b2.runMs);
  return { bundles, unparseable, lowFidelityOrdering };
}

/** The outcome of one oracle reference in one bundle — post-RFC-0100 bundles
 *  carry `outcome` directly; pre-capture bundles derive it from
 *  exitCode/timedOut. Null means the reference never executed. */
function oracleOutcome(o: { exitCode: number | null; timedOut?: boolean; outcome?: string }): string | null {
  if (o.outcome !== undefined) return o.outcome;
  if (o.exitCode === null && !o.timedOut) return null;
  if (o.timedOut) return "timeout";
  return o.exitCode === 0 ? "pass" : "fail";
}

function git(root: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8" });
  } catch {
    return null;
  }
}

/** The symmetric difference between two bundle heads — what changed between
 *  the two judged states regardless of ancestry (the normative window-delta
 *  definition; the closing green run may come from a different session). */
function threeDot(root: string, a: string, b: string): string[] {
  const out = git(root, ["rev-list", `${a}...${b}`]);
  return out === null ? [] : out.split("\n").filter(Boolean);
}

function commitFiles(root: string, sha: string): string[] {
  const out = git(root, ["show", "--name-only", "--format=", sha]);
  return out === null ? [] : out.split("\n").filter(Boolean);
}

function commitTime(root: string, sha: string): number {
  const out = git(root, ["show", "-s", "--format=%ct", sha]);
  const t = Number.parseInt((out ?? "").trim(), 10);
  return Number.isFinite(t) ? t * 1000 : 0;
}

/**
 * The normative episode algorithm (RFC-0101): per distinct check file, a
 * maximal run of consecutive bundles whose outcome is not pass; the episode
 * ends at the first subsequent passing bundle, or is unresolved. The window
 * delta unions the three-dot symmetric differences of consecutive bundle
 * heads spanning the episode, partitioned into oracle surface (the check
 * file, the manifest, declared support files) and implementation surface.
 */
export function detectEpisodes(
  root: string,
  bundles: BundleRecord[],
  oracleSurface: (rel: string) => boolean,
): FailureEpisode[] {
  const episodes: FailureEpisode[] = [];
  const checks = new Set<string>();
  for (const b of bundles)
    for (const e of b.entries) for (const o of e.oracles) checks.add(o.check);
  for (const check of [...checks].sort()) {
    let i = 0;
    while (i < bundles.length) {
      const failing = (b: BundleRecord) =>
        b.entries.some((e) =>
          e.oracles.some((o) => o.check === check && oracleOutcome(o) !== null && oracleOutcome(o) !== "pass"),
        );
      const passing = (b: BundleRecord) =>
        b.entries.some((e) => e.oracles.some((o) => o.check === check && oracleOutcome(o) === "pass"));
      if (!failing(bundles[i]!)) {
        i += 1;
        continue;
      }
      const start = i;
      let end: number | null = null;
      for (let j = start + 1; j < bundles.length; j++) {
        if (passing(bundles[j]!)) {
          end = j;
          break;
        }
      }
      const heads = bundles.slice(start, end ?? bundles.length).map((b) => b.head);
      const lastHead = end !== null ? bundles[end]!.head : null;
      const windowHeads = [...heads, ...(lastHead !== null ? [lastHead] : [])].filter(
        (h): h is string => h !== null,
      );
      const commits = new Set<string>();
      for (let k = 0; k + 1 < windowHeads.length; k++)
        for (const c of threeDot(root, windowHeads[k]!, windowHeads[k + 1]!)) commits.add(c);
      let oracleSurfaceTouched = false;
      let implementationSurfaceTouched = false;
      for (const c of commits)
        for (const f of commitFiles(root, c)) {
          if (oracleSurface(f)) oracleSurfaceTouched = true;
          else implementationSurfaceTouched = true;
        }
      const refsFailing = bundles
        .slice(start, end ?? bundles.length)
        .reduce(
          (acc, b) =>
            acc + b.entries.reduce((a, e) => a + e.oracles.filter((o) => o.check === check && oracleOutcome(o) !== null && oracleOutcome(o) !== "pass").length, 0),
          0,
        );
      let classification: EpisodeClassification;
      let fidelity: ValueFidelity;
      const inWindow = bundles.slice(start, end ?? bundles.length);
      const hasOutputEvidence = inWindow.some((b) =>
        b.entries.some((e) => e.oracles.some((o) => o.check === check && o.outcome !== undefined)),
      );
      if (end === null) {
        classification = "unresolved";
        fidelity = hasOutputEvidence ? "derived" : "derived-weak";
      } else if (commits.size === 0) {
        classification = "environmental-or-flake";
        fidelity = hasOutputEvidence ? "derived" : "derived-weak";
      } else if (oracleSurfaceTouched && implementationSurfaceTouched) {
        classification = "confounded";
        fidelity = hasOutputEvidence ? "derived" : "derived-weak";
      } else if (oracleSurfaceTouched) {
        classification = "oracle-repair";
        fidelity = hasOutputEvidence ? "derived" : "derived-weak";
      } else {
        classification = "genuine-catch";
        fidelity = hasOutputEvidence ? "derived" : "derived-weak";
      }
      episodes.push({
        check,
        firstFailingHead: bundles[start]!.head ?? "unknown",
        firstPassingHead: end !== null ? bundles[end]!.head : null,
        bundlesInEpisode: (end ?? bundles.length) - start,
        oracleReferencesFailing: refsFailing,
        classification,
        fidelity,
        windowCommitCount: commits.size,
        oracleSurfaceTouched,
        implementationSurfaceTouched,
      });
      i = end !== null ? end + 1 : bundles.length;
    }
  }
  return episodes;
}

export interface ValueReportInput {
  root: string;
  product: string;
  window?: { from: string; to: string };
}

/** Compute the report — a pure projection over the substrate. */
export function computeValueReport(input: ValueReportInput): CorrectnessValueReport {
  const root = input.root;
  const gateReportsDir = path.join(root, ".git", "forge", "gate-reports");
  const { bundles, unparseable, lowFidelityOrdering } = readBundles(root, gateReportsDir);
  const inWindow =
    input.window === undefined
      ? bundles
      : bundles.filter((b) => {
          const day = new Date(b.runMs).toISOString().slice(0, 10);
          return day >= input.window!.from && day <= input.window!.to;
        });

  // The oracle surface predicate: the failing check file itself, the
  // manifest, and declared support files. The oracle-reviews directory is
  // deliberately NOT oracle surface — committing a ceremony record there is
  // the verifier ceremony itself, not an oracle edit; counting it would
  // misclassify every genuine catch whose window contains a ceremony commit.
  const manifestRel = readManifestPath(root);
  const oracleSurface = (rel: string): boolean =>
    (manifestRel !== null && rel === manifestRel) ||
    rel === "docs/correctness.yaml" ||
    rel.endsWith(".oracle.ts") ||
    /(^|\/)(correctness|oracle)[^/]*\.test\.ts$/.test(rel);

  const runs = inWindow.reduce(
    (acc, b) => acc + (b.cost?.oracleRuns ?? b.entries.reduce((a, e) => a + e.oracles.filter((o) => oracleOutcome(o) !== null).length, 0)),
    0,
  );
  const refs = inWindow.reduce(
    (acc, b) => acc + (b.cost?.oracleReferences ?? b.entries.reduce((a, e) => a + e.oracles.length, 0)),
    0,
  );
  const gateSeconds = inWindow.reduce((acc, b) => acc + (b.cost?.elapsedMs ?? 0), 0) / 1000;

  const episodes = detectEpisodes(root, inWindow, oracleSurface);
  const classifications: Record<EpisodeClassification, number> = {
    "genuine-catch": 0,
    "oracle-repair": 0,
    "environmental-or-flake": 0,
    confounded: 0,
    unresolved: 0,
  };
  for (const e of episodes) classifications[e.classification] += 1;

  // Ceremony: committed oracle-review records and verifier-trailer commits.
  const reviewsDir = path.join(root, "docs", "correctness", "reviews");
  const oracleReviewRecords = existsSync(reviewsDir)
    ? readdirSync(reviewsDir).filter((f) => f.endsWith(".yaml")).length
    : 0;
  const trailerOut = git(root, ["log", "--format=%H", "--grep=X-Expectation-Origin: independent-verifier", "-n", "500"]);
  const verifierTrailerCommits = trailerOut === null ? 0 : trailerOut.split("\n").filter(Boolean).length;

  const weakeningShape: Record<string, { count: number; withVerifierTrailer: number; withoutVerifierTrailer: number }> = {};
  for (const b of inWindow)
    for (const w of b.weakenings) {
      const slot = (weakeningShape[w.kind] ??= { count: 0, withVerifierTrailer: 0, withoutVerifierTrailer: 0 });
      slot.count += 1;
      if (w.verifierTrailer === true) slot.withVerifierTrailer += 1;
      else slot.withoutVerifierTrailer += 1;
    }

  // Coverage honesty: entries whose oracles never executed in the window.
  const latest = inWindow.at(-1);
  const checkRunNull = latest !== undefined && latest.entries.length > 0 && latest.entries.every((e) => e.oracles.every((o) => oracleOutcome(o) === null));
  const neverExecuted = latest !== undefined ? latest.entries.filter((e) => e.oracles.every((o) => oracleOutcome(o) === null)).length : 0;
  const coveredReasons: Record<string, number> = {};
  for (const b of inWindow)
    for (const e of b.entries)
      if (e.coveredReason !== undefined) coveredReasons[e.coveredReason] = (coveredReasons[e.coveredReason] ?? 0) + 1;

  const warnFailures = inWindow.reduce(
    (acc, b) =>
      acc +
      b.entries.reduce(
        (a, e) => a + e.oracles.filter((o) => oracleOutcome(o) !== null && oracleOutcome(o) !== "pass").length,
        0,
      ),
    0,
  );

  // Shadow enforcement (post-RFC-0102 bundles).
  const withShadow = inWindow.filter((b) => b.shadow !== undefined);
  const shadowRefusals = withShadow.filter((b) => b.shadow?.verdict === "refuse").length;

  // Escape proxy: the cwd product's own friction records in the window whose
  // artifacts intersect manifest-anchored files — explicitly a proxy.
  const frictionsDir = path.join(root, "docs", "frictions");
  let frictionInWindow = 0;
  let frictionIntersecting = 0;
  if (existsSync(frictionsDir)) {
    for (const f of readdirSync(frictionsDir).filter((x) => x.endsWith(".yaml"))) {
      const full = path.join(frictionsDir, f);
      let text: string;
      try {
        text = readFileSync(full, "utf8");
      } catch {
        continue;
      }
      const created = /created:\s*'?(\d{4}-\d{2}-\d{2})/.exec(text)?.[1];
      if (created === undefined) continue;
      if (input.window !== undefined && (created < input.window.from || created > input.window.to)) continue;
      frictionInWindow += 1;
      if (/apps\/|packages\/|src\/|test\//.test(text)) frictionIntersecting += 1;
    }
  }

  const hasBundles = inWindow.length > 0;
  const hasOutcomeDetail = inWindow.some((b) =>
    b.entries.some((e) => e.oracles.some((o) => o.outcome !== undefined)),
  );
  const episodeFidelity: ValueFidelity = hasOutcomeDetail ? "derived" : "derived-weak";
  const window = input.window ?? {
    from: hasBundles ? new Date(inWindow[0]!.runMs).toISOString().slice(0, 10) : "none",
    to: hasBundles ? new Date(inWindow.at(-1)!.runMs).toISOString().slice(0, 10) : "none",
  };

  return {
    schema: CORRECTNESS_VALUE_REPORT_SCHEMA,
    product: input.product,
    window,
    coverage: {
      bundlesRead: inWindow.length,
      bundlesUnparseable: unparseable,
      bundlesWithOutcomeDetail: inWindow.filter((b) =>
        b.entries.some((e) => e.oracles.some((o) => o.outcome !== undefined)),
      ).length,
      bundlesWithShadow: withShadow.length,
      journalPresent: existsSync(path.join(root, ".git", "forge", "journal.jsonl")),
      lowFidelityOrdering,
    },
    metrics: {
      ...(hasBundles
        ? {
            "oracle-execution-volume": {
              fidelity: "derived" as ValueFidelity,
              value: { oracleRuns: runs, oracleReferences: refs, dedupeRatio: refs > 0 ? runs / refs : 0 },
            },
            "failure-episodes": { fidelity: episodeFidelity, value: episodes },
            "catch-chain-classification": { fidelity: episodeFidelity, value: classifications },
            "ceremony-cost": {
              fidelity: "derived" as ValueFidelity,
              value: { oracleReviewRecords, verifierTrailerCommits, gateSeconds },
            },
            "weakening-shape": { fidelity: "derived" as ValueFidelity, value: weakeningShape },
            "coverage-honesty": {
              fidelity: "derived" as ValueFidelity,
              value: { entriesNeverExecuted: neverExecuted, checkRunNull, coveredReasons },
            },
            "warn-invisibility": {
              fidelity: "derived" as ValueFidelity,
              value: { failuresWithoutRefusal: warnFailures },
            },
            ...(withShadow.length > 0
              ? {
                  "shadow-enforcement": {
                    fidelity: "derived" as ValueFidelity,
                    value: {
                      bundlesWithShadow: withShadow.length,
                      shadowRefusals,
                      shadowRefusalRate: withShadow.length > 0 ? shadowRefusals / withShadow.length : 0,
                    },
                  },
                }
              : {}),
            ...(frictionInWindow > 0
              ? {
                  "escape-proxy": {
                    fidelity: "derived-weak" as ValueFidelity,
                    value: { frictionRecordsInWindow: frictionInWindow, intersectingAnchoredFiles: frictionIntersecting },
                  },
                }
              : {}),
          }
        : {}),
    },
  };
}

/** Read the manifest binding from forge.yaml — best-effort; the projection
 *  is read-only and a missing binding degrades to the canonical default. */
function readManifestPath(root: string): string | null {
  try {
    const text = readFileSync(path.join(root, "forge.yaml"), "utf8");
    const m = /correctnessManifest:\s*([^\s#]+)/.exec(text);
    return m?.[1] === undefined || m[1] === "null" ? null : m[1]!;
  } catch {
    return null;
  }
}

export { EPISODE_CLASSIFICATION_DESCRIPTIONS };
