/*
<MODULE_CONTRACT>
<purpose>RFC-0087 remediation.close — evidence-bound closure/reopening and execution linkage.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial close handler.</item></CHANGE_SUMMARY>
*/

import { join } from "node:path";

import { parse as parseYaml } from "yaml";

import type { ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../../../src/types.ts";
import { resolveIo } from "../../../src/utils/io.ts";
import { deriveRemediationProposals } from "../derive.ts";
import { executionLockFresh, readExecutionLock, releaseExecutionLockIfMatches } from "../execution-lock.ts";
import { appendRemediationEvent, loadRemediationEvents, sha256Text, withRemediationWriteLock } from "../store.ts";
import { deriveProposalStates } from "../state.ts";
import { implementationSurface, provenReviewDispatchReceiptBlob, reviewDispatchReceiptSurface, reviewEvidenceSurface, validReviewDispatchReceipt } from "../../rfc/implementation-surface.ts";
import { persistedReviewContractFailures, type CommittedReview } from "../../rfc/handlers/implement-stamp-deviations.ts";
import { analyzeReviewFindingsV2 } from "../../rfc/review-findings-schema.ts";
import { remediationWindowsRefusal } from "../windows.ts";
import type { PlatformRefusal } from "../../../src/platform/platform.ts";

export interface RemediationCloseResult { command: "remediation.close"; status: "pass" | "fail"; artifacts: string[]; counts: Record<string, number>; diagnostics: Array<{ rule: string; message: string; fixHint?: string }>; error?: PlatformRefusal }
function fail(msg: string, rule = "REM-CLOSE-01"): ForgeCommandResult<RemediationCloseResult> { return { data: { command: "remediation.close", status: "fail", artifacts: [], counts: {}, diagnostics: [{ rule, message: msg }] }, exitCode: 1, summary: msg }; }
const rank = { low: 0, medium: 1, high: 2 } as const;

export async function runRemediationClose(input: ForgeCommandInput, context: ForgeRuntimeContext): Promise<ForgeCommandResult<RemediationCloseResult>> {
  if (process.platform === "win32") { const refusal = remediationWindowsRefusal("remediation.close"); return { data: { command: "remediation.close", status: "fail", artifacts: [], counts: {}, diagnostics: [{ rule: refusal.error.id, message: refusal.message }], error: refusal.error }, exitCode: 1, summary: refusal.message }; }
  const io = resolveIo(context.io);
  const proposalId = input.flags["proposal"];
  const executionId = input.flags["execution"];
  const evidence = input.flags["evidence"];
  const outcome = input.flags["outcome"];
  if (typeof proposalId !== "string" || typeof executionId !== "string" || typeof evidence !== "string" || (outcome !== "closed" && outcome !== "reopened")) {
    return fail("close requires --proposal, --execution, --evidence, and --outcome closed|reopened");
  }
  const reason = input.flags["reason"];
  if (outcome === "reopened" && (typeof reason !== "string" || reason.trim() === "")) return fail("reopened outcome requires --reason", "REM-CLOSE-02");
  const evidenceRef = evidence.replaceAll("\\", "/");
  if (evidenceRef.startsWith("/") || evidenceRef.includes("..")) return fail("--evidence must be workspace-relative and non-escaping");
  let evidenceContent = "";
  let evidenceSha256 = "";
  let evidenceReadError: string | null = null;
  try {
    evidenceContent = await io.readFile(join(context.workspaceRoot, evidenceRef));
    evidenceSha256 = sha256Text(evidenceContent);
  } catch (error) { evidenceReadError = (error as Error).message; }
  try {
    return await withRemediationWriteLock(context.workspaceRoot, io, async () => {
      const stored = await loadRemediationEvents(context.workspaceRoot, io);
      const lockRead = await readExecutionLock(context.workspaceRoot, io);
      if (lockRead.malformed !== undefined) return fail(`execution lock malformed: ${lockRead.malformed}`, "REM-CLOSE-07");
      const lock = lockRead.lock;
      const leaseIdentityMatches = lock !== undefined && lock.proposalId === proposalId && lock.executionId === executionId;
      try {
        if (stored.malformed.length > 0) return fail(`malformed remediation event store: ${stored.malformed[0]}`, "REM-STORE-01");
        const wantedTerminalType = outcome === "closed" ? "proposal-closed" : "proposal-reopened";
        const terminalEvents = stored.events.filter((event) =>
        (event.event.eventType === "proposal-closed" || event.event.eventType === "proposal-reopened") &&
        event.event.payload["proposalId"] === proposalId && event.event.payload["executionId"] === executionId);
        if (terminalEvents.length > 0) {
        if (evidenceReadError !== null) return fail(`evidence artifact cannot be read: ${evidenceReadError}`, "REM-CLOSE-03");
        if (terminalEvents.length !== 1 || terminalEvents[0]!.event.eventType !== wantedTerminalType) {
          return fail(`execution id ${executionId} already has conflicting terminal outcome truth`, "REM-CLOSE-19");
        }
        const terminal = terminalEvents[0]!;
        const linkage = stored.events.find((event) => event.event.eventType === "proposal-execution-linked" && event.event.payload["proposalId"] === proposalId && event.event.payload["executionId"] === executionId);
        const ref = terminal.event.payload["evidenceRef"];
        const exact = linkage !== undefined && terminal.event.payload["proposalDigest"] === linkage.event.payload["proposalDigest"] &&
          ref !== null && typeof ref === "object" && !Array.isArray(ref) &&
          (ref as Record<string, unknown>)["path"] === evidenceRef && (ref as Record<string, unknown>)["sha256"] === evidenceSha256 &&
          (outcome !== "reopened" || terminal.event.payload["reason"] === reason);
        if (!exact) return fail(`execution id ${executionId} already has terminal truth bound to different closure inputs`, "REM-CLOSE-19");
        const artifacts = [linkage.path, terminal.path];
        return { data: { command: "remediation.close", status: "pass", artifacts, counts: { events: 0 }, diagnostics: [] }, exitCode: 0, summary: `${proposalId} ${outcome} already recorded` };
        }
        if (!lock || !leaseIdentityMatches) {
          return fail("execution lock does not match proposal digest and execution id", "REM-CLOSE-08");
        }
        const fresh = executionLockFresh(lock);
        const derived = deriveRemediationProposals(stored.events);
        const current = derived.proposals.find((p) => p.proposal.proposalId === proposalId);
        if (!current) return fail(`proposal ${proposalId} is not current/actionable`, "REM-CLOSE-04");
        const states = deriveProposalStates(stored.events);
        const selection = states.get(proposalId);
        if (selection?.selectedDigest !== current.digest || !current.selectionValid) return fail(`proposal ${proposalId} lacks fresh current digest-bound selection`, "REM-CLOSE-05");
        const effectiveRisk = selection.selectionRiskTier ?? current.proposal.riskTier;
        if (rank[effectiveRisk as keyof typeof rank] >= rank.medium && (selection.selectionPlanRef === undefined || selection.selectionPlanSha256 === undefined)) {
          return fail(`${effectiveRisk}-risk proposal requires digest-bound plan approval before execution`, "REM-CLOSE-06");
        }
        if (lock.proposalDigest !== current.digest) return fail("execution lock does not match proposal digest and execution id", "REM-CLOSE-08");
        if (evidenceReadError !== null) return fail(`evidence artifact cannot be read: ${evidenceReadError}`, "REM-CLOSE-03");
        if (!fresh && outcome === "closed") return fail("execution lock heartbeat is stale; a closed outcome requires a fresh execution lease", "REM-CLOSE-09");
        let planContent: string | undefined;
        if (selection.selectionPlanRef !== undefined && selection.selectionPlanSha256 !== undefined) {
          const planRef = selection.selectionPlanRef.replaceAll("\\", "/");
          if (planRef.startsWith("/") || planRef.includes("..")) return fail("approved plan reference must be workspace-relative and non-escaping", "REM-CLOSE-11");
          let planSha256: string;
          try { planContent = await io.readFile(join(context.workspaceRoot, planRef)); planSha256 = sha256Text(planContent); }
          catch (error) { return fail(`approved plan artifact cannot be read: ${(error as Error).message}`, "REM-CLOSE-11"); }
          if (planSha256 !== selection.selectionPlanSha256) return fail("approved plan artifact content no longer matches the digest-bound selection", "REM-CLOSE-12");
        }
        const fmMatch = evidenceContent.match(/^---\n([\s\S]*?)\n---/);
        let evidenceFm: Record<string, unknown> = {};
        try {
          const parsed: unknown = fmMatch ? parseYaml(fmMatch[1]!) : null;
          if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) evidenceFm = parsed as Record<string, unknown>;
        } catch { evidenceFm = {}; }
        if (evidenceFm["schema"] !== "forge/remediation-closure-evidence@1" || evidenceFm["proposalId"] !== proposalId || evidenceFm["executionId"] !== executionId) {
          return fail("evidence artifact must be forge/remediation-closure-evidence@1 bound to the proposal and execution", "REM-CLOSE-13");
        }
        if (!fresh && outcome === "reopened") {
          const stale = evidenceFm["staleLock"];
          const row = stale !== null && typeof stale === "object" && !Array.isArray(stale) ? stale as Record<string, unknown> : undefined;
          const exact = row !== undefined && row["proposalId"] === lock.proposalId && row["proposalDigest"] === lock.proposalDigest &&
            row["executionId"] === lock.executionId && row["startedAt"] === lock.startedAt && row["heartbeatAt"] === lock.heartbeatAt;
          if (!exact) return fail("stale-lock recovery requires reopened evidence binding the exact stale lock identity and heartbeat", "REM-CLOSE-26");
        }
        const validation = evidenceFm["validation"];
        if (!Array.isArray(validation) || validation.length === 0 || validation.some((row) => row === null || typeof row !== "object" || typeof (row as Record<string, unknown>)["command"] !== "string" || typeof (row as Record<string, unknown>)["exitCode"] !== "number")) {
          return fail("evidence artifact lacks a machine-readable validation command result", "REM-CLOSE-14");
        }
        const validationRows = validation.map((row) => row as Record<string, unknown>);
        const claimShaByFinding = new Map<string, string>();
        for (const storedEvent of stored.events) {
          const findingId = typeof storedEvent.event.payload["findingId"] === "string" ? storedEvent.event.payload["findingId"] as string : undefined;
          const claimSha256 = typeof storedEvent.event.payload["claimSha256"] === "string" ? storedEvent.event.payload["claimSha256"] as string : undefined;
          if (findingId !== undefined && claimSha256 !== undefined && current.proposal.findingIds.includes(findingId)) claimShaByFinding.set(findingId, claimSha256);
        }
        const coveredFindings = new Set<string>();
        for (const row of validationRows) {
          const ids = row["findingIds"];
          if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== "string" || !current.proposal.findingIds.includes(id)) || typeof row["assertion"] !== "string" || !/^defect absent:\s+\S/.test(row["assertion"])) {
            return fail("validation rows must bind proposal findingIds and an explicit defect-absence assertion", "REM-CLOSE-24");
          }
          if ((ids as unknown[]).some((id) => !claimShaByFinding.has(id as string))) {
            return fail("validation contract cannot bind every finding to its canonical claim digest", "REM-CLOSE-24");
          }
          for (const id of ids) coveredFindings.add(id as string);
        }
        if (current.proposal.findingIds.some((id) => !coveredFindings.has(id))) {
          return fail("validation contract does not cover every finding in the proposal", "REM-CLOSE-24");
        }
        for (const row of validation) {
          const artifact = (row as Record<string, unknown>)["artifact"];
          if (artifact === null || typeof artifact !== "object" || Array.isArray(artifact) ||
              typeof (artifact as Record<string, unknown>)["path"] !== "string" || typeof (artifact as Record<string, unknown>)["sha256"] !== "string") {
            return fail("validation rows must bind an output artifact by path and sha256", "REM-CLOSE-14");
          }
          const artifactPath = ((artifact as Record<string, unknown>)["path"] as string).replaceAll("\\", "/");
          if (artifactPath.startsWith("/") || artifactPath.includes("..")) return fail("validation artifact path must be workspace-relative and non-escaping", "REM-CLOSE-14");
          try {
            const artifactContent = await io.readFile(join(context.workspaceRoot, artifactPath));
            if (sha256Text(artifactContent) !== (artifact as Record<string, unknown>)["sha256"]) {
              return fail(`validation artifact ${artifactPath} hash does not match closure evidence`, "REM-CLOSE-14");
            }
            if (outcome === "closed") {
              const ids = Array.isArray((row as Record<string, unknown>)["findingIds"]) ? (row as Record<string, unknown>)["findingIds"] as string[] : [];
              const missingArtifactProof = ids.map((findingId) => `REMEDIATION-PROOF ${findingId} ${claimShaByFinding.get(findingId)}`).filter((token) => !artifactContent.includes(token));
              if (missingArtifactProof.length > 0) return fail(`validation artifact ${artifactPath} lacks defect-absence proof binding: ${missingArtifactProof[0]}`, "REM-CLOSE-25");
            }
          } catch (error) { return fail(`validation artifact ${artifactPath} cannot be read: ${(error as Error).message}`, "REM-CLOSE-14"); }
        }
        if (outcome === "closed" && validation.some((row) => (row as Record<string, unknown>)["exitCode"] !== 0)) {
          return fail("closed outcome cannot use failed validation as evidence", "REM-CLOSE-15");
        }
        const executedValidation: Array<Record<string, unknown>> = [];
        if (outcome === "closed") {
          const evidenceCommands = validationRows.map((row) => String(row["command"]));
          let commands = evidenceCommands;
          if (rank[effectiveRisk as keyof typeof rank] >= rank.medium) {
            const earlyPlanFmMatch = planContent?.match(/^---\n([\s\S]*?)\n---/);
            let earlyPlanFm: Record<string, unknown> = {};
            try {
              const parsed: unknown = earlyPlanFmMatch ? parseYaml(earlyPlanFmMatch[1]!) : null;
              if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) earlyPlanFm = parsed as Record<string, unknown>;
            } catch { earlyPlanFm = {}; }
            const plannedRows = Array.isArray(earlyPlanFm["validation"]) ? earlyPlanFm["validation"] as unknown[] : [];
            const plannedObjects = plannedRows.map((row) => row !== null && typeof row === "object" && !Array.isArray(row) ? row as Record<string, unknown> : undefined);
            if (earlyPlanFm["schema"] !== "forge/remediation-plan@1" || plannedObjects.length === 0 || plannedObjects.some((row) => row === undefined || typeof row["command"] !== "string" || typeof row["assertion"] !== "string" || !Array.isArray(row["findingIds"]))) return fail("approved medium/high-risk plan must declare proposal-bound forge/remediation-plan@1 validation contracts", "REM-CLOSE-21");
            const exact = plannedObjects.every((row, index) => {
              const evidenceRow = validationRows[index];
              return row !== undefined && evidenceRow !== undefined && row["command"] === evidenceRow["command"] && row["assertion"] === evidenceRow["assertion"] && JSON.stringify(row["findingIds"]) === JSON.stringify(evidenceRow["findingIds"]);
            });
            if (plannedObjects.length !== validationRows.length || !exact) {
              return fail("closure evidence validation contracts do not match the digest-bound approved plan", "REM-CLOSE-21");
            }
            commands = plannedObjects.map((row) => String(row?.["command"]));
          }
          for (const [index, command] of commands.entries()) {
            const row = validationRows[index];
            const findingIds = Array.isArray(row?.["findingIds"]) ? row["findingIds"] as string[] : [];
            const proofTokens = findingIds.map((findingId) => `REMEDIATION-PROOF ${findingId} ${claimShaByFinding.get(findingId)}`);
            const result = await io.exec("sh", ["-c", command], { cwd: context.workspaceRoot, timeoutMs: 120000 });
            executedValidation.push({ command, exitCode: result.exitCode, stdoutSha256: sha256Text(result.stdout), stderrSha256: sha256Text(result.stderr), timedOut: result.timedOut === true, findingIds, proofTokens });
            if (result.exitCode !== 0 || result.timedOut === true) return fail(`close-time validation command failed: ${command}`, "REM-CLOSE-23");
            const output = `${result.stdout}\n${result.stderr}`;
            const missing = proofTokens.filter((token) => !output.includes(token));
            if (missing.length > 0) return fail(`close-time validation output lacks defect-absence proof binding: ${missing[0]}`, "REM-CLOSE-25");
          }
        }
        if (outcome === "closed" && rank[effectiveRisk as keyof typeof rank] >= rank.medium) {
          const reviewRef = evidenceFm["independentReview"];
          if (reviewRef === null || typeof reviewRef !== "object" || Array.isArray(reviewRef) ||
              typeof (reviewRef as Record<string, unknown>)["path"] !== "string" || typeof (reviewRef as Record<string, unknown>)["sha256"] !== "string") {
            return fail(`${effectiveRisk}-risk closure requires independent-review evidence binding`, "REM-CLOSE-16");
          }
          const reviewPath = ((reviewRef as Record<string, unknown>)["path"] as string).replaceAll("\\", "/");
          if (reviewPath.startsWith("/") || reviewPath.includes("..")) return fail("independent review path must be workspace-relative and non-escaping", "REM-CLOSE-16");
          if (!reviewEvidenceSurface(reviewPath)) return fail("independent review must be a canonical persisted review report", "REM-CLOSE-16");
          let reviewContent: string;
          try { reviewContent = await io.readFile(join(context.workspaceRoot, reviewPath)); }
          catch (error) { return fail(`independent review artifact cannot be read: ${(error as Error).message}`, "REM-CLOSE-16"); }
          if (sha256Text(reviewContent) !== (reviewRef as Record<string, unknown>)["sha256"]) return fail("independent review artifact hash does not match closure evidence", "REM-CLOSE-16");
          const committedReview = await io.exec("git", ["show", `HEAD:${reviewPath}`], { cwd: context.workspaceRoot, timeoutMs: 10000 });
          if (committedReview.exitCode !== 0) return fail("independent review report is not committed at HEAD", "REM-CLOSE-16");
          if (sha256Text(committedReview.stdout) !== sha256Text(reviewContent)) return fail("independent review working bytes differ from the committed report", "REM-CLOSE-16");
          const reviewFmMatch = reviewContent.match(/^---\n([\s\S]*?)\n---/);
          let reviewFm: Record<string, unknown> = {};
          try {
            const parsed: unknown = reviewFmMatch ? parseYaml(reviewFmMatch[1]!) : null;
            if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) reviewFm = parsed as Record<string, unknown>;
          } catch { reviewFm = {}; }
          if (reviewFm["findingsSchema"] !== "forge/review-findings@2" || reviewFm["blockLevel"] !== "pass" || typeof reviewFm["candidateSha"] !== "string" || !/^[0-9a-f]{40}$/.test(reviewFm["candidateSha"])) {
            return fail("medium/high-risk closure requires a final-pass forge/review-findings@2 independent review bound to a full candidate", "REM-CLOSE-17");
          }
          const analysis = analyzeReviewFindingsV2(reviewFm["observations"]);
          if (analysis.errors.length > 0 || analysis.openEntries.length > 0) return fail("closure review is malformed or carries open findings", "REM-CLOSE-17");
          const reviewerForContract = reviewFm["reviewer"] !== null && typeof reviewFm["reviewer"] === "object" && !Array.isArray(reviewFm["reviewer"]) ? reviewFm["reviewer"] as Record<string, unknown> : {};
          const contractReview: CommittedReview = {
            path: reviewPath,
            reviewId: typeof reviewFm["reviewId"] === "string" ? reviewFm["reviewId"] : "malformed:missing",
            deviations: [],
            ...(typeof reviewFm["isolation"] === "string" ? {} : {}),
            ...(typeof reviewerForContract["isolation"] === "string" ? { isolation: reviewerForContract["isolation"] as string } : {}),
            ...(typeof reviewerForContract["isolationFallback"] === "string" ? { isolationFallback: reviewerForContract["isolationFallback"] as string } : {}),
            ...(typeof reviewerForContract["skill"] === "string" ? { reviewerSkill: reviewerForContract["skill"] as string } : {}),
            ...(typeof reviewerForContract["model"] === "string" ? { reviewerModel: reviewerForContract["model"] as string } : {}),
            ...(typeof reviewerForContract["backend"] === "string" ? { reviewerBackend: reviewerForContract["backend"] as string } : {}),
            ...(reviewerForContract["selection"] !== null && typeof reviewerForContract["selection"] === "object" && !Array.isArray(reviewerForContract["selection"]) ? { reviewerSelection: reviewerForContract["selection"] as Record<string, unknown> } : {}),
            ...(typeof reviewerForContract["dispatchReceipt"] === "string" ? { dispatchReceipt: reviewerForContract["dispatchReceipt"] as string } : {}),
            ...(typeof reviewerForContract["dispatchReceiptSha256"] === "string" ? { dispatchReceiptSha256: reviewerForContract["dispatchReceiptSha256"] as string } : {}),
            ...(typeof reviewFm["date"] === "string" ? { date: reviewFm["date"] as string } : {}),
            ...(Array.isArray(reviewFm["observations"]) ? { observations: reviewFm["observations"] as unknown[] } : {}),
            ...(typeof reviewFm["findingsSchema"] === "string" ? { findingsSchema: reviewFm["findingsSchema"] as string } : {}),
            ...(typeof reviewFm["verdict"] === "string" ? { verdict: reviewFm["verdict"] as string } : {}),
            ...(typeof reviewFm["blockLevel"] === "string" ? { blockLevel: reviewFm["blockLevel"] as string } : {}),
            ...(typeof reviewFm["escalation"] === "string" ? { escalation: reviewFm["escalation"] as string } : {}),
            ...(typeof reviewFm["diffRange"] === "string" ? { diffRange: reviewFm["diffRange"] as string } : {}),
            ...(Array.isArray(reviewFm["filesReviewed"]) ? { filesReviewed: reviewFm["filesReviewed"] as string[] } : {}),
            ...(typeof reviewFm["candidateSha"] === "string" ? { candidateSha: reviewFm["candidateSha"] as string } : {}),
            ...(typeof reviewFm["contractSemantics"] === "string" ? { contractSemantics: reviewFm["contractSemantics"] as string } : {}),
            ...(Array.isArray(reviewFm["contractImpactSurfaces"]) ? { contractImpactSurfaces: reviewFm["contractImpactSurfaces"] as string[] } : {}),
          };
          const contractFailures = persistedReviewContractFailures(contractReview);
          if (contractFailures.length > 0) return fail(`closure review does not satisfy the persisted fo-review contract: ${contractFailures[0]}`, "REM-CLOSE-17");
          const reviewer = reviewFm["reviewer"];
          const isolation = reviewer !== null && typeof reviewer === "object" && !Array.isArray(reviewer) ? (reviewer as Record<string, unknown>)["isolation"] : undefined;
          if (isolation !== "subagent" && isolation !== "isolated-inline") return fail("closure review lacks honest independent isolation", "REM-CLOSE-17");
          const reviewerRecord = reviewer !== null && typeof reviewer === "object" && !Array.isArray(reviewer) ? reviewer as Record<string, unknown> : {};
          const receiptPathRaw = reviewerRecord["dispatchReceipt"];
          const receiptSha256 = reviewerRecord["dispatchReceiptSha256"];
          const receiptBound = receiptPathRaw !== undefined || receiptSha256 !== undefined;
          let receiptRecord: Record<string, unknown> | undefined;
          if (receiptBound) {
            if (typeof receiptPathRaw !== "string" || typeof receiptSha256 !== "string" || !/^[0-9a-f]{64}$/.test(receiptSha256)) return fail("closure review binds malformed dispatch provenance", "REM-CLOSE-22");
            const receiptPath = receiptPathRaw.replaceAll("\\", "/");
            if (receiptPath.startsWith("/") || receiptPath.includes("..") || !reviewDispatchReceiptSurface(receiptPath)) return fail("closure review dispatch receipt path is not canonical", "REM-CLOSE-22");
            const committedReceipt = await io.exec("git", ["show", `HEAD:${receiptPath}`], { cwd: context.workspaceRoot, timeoutMs: 10000 });
            if (committedReceipt.exitCode !== 0) return fail("closure review dispatch receipt is not committed at HEAD", "REM-CLOSE-22");
            if (sha256Text(committedReceipt.stdout) !== receiptSha256) return fail("closure review dispatch receipt hash does not match the report", "REM-CLOSE-22");
            let receipt: unknown;
            try { receipt = parseYaml(committedReceipt.stdout); } catch { return fail("closure review dispatch receipt is invalid YAML", "REM-CLOSE-22"); }
            if (receipt === null || typeof receipt !== "object" || Array.isArray(receipt) || !validReviewDispatchReceipt(receipt as Record<string, unknown>)) return fail("closure review dispatch receipt is not schema-valid", "REM-CLOSE-22");
            receiptRecord = receipt as Record<string, unknown>;
          }
          const backend = reviewerRecord["backend"];
          const reviewerModel = reviewerRecord["model"];
          const fallback = reviewerRecord["isolationFallback"];
          const selectionRecord = reviewerRecord["selection"] !== null && typeof reviewerRecord["selection"] === "object" && !Array.isArray(reviewerRecord["selection"]) ? reviewerRecord["selection"] as Record<string, unknown> : {};
          const openCodeReview = backend === "opencode" || (typeof reviewerModel === "string" && reviewerModel.startsWith("opencode-go/"));
          const platformNativeReview = backend === "platform-native";
          if (openCodeReview) {
            if (receiptRecord === undefined) return fail("OpenCode closure review lacks bound dispatch provenance", "REM-CLOSE-22");
            if (receiptRecord["outcome"] !== "success") return fail("OpenCode closure review dispatch did not succeed", "REM-CLOSE-22");
            if (receiptRecord["model"] !== reviewerModel) return fail("closure review dispatch model does not match reviewer.model", "REM-CLOSE-22");
          } else if (isolation === "isolated-inline" && fallback === "no-subagent-primitive") {
            if (receiptRecord === undefined) return fail("no-subagent-primitive closure review lacks bound dispatch provenance", "REM-CLOSE-22");
            if (receiptRecord["outcome"] !== "binary-missing") return fail("no-subagent-primitive closure review receipt is not binary-missing", "REM-CLOSE-22");
          } else if (isolation === "isolated-inline" && fallback === "policy-forbids-dispatch") {
            // The policy fallback is self-describing; a bound receipt remains
            // validated above, but no dispatch artifact is required.
          } else if (platformNativeReview) {
            const operatorOverride = selectionRecord["source"] === "operator-override";
            const fallbackOutcome = receiptRecord !== undefined && ["binary-missing", "spawn-failed", "execution-failed", "timeout"].includes(String(receiptRecord["outcome"]));
            if (!operatorOverride && !fallbackOutcome) return fail("platform-native closure review lacks fallback-answering dispatch provenance or operator override", "REM-CLOSE-22");
          } else {
            return fail("closure review provenance does not match an honest independent dispatch mode", "REM-CLOSE-22");
          }
          const candidateSha = reviewFm["candidateSha"] as string;
          const head = await io.exec("git", ["rev-parse", "HEAD"], { cwd: context.workspaceRoot, timeoutMs: 10000 });
          const ancestor = head.exitCode === 0 ? await io.exec("git", ["merge-base", "--is-ancestor", candidateSha, head.stdout.trim()], { cwd: context.workspaceRoot, timeoutMs: 10000 }) : null;
          if (ancestor === null || ancestor.exitCode !== 0) return fail("closure review candidate is not committed ancestry of the workspace HEAD", "REM-CLOSE-17");
          const diffRange = reviewFm["diffRange"];
          const fixedPoint = typeof diffRange === "string" && diffRange.includes("...HEAD") ? diffRange.slice(0, diffRange.indexOf("...HEAD")) : undefined;
          if (fixedPoint === undefined || fixedPoint.trim() === "") return fail("closure review diffRange lacks a fixed base point", "REM-CLOSE-17");
          const resolvedFixedPoint = await io.exec("git", ["rev-parse", "--verify", `${fixedPoint}^{commit}`], { cwd: context.workspaceRoot, timeoutMs: 10000 });
          if (resolvedFixedPoint.exitCode !== 0) return fail("closure review fixed diff-range base cannot be resolved", "REM-CLOSE-17");
          const fixedPointSha = resolvedFixedPoint.stdout.trim();
          if (fixedPointSha === candidateSha) return fail("closure review diff range is empty at the reviewed candidate", "REM-CLOSE-17");
          const fixedPointAncestry = await io.exec("git", ["merge-base", "--is-ancestor", fixedPointSha, candidateSha], { cwd: context.workspaceRoot, timeoutMs: 10000 });
          if (fixedPointAncestry.exitCode !== 0) return fail("closure review fixed diff-range base is not ancestry of the reviewed candidate", "REM-CLOSE-17");
          const reviewedDiff = await io.exec("git", ["diff", "--name-only", "-z", `${fixedPointSha}..${candidateSha}`], { cwd: context.workspaceRoot, timeoutMs: 10000 });
          const candidateStep = await io.exec("git", ["show", "-m", "--name-only", "--format=", candidateSha], { cwd: context.workspaceRoot, timeoutMs: 10000 });
          if (reviewedDiff.exitCode !== 0 || candidateStep.exitCode !== 0) return fail("closure review remediation diff coverage cannot be verified", "REM-CLOSE-17");
          const remediationDiffFiles = [...new Set([
            ...reviewedDiff.stdout.split("\0").filter((line) => line !== ""),
            ...candidateStep.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== ""),
          ])].filter((file) => implementationSurface(file));
          const changed = await io.exec("git", ["diff", "--name-only", "-z", `${candidateSha}..HEAD`], { cwd: context.workspaceRoot, timeoutMs: 10000 });
          const dirty = await io.exec("git", ["diff", "--name-only", "-z", "HEAD", "--"], { cwd: context.workspaceRoot, timeoutMs: 10000 });
          const untracked = await io.exec("git", ["ls-files", "-z", "--others", "--exclude-standard"], { cwd: context.workspaceRoot, timeoutMs: 10000 });
          if (changed.exitCode !== 0 || dirty.exitCode !== 0 || untracked.exitCode !== 0) return fail("post-review implementation freshness cannot be verified", "REM-CLOSE-17");
          const changedPaths = [changed.stdout, dirty.stdout, untracked.stdout].flatMap((out) => out.split("\0").filter((line) => line !== ""));
          const mutated: string[] = [];
          for (const line of [...new Set(changedPaths)]) {
            if (!implementationSurface(line)) continue;
            let provenReceipt = false;
            if (reviewDispatchReceiptSurface(line)) {
              try { provenReceipt = provenReviewDispatchReceiptBlob(line, await io.readFile(join(context.workspaceRoot, line))); }
              catch { provenReceipt = false; }
            }
            if (!provenReceipt) mutated.push(line);
          }
          if (mutated.length > 0) return fail(`implementation surface changed after closure review candidate: ${mutated.slice(0, 3).join(", ")}`, "REM-CLOSE-17");
          const blastRadius = evidenceFm["blastRadius"];
          const reviewFiles = Array.isArray(reviewFm["filesReviewed"]) ? reviewFm["filesReviewed"].filter((x): x is string => typeof x === "string") : [];
          const scopes = Array.isArray(blastRadius) ? blastRadius.filter((x): x is string => typeof x === "string" && x.trim() !== "" && !x.startsWith("/") && !x.includes("..")) : [];
          if (scopes.length === 0 || reviewFiles.length === 0) return fail("medium/high-risk closure requires blastRadius and review filesReviewed scope truth", "REM-CLOSE-20");
          const planFmMatch = planContent?.match(/^---\n([\s\S]*?)\n---/);
          let planFm: Record<string, unknown> = {};
          try {
            const parsed: unknown = planFmMatch ? parseYaml(planFmMatch[1]!) : null;
            if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) planFm = parsed as Record<string, unknown>;
          } catch { planFm = {}; }
          const planScopes = Array.isArray(planFm["blastRadius"]) ? planFm["blastRadius"].filter((x): x is string => typeof x === "string" && x.trim() !== "" && !x.startsWith("/") && !x.includes("..")) : [];
          if (planFm["schema"] !== "forge/remediation-plan@1" || planScopes.length === 0) return fail("approved medium/high-risk plan must declare forge/remediation-plan@1 blastRadius", "REM-CLOSE-21");
          if (scopes.length !== planScopes.length || scopes.some((scope) => !planScopes.includes(scope))) return fail("closure evidence blastRadius does not match the digest-bound approved plan", "REM-CLOSE-21");
          const inScope = (file: string) => scopes.some((scope) => file === scope || file.startsWith(`${scope.replace(/\/$/, "")}/`));
          if (reviewFiles.some((file) => !inScope(file))) return fail("closure review inspected files outside the approved blast radius", "REM-CLOSE-20");
          const uncovered = remediationDiffFiles.filter((file) => !inScope(file) || !reviewFiles.includes(file));
          if (uncovered.length > 0) return fail(`closure review does not cover the remediation implementation diff: ${uncovered.slice(0, 3).join(", ")}`, "REM-CLOSE-20");
        }
        const artifacts: string[] = [];
          const conflictingLinkage = stored.events.find((event) => event.event.eventType === "proposal-execution-linked" && event.event.payload["executionId"] === executionId &&
            (event.event.payload["proposalId"] !== proposalId || event.event.payload["proposalDigest"] !== current.digest));
          if (conflictingLinkage) return fail(`execution id ${executionId} is already linked to different proposal truth`, "REM-CLOSE-18");
          let linkage = stored.events.find((event) => event.event.eventType === "proposal-execution-linked" && event.event.payload["executionId"] === executionId &&
            event.event.payload["proposalId"] === proposalId && event.event.payload["proposalDigest"] === current.digest);
          if (linkage === undefined) {
            linkage = await appendRemediationEvent(context.workspaceRoot, "proposal-execution-linked", "agent:fo-remediate", {
              proposalId, proposalDigest: current.digest, executionId, selectionEventId: selection.selectionEventId,
              lock: { startedAt: lock.startedAt, heartbeatAt: lock.heartbeatAt, agent: lock.agent },
              ...(selection.selectionPlanRef !== undefined ? { planRef: selection.selectionPlanRef, planSha256: selection.selectionPlanSha256 } : {}),
            }, io);
          }
          artifacts.push(linkage.path);
          const wantedType = outcome === "closed" ? "proposal-closed" : "proposal-reopened";
          const otherType = outcome === "closed" ? "proposal-reopened" : "proposal-closed";
          if (stored.events.some((event) => event.event.eventType === otherType && event.event.payload["executionId"] === executionId)) {
            return fail(`execution id ${executionId} already has a conflicting terminal outcome`, "REM-CLOSE-19");
          }
          let terminal = stored.events.find((event) => event.event.eventType === wantedType && event.event.payload["executionId"] === executionId &&
            event.event.payload["proposalId"] === proposalId && event.event.payload["proposalDigest"] === current.digest);
          if (terminal === undefined) {
            terminal = await appendRemediationEvent(context.workspaceRoot, wantedType, "agent:fo-remediate", {
              proposalId, proposalDigest: current.digest, executionId,
              evidenceRef: { path: evidenceRef, sha256: evidenceSha256 },
              ...(outcome === "closed" ? { validationResults: executedValidation } : {}),
              ...(outcome === "reopened" ? { reason } : {}),
            }, io);
          }
          artifacts.push(terminal.path);
          return { data: { command: "remediation.close", status: "pass", artifacts, counts: { events: artifacts.length }, diagnostics: [] }, exitCode: 0, summary: `${proposalId} ${outcome}` };
      } finally {
        if (lock !== undefined && leaseIdentityMatches) {
          try { await releaseExecutionLockIfMatches(context.workspaceRoot, io, lock); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`execution lock release failed: ${(error as Error).message}`);
          }
        }
      }
    });
  } catch (error) { return fail((error as Error).message, "REM-CLOSE-10"); }
}
