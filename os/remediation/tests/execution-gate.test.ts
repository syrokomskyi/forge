/* RFC-0087 AC-13 execution gate/lock/evidence-binding probe. */
import { access, mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { runRemediationBriefing } from "../handlers/briefing.ts";
import { runRemediationCapture } from "../handlers/capture.ts";
import { runRemediationClose } from "../handlers/close.ts";
import { runRemediationSelect } from "../handlers/select.ts";
import { executionLockPath, writeExecutionLock } from "../execution-lock.ts";
import { resolveIo } from "../../../src/utils/io.ts";
import { appendRemediationEvent, loadRemediationEvents, sha256Text } from "../store.ts";
import { remediationFixture, writeReview, flags } from "./helpers.ts";

async function operatorEnvironment<T>(fn: () => Promise<T>): Promise<T> {
  const aiAgent = process.env["AI_AGENT"];
  const werkstattAgent = process.env["WERKSTATT_AGENT_ID"];
  delete process.env["AI_AGENT"];
  delete process.env["WERKSTATT_AGENT_ID"];
  try { return await fn(); }
  finally {
    if (aiAgent !== undefined) process.env["AI_AGENT"] = aiAgent;
    if (werkstattAgent !== undefined) process.env["WERKSTATT_AGENT_ID"] = werkstattAgent;
  }
}

describe("remediation execution gate", () => {
  it("requires plan approval for medium risk, matches a fresh digest-bound lock, and closes with sha256 evidence", async () => {
    const { context } = await remediationFixture("forge-rem-exec-");
    const root = context.workspaceRoot;
    const review = await writeReview(root, "review.md", [{ id: "OBS-1", findingId: "finding-a", claim: "runtime implementation missing", fix: "create runtime implementation", path: "src/runtime.ts" }]);
    const ioForBase = resolveIo(undefined);
    for (const args of [["add", review], ["commit", "-q", "-m", "capture review input"]]) expect((await ioForBase.exec("git", args, { cwd: root })).exitCode).toBe(0);
    expect((await runRemediationCapture(flags({ review }), context)).exitCode).toBe(0);
    const briefing = await runRemediationBriefing(flags({ write: true }), context);
    const proposal = briefing.data?.proposals?.[0] as { proposalId: string; proposalDigest: string; riskTier: string };
    expect(proposal.riskTier).toBe("medium");
    const noPlan = await operatorEnvironment(() => runRemediationSelect(flags({ proposal: proposal.proposalId, digest: proposal.proposalDigest, by: "human:operator", reason: "selected" }), context));
    expect(noPlan.exitCode).toBe(0);
    const io = resolveIo(undefined);
    const validationAssertion = "defect absent: runtime implementation exists";
    const validationCommand = `test -f src/runtime.ts && printf 'REMEDIATION-PROOF finding-a ${sha256Text("runtime implementation missing")}\n'`;
    const planText = `---\nschema: forge/remediation-plan@1\nblastRadius:\n  - src\nvalidation:\n  - command: ${JSON.stringify(validationCommand)}\n    findingIds:\n      - finding-a\n    assertion: ${JSON.stringify(validationAssertion)}\n---\n\n# Approved implementation plan\n`;
    await writeFile(join(root, "plan.md"), planText);
    for (const args of [["add", "plan.md"], ["commit", "-q", "-m", "approved remediation plan"], ["tag", "remediation-base"]]) expect((await io.exec("git", args, { cwd: root })).exitCode).toBe(0);
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src/runtime.ts"), "export const runtime = true;\n");
    await writeFile(join(root, "src/other.ts"), "export const other = true;\n");
    for (const args of [["add", "src/runtime.ts", "src/other.ts"], ["commit", "-q", "-m", "remediation implementation"]]) expect((await io.exec("git", args, { cwd: root })).exitCode).toBe(0);
    const head = await io.exec("git", ["rev-parse", "HEAD"], { cwd: root });
    const candidateSha = head.stdout.trim();
    const receipt = `schema: forge/review-dispatch@1\ndispatchId: remediation-close-test\nbackend: opencode\nbinary: /tmp/opencode\nmodel: test-model\ncwd: ${root}\npromptSha256: ${"a".repeat(64)}\nstdoutSha256: ${"b".repeat(64)}\nstderrSha256: ${"c".repeat(64)}\nstartedAt: 2026-12-21T00:00:00.000Z\nfinishedAt: 2026-12-21T00:01:00.000Z\ndurationMs: 60000\npermissionOverlaySha256: ${"d".repeat(64)}\noutcome: success\nexitCode: 0\nerror: null\n`;
    const receiptPath = "docs/reviews/dispatch/remediation-close.yaml";
    await mkdir(join(root, "docs/reviews/dispatch"), { recursive: true });
    await writeFile(join(root, receiptPath), receipt);
    const independentReview = `---\nreviewId: REVIEW-REMEDIATION\ncandidateSha: ${candidateSha}\nreviewer:\n  skill: fo-review\n  isolation: subagent\n  model: test-model\n  backend: opencode\n  dispatchReceipt: ${receiptPath}\n  dispatchReceiptSha256: ${sha256Text(receipt)}\ndate: 2026-12-21\nverdict: approved\nblockLevel: pass\nfindingsSchema: forge/review-findings@2\nobservations: []\ndiffRange: remediation-base...HEAD\nfilesReviewed:\n  - src/runtime.ts\ncontractSemantics: none\n---\n\n# Review\n`;
    await mkdir(join(root, "docs/reviews/code/forge"), { recursive: true });
    await writeFile(join(root, "docs/reviews/code/forge/review-2026-12-21-01-00-forge.md"), independentReview);
    for (const args of [["add", "docs/reviews/code/forge/review-2026-12-21-01-00-forge.md", receiptPath], ["commit", "-q", "-m", "closure review evidence"]]) expect((await io.exec("git", args, { cwd: root })).exitCode).toBe(0);
    const validationLog = `REMEDIATION-PROOF finding-a ${sha256Text("runtime implementation missing")}\n`;
    await mkdir(join(root, "docs/remediation/evidence"), { recursive: true });
    await writeFile(join(root, "docs/remediation/evidence/validation.log"), validationLog);
    const evidenceText = `---\nschema: forge/remediation-closure-evidence@1\nproposalId: ${proposal.proposalId}\nexecutionId: exec-1\nblastRadius:\n  - src\nvalidation:\n  - command: ${JSON.stringify(validationCommand)}\n    findingIds:\n      - finding-a\n    assertion: ${JSON.stringify(validationAssertion)}\n    exitCode: 0\n    artifact:\n      path: docs/remediation/evidence/validation.log\n      sha256: ${sha256Text(validationLog)}\nindependentReview:\n  path: docs/reviews/code/forge/review-2026-12-21-01-00-forge.md\n  sha256: ${sha256Text(independentReview)}\n---\n\n# Remediation evidence\n`;
    await writeFile(join(root, "docs/remediation/evidence/evidence.txt"), evidenceText);
    await writeExecutionLock(root, resolveIo(undefined), { schema: "forge/remediation-execution-lock@1", proposalId: proposal.proposalId, proposalDigest: proposal.proposalDigest, executionId: "exec-1", agent: "test", startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(), pid: process.pid });
    const prematureMissingEvidence = await runRemediationClose(flags({ proposal: proposal.proposalId, execution: "exec-1", evidence: "missing-evidence.txt", outcome: "closed" }), context);
    expect(prematureMissingEvidence.exitCode).toBe(1);
    expect(prematureMissingEvidence.data?.diagnostics[0]?.rule).toBe("REM-CLOSE-06");
    await writeExecutionLock(root, resolveIo(undefined), { schema: "forge/remediation-execution-lock@1", proposalId: proposal.proposalId, proposalDigest: proposal.proposalDigest, executionId: "exec-1", agent: "test", startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(), pid: process.pid });
    const blocked = await runRemediationClose(flags({ proposal: proposal.proposalId, execution: "exec-1", evidence: "docs/remediation/evidence/evidence.txt", outcome: "closed" }), context);
    expect(blocked.exitCode).toBe(1);
    expect(blocked.data?.diagnostics[0]?.rule).toBe("REM-CLOSE-06");
    await writeExecutionLock(root, resolveIo(undefined), { schema: "forge/remediation-execution-lock@1", proposalId: proposal.proposalId, proposalDigest: proposal.proposalDigest, executionId: "exec-1", agent: "test", startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(), pid: process.pid });

    await writeFile(join(root, "plan.md"), planText);
    const approved = await operatorEnvironment(() => runRemediationSelect(flags({ proposal: proposal.proposalId, digest: proposal.proposalDigest, by: "human:operator", reason: "plan approved", plan: "plan.md" }), context));
    expect(approved.exitCode).toBe(0);
    const missingEvidence = await runRemediationClose(flags({ proposal: proposal.proposalId, execution: "exec-1", evidence: "missing-evidence.txt", outcome: "closed" }), context);
    expect(missingEvidence.exitCode).toBe(1);
    expect(missingEvidence.data?.diagnostics[0]?.rule).toBe("REM-CLOSE-03");
    await expect(access(await executionLockPath(root, resolveIo(undefined)))).rejects.toMatchObject({ code: "ENOENT" });
    await writeExecutionLock(root, resolveIo(undefined), { schema: "forge/remediation-execution-lock@1", proposalId: proposal.proposalId, proposalDigest: proposal.proposalDigest, executionId: "exec-1", agent: "test", startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(), pid: process.pid });
    await writeFile(join(root, "bad-evidence.txt"), "verification evidence\n");
    const malformedEvidence = await runRemediationClose(flags({ proposal: proposal.proposalId, execution: "exec-1", evidence: "bad-evidence.txt", outcome: "closed" }), context);
    expect(malformedEvidence.exitCode).toBe(1);
    expect(malformedEvidence.data?.diagnostics[0]?.rule).toBe("REM-CLOSE-13");
    await unlink(join(root, "bad-evidence.txt"));
    await writeExecutionLock(root, resolveIo(undefined), { schema: "forge/remediation-execution-lock@1", proposalId: proposal.proposalId, proposalDigest: proposal.proposalDigest, executionId: "exec-1", agent: "test", startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(), pid: process.pid });
    await writeFile(join(root, "plan.md"), "edited after approval\n");
    const stalePlan = await runRemediationClose(flags({ proposal: proposal.proposalId, execution: "exec-1", evidence: "docs/remediation/evidence/evidence.txt", outcome: "closed" }), context);
    expect(stalePlan.exitCode).toBe(1);
    expect(stalePlan.data?.diagnostics[0]?.rule).toBe("REM-CLOSE-12");
    await writeFile(join(root, "plan.md"), planText);
    const staleStartedAt = "2026-12-20T00:00:00.000Z";
    const staleHeartbeatAt = "2026-12-20T00:01:00.000Z";
    const staleLock = { schema: "forge/remediation-execution-lock@1" as const, proposalId: proposal.proposalId, proposalDigest: proposal.proposalDigest, executionId: "exec-stale", agent: "test", startedAt: staleStartedAt, heartbeatAt: staleHeartbeatAt, pid: process.pid };
    await writeExecutionLock(root, resolveIo(undefined), staleLock);
    const staleEvidenceBase = evidenceText.replaceAll("executionId: exec-1", "executionId: exec-stale");
    await writeFile(join(root, "docs/remediation/evidence/stale-evidence.txt"), staleEvidenceBase);
    const staleRefused = await runRemediationClose(flags({ proposal: proposal.proposalId, execution: "exec-stale", evidence: "docs/remediation/evidence/stale-evidence.txt", outcome: "reopened", reason: "heartbeat expired" }), context);
    expect(staleRefused.exitCode).toBe(1);
    expect(staleRefused.data?.diagnostics[0]?.rule).toBe("REM-CLOSE-26");
    await expect(access(await executionLockPath(root, resolveIo(undefined)))).rejects.toMatchObject({ code: "ENOENT" });
    await writeExecutionLock(root, resolveIo(undefined), staleLock);
    const staleEvidence = staleEvidenceBase.replace("validation:\n", `staleLock:\n  proposalId: ${proposal.proposalId}\n  proposalDigest: ${proposal.proposalDigest}\n  executionId: exec-stale\n  startedAt: ${staleStartedAt}\n  heartbeatAt: ${staleHeartbeatAt}\nvalidation:\n`);
    await writeFile(join(root, "docs/remediation/evidence/stale-evidence.txt"), staleEvidence);
    const staleRecovered = await runRemediationClose(flags({ proposal: proposal.proposalId, execution: "exec-stale", evidence: "docs/remediation/evidence/stale-evidence.txt", outcome: "reopened", reason: "heartbeat expired" }), context);
    expect(staleRecovered.exitCode).toBe(0);
    await expect(access(await executionLockPath(root, resolveIo(undefined)))).rejects.toMatchObject({ code: "ENOENT" });
    const lockPayload = { schema: "forge/remediation-execution-lock@1" as const, proposalId: proposal.proposalId, proposalDigest: proposal.proposalDigest, executionId: "exec-1", agent: "test", startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(), pid: process.pid };
    await writeExecutionLock(root, resolveIo(undefined), lockPayload);
    const storedBeforeClose = await loadRemediationEvents(root, io);
    const selectionEvent = [...storedBeforeClose.events].reverse().find((event) => event.event.eventType === "proposal-selected" && event.event.payload["proposalDigest"] === proposal.proposalDigest);
    expect(selectionEvent).toBeDefined();
    await appendRemediationEvent(root, "proposal-execution-linked", "agent:fo-remediate", {
      proposalId: proposal.proposalId, proposalDigest: proposal.proposalDigest, executionId: "exec-1", selectionEventId: selectionEvent!.event.eventId,
      lock: { startedAt: lockPayload.startedAt, heartbeatAt: lockPayload.heartbeatAt, agent: lockPayload.agent },
      planRef: "plan.md", planSha256: sha256Text(planText),
    }, io);
    const countWithLinkageOnly = (await loadRemediationEvents(root, io)).events.length;
    const undercovered = await runRemediationClose(flags({ proposal: proposal.proposalId, execution: "exec-1", evidence: "docs/remediation/evidence/evidence.txt", outcome: "closed" }), context);
    expect(undercovered.exitCode).toBe(1);
    expect(undercovered.data?.diagnostics[0]?.rule).toBe("REM-CLOSE-20");
    expect(undercovered.data?.diagnostics[0]?.message).toContain("src/other.ts");
    await expect(access(await executionLockPath(root, resolveIo(undefined)))).rejects.toMatchObject({ code: "ENOENT" });
    await writeExecutionLock(root, resolveIo(undefined), lockPayload);
    const finalReview = independentReview
      .replace("reviewId: REVIEW-REMEDIATION", "reviewId: REVIEW-REMEDIATION-FINAL")
      .replace("  - src/runtime.ts", "  - src/runtime.ts\n  - src/other.ts");
    const finalReviewPath = "docs/reviews/code/forge/review-2026-12-21-01-01-forge.md";
    await writeFile(join(root, finalReviewPath), finalReview);
    for (const args of [["add", finalReviewPath], ["commit", "-q", "-m", "complete closure review evidence"]]) expect((await io.exec("git", args, { cwd: root })).exitCode).toBe(0);
    const finalEvidenceText = evidenceText
      .replace("path: docs/reviews/code/forge/review-2026-12-21-01-00-forge.md", `path: ${finalReviewPath}`)
      .replace(`sha256: ${sha256Text(independentReview)}`, `sha256: ${sha256Text(finalReview)}`);
    await writeFile(join(root, "docs/remediation/evidence/final-evidence.txt"), finalEvidenceText);
    let injectedReleaseFailure = false;
    const flakyIo = {
      ...io,
      rm: async (path: string, opts?: { recursive?: boolean }) => {
        if (!injectedReleaseFailure && path.endsWith("remediation-execution.lock")) {
          injectedReleaseFailure = true;
          throw new Error("injected release failure");
        }
        return io.rm(path, opts);
      },
    };
    const closed = await runRemediationClose(flags({ proposal: proposal.proposalId, execution: "exec-1", evidence: "docs/remediation/evidence/final-evidence.txt", outcome: "closed" }), { ...context, io: flakyIo });
    expect(closed.exitCode).toBe(1);
    expect(closed.data?.diagnostics[0]?.rule).toBe("REM-CLOSE-10");
    expect(closed.data?.diagnostics[0]?.message).toContain("execution lock release failed");
    expect((await loadRemediationEvents(root, io)).events.length).toBe(countWithLinkageOnly + 1);
    await access(await executionLockPath(root, resolveIo(undefined)));
    const releaseRetry = await runRemediationClose(flags({ proposal: proposal.proposalId, execution: "exec-1", evidence: "docs/remediation/evidence/final-evidence.txt", outcome: "closed" }), context);
    expect(releaseRetry.exitCode).toBe(0);
    expect(releaseRetry.summary).toContain("already recorded");
    await expect(access(await executionLockPath(root, resolveIo(undefined)))).rejects.toMatchObject({ code: "ENOENT" });
    const exactRerun = await runRemediationClose(flags({ proposal: proposal.proposalId, execution: "exec-1", evidence: "docs/remediation/evidence/final-evidence.txt", outcome: "closed" }), context);
    expect(exactRerun.exitCode).toBe(0);
    expect(exactRerun.summary).toContain("already recorded");
    expect((await loadRemediationEvents(root, io)).events.length).toBe(countWithLinkageOnly + 1);
    await writeFile(join(root, "docs/remediation/evidence/other-evidence.txt"), `${finalEvidenceText}\nconflicting bytes\n`);
    const conflictingRerun = await runRemediationClose(flags({ proposal: proposal.proposalId, execution: "exec-1", evidence: "docs/remediation/evidence/other-evidence.txt", outcome: "closed" }), context);
    expect(conflictingRerun.exitCode).toBe(1);
    expect(conflictingRerun.data?.diagnostics[0]?.rule).toBe("REM-CLOSE-19");
    const afterClose = await runRemediationBriefing(flags({}), context);
    expect((afterClose.data?.proposals ?? []).some((p) => (p as { proposalId?: string }).proposalId === proposal.proposalId)).toBe(false);
  });
});
