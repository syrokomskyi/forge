/* RFC-0087 AC-12 deterministic proposal identity/digest probe. */
import { describe, expect, it } from "vitest";

import { runRemediationBriefing } from "../handlers/briefing.ts";
import { runRemediationCapture } from "../handlers/capture.ts";
import { runRemediationSelect } from "../handlers/select.ts";
import { appendRemediationEvent, loadRemediationEvents } from "../store.ts";
import { resolveIo } from "../../../src/utils/io.ts";
import { remediationFixture, writeReview, flags } from "./helpers.ts";

const base = { axis: "A", rootCause: "shared validation drift", claim: "validation remains duplicated", fix: "centralize validation", path: "src/a.ts" };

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

describe("remediation proposal identity", () => {
  it("keeps stable identity, refreshes digest on recurrence, and rejects stale selection", async () => {
    const { context } = await remediationFixture("forge-rem-prop-");
    const root = context.workspaceRoot;
    const r1 = await writeReview(root, "review-1.md", [{ ...base, id: "OBS-1", findingId: "finding-a" }], "ONE");
    expect((await runRemediationCapture(flags({ review: r1 }), context)).exitCode).toBe(0);
    const beforeDigests = (await loadRemediationEvents(root, resolveIo(undefined))).events.map((e) => `${e.path}:${e.sha256}`);
    const firstBriefing = await runRemediationBriefing(flags({ write: true }), context);
    expect(firstBriefing.exitCode).toBe(0);
    const afterDigests = (await loadRemediationEvents(root, resolveIo(undefined))).events.filter((e) => e.event.eventType.startsWith("finding-")).map((e) => `${e.path}:${e.sha256}`);
    expect(afterDigests).toEqual(beforeDigests);
    const proposal = firstBriefing.data?.proposals?.[0] as { proposalId: string; proposalDigest: string };
    expect(proposal.proposalId).toMatch(/^rmp-[0-9a-f]{16}$/);

    const r2 = await writeReview(root, "review-2.md", [
      { ...base, id: "OBS-1", findingId: "finding-a" },
      { ...base, id: "OBS-2", findingId: "finding-b", claim: "validation duplicated again", path: "src/b.ts" },
    ], "TWO");
    expect((await runRemediationCapture(flags({ review: r2 }), context)).exitCode).toBe(0);
    const secondBriefing = await runRemediationBriefing(flags({ write: true }), context);
    const refreshed = secondBriefing.data?.proposals?.[0] as { proposalId: string; proposalDigest: string };
    expect(refreshed.proposalId).toBe(proposal.proposalId);
    expect(refreshed.proposalDigest).not.toBe(proposal.proposalDigest);

    const stale = await operatorEnvironment(() => runRemediationSelect(flags({ proposal: proposal.proposalId, digest: proposal.proposalDigest, by: "human:operator", reason: "test selection" }), context));
    expect(stale.exitCode).toBe(1);
    expect(stale.data?.diagnostics[0]?.rule).toBe("REM-SELECT-03");
    const current = await operatorEnvironment(() => runRemediationSelect(flags({ proposal: refreshed.proposalId, digest: refreshed.proposalDigest, by: "human:operator", reason: "test selection" }), context));
    expect(current.exitCode).toBe(0);
  });

  it("does not let closure of an older digest hide a later refreshed proposal", async () => {
    const { context } = await remediationFixture("forge-rem-prop-close-");
    const root = context.workspaceRoot;
    const r1 = await writeReview(root, "review-1.md", [{ ...base, id: "OBS-1", findingId: "finding-a" }], "ONE");
    expect((await runRemediationCapture(flags({ review: r1 }), context)).exitCode).toBe(0);
    const first = await runRemediationBriefing(flags({ write: true }), context);
    const proposal = first.data?.proposals?.[0] as { proposalId: string; proposalDigest: string };
    await appendRemediationEvent(root, "proposal-closed", "agent:fo-remediate", {
      proposalId: proposal.proposalId,
      proposalDigest: proposal.proposalDigest,
      executionId: "exec-close-test",
      evidenceRef: { path: "docs/remediation/evidence/test.md", sha256: "d".repeat(64) },
    }, resolveIo(undefined));
    const closedBriefing = await runRemediationBriefing(flags({}), context);
    expect(closedBriefing.data?.proposals ?? []).toEqual([]);

    const r2 = await writeReview(root, "review-2.md", [
      { ...base, id: "OBS-1", findingId: "finding-a" },
      { ...base, id: "OBS-2", findingId: "finding-b", claim: "validation duplicated again", path: "src/b.ts" },
    ], "TWO");
    expect((await runRemediationCapture(flags({ review: r2 }), context)).exitCode).toBe(0);
    const refreshed = await runRemediationBriefing(flags({ write: true }), context);
    const rows = refreshed.data?.proposals ?? [];
    expect(rows.some((row) => (row as { proposalId?: string }).proposalId === proposal.proposalId && (row as { proposalDigest?: string }).proposalDigest !== proposal.proposalDigest)).toBe(true);
  });


  it("re-derives a closed proposal when the same finding is deferred again", async () => {
    const { context } = await remediationFixture("forge-rem-prop-redefer-");
    const root = context.workspaceRoot;
    const r1 = await writeReview(root, "review-1.md", [{ ...base, id: "OBS-1", findingId: "finding-a" }], "ONE");
    expect((await runRemediationCapture(flags({ review: r1 }), context)).exitCode).toBe(0);
    const first = await runRemediationBriefing(flags({ write: true }), context);
    const proposal = first.data?.proposals?.[0] as { proposalId: string; proposalDigest: string };
    const selected = await operatorEnvironment(() => runRemediationSelect(flags({ proposal: proposal.proposalId, digest: proposal.proposalDigest, by: "human:operator", reason: "initial selection" }), context));
    expect(selected.exitCode).toBe(0);
    await appendRemediationEvent(root, "proposal-closed", "agent:fo-remediate", {
      proposalId: proposal.proposalId,
      proposalDigest: proposal.proposalDigest,
      executionId: "exec-redefer-test",
      evidenceRef: { path: "docs/remediation/evidence/test.md", sha256: "d".repeat(64) },
    }, resolveIo(undefined));
    expect((await runRemediationBriefing(flags({}), context)).data?.proposals ?? []).toEqual([]);

    const serious = await writeReview(root, "review-2.md", [{ ...base, id: "OBS-1", findingId: "finding-a", severity: "warning", status: "open" }], "TWO");
    expect((await runRemediationCapture(flags({ review: serious }), context)).exitCode).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const original = (await loadRemediationEvents(root, resolveIo(undefined))).events.find((event) => event.event.eventType === "finding-captured" && event.event.payload["findingId"] === "finding-a");
    expect(original).toBeDefined();
    await appendRemediationEvent(root, "finding-reconciled", "command:remediation.capture", {
      ...original!.event.payload,
      status: "deferred",
      toStatus: "deferred",
    }, resolveIo(undefined));
    const briefing = await runRemediationBriefing(flags({}), context);
    const row = (briefing.data?.proposals ?? []).find((candidate) => (candidate as { proposalId?: string }).proposalId === proposal.proposalId) as { proposalDigest?: string; lifecycle?: string; selectionValid?: boolean } | undefined;
    expect(row?.proposalDigest).toBe(proposal.proposalDigest);
    expect(row?.lifecycle).toBe("reopened");
    expect(row?.selectionValid).toBe(false);
    const beforeRefresh = (await loadRemediationEvents(root, resolveIo(undefined))).events.filter((event) => event.event.eventType === "proposal-refreshed").length;
    const written = await runRemediationBriefing(flags({ write: true }), context);
    expect(written.exitCode).toBe(0);
    const afterRefresh = (await loadRemediationEvents(root, resolveIo(undefined))).events.filter((event) => event.event.eventType === "proposal-refreshed").length;
    expect(afterRefresh).toBe(beforeRefresh + 1);
    const rewritten = await runRemediationBriefing(flags({ write: true }), context);
    expect(rewritten.exitCode).toBe(0);
    const afterRewrite = (await loadRemediationEvents(root, resolveIo(undefined))).events.filter((event) => event.event.eventType === "proposal-refreshed").length;
    expect(afterRewrite).toBe(afterRefresh);
    const freshSelection = await operatorEnvironment(() => runRemediationSelect(flags({ proposal: proposal.proposalId, digest: proposal.proposalDigest, by: "human:operator", reason: "fresh selection after redeferral" }), context));
    expect(freshSelection.exitCode).toBe(0);
  });
});
