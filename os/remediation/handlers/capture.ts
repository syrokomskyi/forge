/*
<MODULE_CONTRACT>
<purpose>RFC-0087 remediation.capture — evidence-bound idempotent ingestion of v2 review findings.</purpose>
<non-goals><item>No prose/pre-v2 fallback parsing.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial capture handler.</item></CHANGE_SUMMARY>
*/

import { join } from "node:path";

import type { ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../../../src/types.ts";
import { resolveIo } from "../../../src/utils/io.ts";
import { sha256Text, appendRemediationEvent, loadRemediationEvents, withRemediationWriteLock } from "../store.ts";
import { deriveRemediationState, eventSemanticKey } from "../state.ts";
import { parseCaptureReviewInput } from "../review-input.ts";
import { remediationWindowsRefusal } from "../windows.ts";
import type { PlatformRefusal } from "../../../src/platform/platform.ts";

export interface RemediationCaptureResult {
  command: "remediation.capture";
  status: "pass" | "fail";
  artifacts: string[];
  counts: Record<string, number>;
  diagnostics: Array<{ rule: string; message: string; fixHint?: string }>;
  error?: PlatformRefusal;
}

function fail(diagnostics: Array<{ rule: string; message: string; fixHint?: string }>): ForgeCommandResult<RemediationCaptureResult> {
  return { data: { command: "remediation.capture", status: "fail", artifacts: [], counts: {}, diagnostics }, exitCode: 1, summary: `remediation.capture failed: ${diagnostics[0]?.message ?? "invalid input"}` };
}

export async function runRemediationCapture(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<RemediationCaptureResult>> {
  if (process.platform === "win32") { const refusal = remediationWindowsRefusal("remediation.capture"); return { data: { command: "remediation.capture", status: "fail", artifacts: [], counts: {}, diagnostics: [{ rule: refusal.error.id, message: refusal.message }], error: refusal.error }, exitCode: 1, summary: refusal.message }; }
  const io = resolveIo(context.io);
  const reviewFlag = input.flags["review"];
  if (typeof reviewFlag !== "string" || reviewFlag.trim() === "" || reviewFlag.startsWith("/") || reviewFlag.includes("..")) {
    return fail([{ rule: "REM-CAP-01", message: "remediation.capture requires --review <workspace-relative report path>" }]);
  }
  const reportPath = reviewFlag.replaceAll("\\", "/");
  let content: string;
  try {
    content = await io.readFile(join(context.workspaceRoot, reportPath));
  } catch (error) {
    return fail([{ rule: "REM-CAP-01", message: `review report cannot be read: ${(error as Error).message}` }]);
  }
  const parsed = parseCaptureReviewInput(reportPath, content);
  if (parsed.input === undefined) return fail(parsed.errors.map((message) => ({ rule: "REM-CAP-02", message })));
  const review = parsed.input;

  try {
    return await withRemediationWriteLock(context.workspaceRoot, io, async () => {
      const stored = await loadRemediationEvents(context.workspaceRoot, io);
      if (stored.malformed.length > 0) {
        return fail(stored.malformed.map((message) => ({ rule: "REM-STORE-01", message })));
      }
      const state = deriveRemediationState(stored.events);
      if (state.malformedState.length > 0) {
        return fail(state.malformedState.map((message) => ({ rule: "REM-STORE-02", message })));
      }
      const existingKeys = new Set(stored.events.map(eventSemanticKey).filter((key): key is string => key !== null));
      const artifacts: string[] = [];
      const counts = { captured: 0, reconfirmed: 0, reconciled: 0, skippedSerious: 0 };
      const append = async (eventType: "finding-captured" | "finding-reconfirmed" | "finding-reconciled", entry: (typeof review.entries)[number], toStatus: string) => {
        const claimSha256 = sha256Text(entry.claim);
        const key = `${eventType}\0${entry.findingId}\0${review.reportSha256}\0${toStatus}`;
        if (existingKeys.has(key)) return;
        const payload: Record<string, unknown> = {
          reportPath: review.reportPath,
          reportSha256: review.reportSha256,
          reviewId: review.reviewId,
          findingId: entry.findingId,
          reportLocalId: entry.id,
          status: entry.status,
          toStatus,
          severity: entry.severity,
          claimSha256,
          axis: entry.axis,
          claim: entry.claim,
          ...(entry.fix !== undefined ? { fix: entry.fix } : {}),
          ...(entry.location !== undefined ? { location: entry.location } : {}),
          ...(entry.rootCause !== undefined ? { rootCause: entry.rootCause } : {}),
        };
        payload["candidateSha"] = review.candidateSha;
        const written = await appendRemediationEvent(context.workspaceRoot, eventType, "command:remediation.capture", payload, io);
        existingKeys.add(key);
        artifacts.push(written.path);
      };

      for (const entry of review.entries) {
        const tracked = state.findings.get(entry.findingId);
        const serious = entry.severity === "critical" || entry.severity === "warning";
        if (serious && tracked === undefined) {
          counts.skippedSerious += 1;
          continue;
        }
        if (entry.severity === "observation" && entry.status === "deferred") {
          if (tracked === undefined) {
            await append("finding-captured", entry, "deferred");
            counts.captured += 1;
          } else if (tracked.status === "deferred") {
            if (tracked.reportSha256 !== review.reportSha256) {
              await append("finding-reconfirmed", entry, "deferred");
              counts.reconfirmed += 1;
            }
          } else {
            await append("finding-reconciled", entry, "deferred");
            counts.reconciled += 1;
          }
          continue;
        }
        if (tracked !== undefined && tracked.status !== entry.status) {
          await append("finding-reconciled", entry, entry.status);
          counts.reconciled += 1;
        }
      }
      const data: RemediationCaptureResult = { command: "remediation.capture", status: "pass", artifacts, counts, diagnostics: [] };
      return { data, exitCode: 0, summary: `remediation.capture: ${counts.captured} captured, ${counts.reconfirmed} reconfirmed, ${counts.reconciled} reconciled` };
    });
  } catch (error) {
    return fail([{ rule: "REM-CAP-03", message: (error as Error).message }]);
  }
}
