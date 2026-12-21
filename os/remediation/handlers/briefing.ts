/*
<MODULE_CONTRACT>
<purpose>RFC-0087 remediation.briefing — read-only preview and immutable briefing/measurement projections.</purpose>
<non-goals><item>Canonical event records are append-only; briefing never edits them.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial briefing handler.</item></CHANGE_SUMMARY>
*/

import { join } from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import type { ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../../../src/types.ts";
import { resolveIo } from "../../../src/utils/io.ts";
import { deriveRemediationProposals } from "../derive.ts";
import { remediationMeasurementSchema } from "../schemas.ts";
import { appendRemediationEvent, loadRemediationEvents, sha256Text, withRemediationWriteLock } from "../store.ts";
import { deriveProposalStates, deriveRemediationState } from "../state.ts";
import { analyzeReviewFindingsV2, REVIEW_FINDINGS_V2_SCHEMA } from "../../rfc/review-findings-schema.ts";
import { runRemediationFleetBriefing } from "./fleet.ts";
import { remediationWindowsRefusal } from "../windows.ts";
import type { PlatformRefusal } from "../../../src/platform/platform.ts";

export interface RemediationBriefingResult {
  command: "remediation.briefing";
  status: "pass" | "fail";
  artifacts: string[];
  counts: Record<string, number>;
  diagnostics: Array<{ rule: string; message: string; fixHint?: string }>;
  proposals?: unknown[];
  error?: PlatformRefusal;
}

function safeStamp(date: Date): string {
  return date.toISOString().replace(/:/g, "-").replace(/\./, "-");
}

function fail(command: "remediation.briefing", diagnostics: Array<{ rule: string; message: string }>): ForgeCommandResult<RemediationBriefingResult> {
  return { data: { command, status: "fail", artifacts: [], counts: {}, diagnostics }, exitCode: 1, summary: diagnostics[0]?.message ?? "remediation.briefing failed" };
}

export async function runRemediationBriefing(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<RemediationBriefingResult>> {
  if (process.platform === "win32") { const refusal = remediationWindowsRefusal("remediation.briefing"); return { data: { command: "remediation.briefing", status: "fail", artifacts: [], counts: {}, diagnostics: [{ rule: refusal.error.id, message: refusal.message }], error: refusal.error }, exitCode: 1, summary: refusal.message }; }
  if (typeof input.flags["fleet-root"] === "string") return runRemediationFleetBriefing(input, context);
  const io = resolveIo(context.io);
  const write = input.flags["write"] === true;
  const execute = async () => {
    const stored = await loadRemediationEvents(context.workspaceRoot, io);
    if (stored.malformed.length > 0) return fail("remediation.briefing", stored.malformed.map((message) => ({ rule: "REM-STORE-01", message })));
    const derived = deriveRemediationProposals(stored.events);
    if (derived.errors.length > 0) return fail("remediation.briefing", derived.errors.map((message) => ({ rule: "REM-BRIEF-01", message })));
    const artifacts: string[] = [];
    const now = new Date();
    const proposalsJson = derived.proposals.map((p) => ({ ...p.proposal, proposalDigest: p.digest, score: p.score, rankingInputs: p.rankingInputs, lifecycle: p.lifecycle, selectionValid: p.selectionValid }));
    if (write) {
      const prior = deriveProposalStates(stored.events);
      for (const p of derived.proposals) {
        const prev = prior.get(p.proposal.proposalId);
        const redeferralRefresh = p.lifecycle === "reopened" && prev?.status === "closed";
        if (prev?.digest === p.digest && !redeferralRefresh) continue;
        const type = prev === undefined ? "proposal-opened" : "proposal-refreshed";
        const written = await appendRemediationEvent(context.workspaceRoot, type, "command:remediation.briefing", {
          proposalId: p.proposal.proposalId,
          proposalDigest: p.digest,
          proposal: p.proposal,
        }, io, now);
        artifacts.push(written.path);
      }
      const base = `briefing-${safeStamp(now)}`;
      const briefing = {
        schema: "forge/remediation-briefing@1",
        generatedAt: now.toISOString(),
        inputEvents: stored.events.map((e) => ({ path: e.path, sha256: e.sha256 })),
        rankingFormula: "score = impactPoints + urgencyPoints + recurrencePoints + constitutionalPoints - effortPoints",
        proposals: proposalsJson,
      };
      const jsonRel = `docs/remediation/briefings/${base}.json`;
      const mdRel = `docs/remediation/briefings/${base}.md`;
      await io.mkdir(join(context.workspaceRoot, "docs/remediation/briefings"));
      await io.writeFileExclusive(join(context.workspaceRoot, jsonRel), `${JSON.stringify(briefing, null, 2)}\n`);
      const lines = ["# Remediation briefing", "", `Generated: ${now.toISOString()}`, "", "| proposal | risk | score | findings | root cause |", "|---|---|---:|---:|---|"];
      for (const p of derived.proposals) lines.push(`| ${p.proposal.proposalId} | ${p.proposal.riskTier} | ${p.score} | ${p.proposal.findingIds.length} | ${p.proposal.rootCauseHypothesis.replaceAll("|", "\\|")} |`);
      await io.writeFileExclusive(join(context.workspaceRoot, mdRel), `${lines.join("\n")}\n`);
      artifacts.push(jsonRel, mdRel);
      const state = deriveRemediationState(stored.events);
      const reportTargets = new Map<string, string>();
      const reportReviewerModels = new Map<string, string | null>();
      const roundRows: Array<{ target: string; reportPath: string; seriousCount: number; deferredCount: number; observationOnly: boolean }> = [];
      let deferredTotal = 0;
      let deferredExactlyCaptured = 0;
      let measurementInputUncommitted = false;
      const reportPaths = new Set(stored.events.map((e) => typeof e.event.payload["reportPath"] === "string" ? e.event.payload["reportPath"] as string : "").filter(Boolean));
      const committedReviews = await io.exec("git", ["ls-tree", "-r", "--name-only", "HEAD", "docs/reviews/code"], { cwd: context.workspaceRoot, timeoutMs: 10000 });
      if (committedReviews.exitCode === 0) {
        for (const path of committedReviews.stdout.split("\n").filter((line) => line.endsWith(".md"))) reportPaths.add(path);
      }
      for (const reportPath of reportPaths) {
        try {
          const committed = await io.exec("git", ["show", `HEAD:${reportPath}`], { cwd: context.workspaceRoot, timeoutMs: 10000 });
          if (committed.exitCode !== 0) {
            measurementInputUncommitted = true;
            continue;
          }
          const content = committed.stdout;
          const frontmatter = content.match(/^---\n([\s\S]*?)\n---/);
          const parsedFm: unknown = frontmatter ? parseYaml(frontmatter[1]!) : null;
          const fm = parsedFm !== null && typeof parsedFm === "object" && !Array.isArray(parsedFm) ? parsedFm as Record<string, unknown> : {};
          const target = typeof fm["rfcId"] === "string" ? fm["rfcId"] : typeof fm["adrId"] === "string" ? fm["adrId"] : reportPath;
          reportTargets.set(reportPath, target);
          const reviewer = fm["reviewer"];
          const reviewerModel = reviewer !== null && typeof reviewer === "object" && !Array.isArray(reviewer) && typeof (reviewer as Record<string, unknown>)["model"] === "string"
            ? (reviewer as Record<string, unknown>)["model"] as string
            : null;
          reportReviewerModels.set(reportPath, reviewerModel);
          if (fm["findingsSchema"] === REVIEW_FINDINGS_V2_SCHEMA) {
            const analysis = analyzeReviewFindingsV2(fm["observations"]);
            const reportSha256 = sha256Text(content);
            const deferred = analysis.deferredObservations;
            deferredTotal += deferred.length;
            deferredExactlyCaptured += deferred.filter((entry) => stored.events.some((event) =>
              event.event.eventType.startsWith("finding-") &&
              event.event.payload["reportSha256"] === reportSha256 &&
              event.event.payload["findingId"] === entry.findingId &&
              (event.event.payload["toStatus"] ?? event.event.payload["status"]) === "deferred",
            )).length;
            roundRows.push({
              target,
              reportPath,
              seriousCount: analysis.entries.filter((entry) => entry.severity !== "observation").length,
              deferredCount: deferred.length,
              observationOnly: analysis.entries.length > 0 && analysis.entries.every((entry) => entry.severity === "observation" && entry.status === "deferred"),
            });
          }
        } catch { reportTargets.set(reportPath, reportPath); reportReviewerModels.set(reportPath, null); }
      }
      const rounds = new Map<string, number>();
      const roundTimes = new Map<string, number[]>();
      for (const [reportPath, target] of reportTargets) {
        rounds.set(target, (rounds.get(target) ?? 0) + 1);
        const m = /review-(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-/.exec(reportPath);
        if (m) {
          const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
          roundTimes.set(target, [...(roundTimes.get(target) ?? []), t]);
        }
      }
      const wallClock = Object.fromEntries([...new Set(reportTargets.values())].sort().map((target) => {
        const times = roundTimes.get(target) ?? [];
        return [target, times.length < 2 ? null : (Math.max(...times) - Math.min(...times)) / 3_600_000];
      }));
      const captureEvents = stored.events.filter((e) => ["finding-captured", "finding-reconfirmed", "finding-reconciled"].includes(e.event.eventType));
      const reopenedCount = stored.events.filter((e) => e.event.eventType === "proposal-reopened").length;
      const terminalCount = stored.events.filter((e) => e.event.eventType === "proposal-closed" || e.event.eventType === "proposal-reopened").length;
      const openDeferred = [...state.findings.values()].filter((f) => f.status === "deferred").length;
      const deferredFindingIds = new Set([...state.findings.values()].filter((f) => f.status === "deferred").map((f) => f.findingId));
      const captureTimes = stored.events.filter((e) => e.event.eventType === "finding-captured" && deferredFindingIds.has(String(e.event.payload["findingId"] ?? ""))).map((e) => Date.parse(e.event.occurredAt)).filter(Number.isFinite);
      const byFinding = new Map<string, typeof stored.events>();
      for (const event of stored.events) {
        const findingId = typeof event.event.payload["findingId"] === "string" ? event.event.payload["findingId"] as string : undefined;
        if (findingId) byFinding.set(findingId, [...(byFinding.get(findingId) ?? []), event]);
      }
      const falseDeferralFindingIds = new Set([...byFinding.entries()].filter(([, events]) =>
        events.some((e) => e.event.payload["severity"] === "observation" && (e.event.payload["toStatus"] ?? e.event.payload["status"]) === "deferred") &&
        events.some((e) => e.event.eventType === "finding-reconciled" && e.event.payload["toStatus"] === "open" && e.event.payload["severity"] !== "observation"),
      ).map(([findingId]) => findingId));
      const falseDeferralCount = falseDeferralFindingIds.size;
      const deferralAttribution = new Map<string, { reviewerModel: string | null; deferred: number; falseDeferrals: number }>();
      for (const event of stored.events.filter((e) => e.event.eventType === "finding-captured")) {
        const reportPath = typeof event.event.payload["reportPath"] === "string" ? event.event.payload["reportPath"] as string : "";
        const findingId = typeof event.event.payload["findingId"] === "string" ? event.event.payload["findingId"] as string : "";
        const reviewerModel = reportReviewerModels.get(reportPath) ?? null;
        const key = reviewerModel ?? "<unproven>";
        const row = deferralAttribution.get(key) ?? { reviewerModel, deferred: 0, falseDeferrals: 0 };
        row.deferred += 1;
        if (falseDeferralFindingIds.has(findingId)) row.falseDeferrals += 1;
        deferralAttribution.set(key, row);
      }
      const falseDeferralRatesByReviewerModel = [...deferralAttribution.values()]
        .sort((a, b) => String(a.reviewerModel).localeCompare(String(b.reviewerModel)))
        .map((row) => ({ ...row, rate: row.deferred === 0 ? null : row.falseDeferrals / row.deferred }));
      const measurement = {
        schema: "forge/remediation-measurement@1",
        generatedAt: now.toISOString(),
        reviewRounds: Object.fromEntries([...rounds.entries()].sort()),
        reviewRoundWallClockHours: wallClock,
        observationOnlyRounds: roundRows.filter((r) => r.observationOnly).length,
        rounds: roundRows.sort((a, b) => a.reportPath.localeCompare(b.reportPath)),
        seriousDeferredCounts: {
          serious: captureEvents.filter((e) => e.event.payload["severity"] !== "observation").length,
          deferred: captureEvents.filter((e) => (e.event.payload["toStatus"] ?? e.event.payload["status"]) === "deferred").length,
          openDeferred,
        },
        backlogAgeHours: openDeferred === 0 || captureTimes.length === 0 ? null : Math.max(0, (now.getTime() - Math.min(...captureTimes)) / 3_600_000),
        captureCompleteness: measurementInputUncommitted || deferredTotal === 0 ? null : deferredExactlyCaptured / deferredTotal,
        proposalReopenRate: terminalCount === 0 ? null : reopenedCount / terminalCount,
        falseDeferralCount,
        falseDeferralRatesByReviewerModel,
        inputEventDigests: stored.events.map((e) => ({ path: e.path, sha256: e.sha256 })),
      };
      const parsedMeasurement = remediationMeasurementSchema.safeParse(measurement);
      if (!parsedMeasurement.success) throw new Error(`internal measurement contract violation: ${parsedMeasurement.error.issues[0]?.message ?? "schema-invalid measurement"}`);
      const measurementRel = `docs/remediation/measurements/measurement-${safeStamp(now)}.yaml`;
      await io.mkdir(join(context.workspaceRoot, "docs/remediation/measurements"));
      await io.writeFileExclusive(join(context.workspaceRoot, measurementRel), stringifyYaml(parsedMeasurement.data));
      artifacts.push(measurementRel);
    }
    const data: RemediationBriefingResult = {
      command: "remediation.briefing",
      status: "pass",
      artifacts,
      counts: { proposals: derived.proposals.length, artifacts: artifacts.length, inputEvents: stored.events.length },
      diagnostics: [],
      proposals: proposalsJson,
    };
    return { data, exitCode: 0, summary: `remediation.briefing: ${derived.proposals.length} proposal(s)` };
  };
  try {
    return write ? await withRemediationWriteLock(context.workspaceRoot, io, execute) : await execute();
  } catch (error) {
    return fail("remediation.briefing", [{ rule: "REM-BRIEF-02", message: (error as Error).message }]);
  }
}
