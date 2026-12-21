/*
<MODULE_CONTRACT>
<purpose>RFC-0087 remediation proposal derivation from immutable event state.</purpose>
<non-goals><item>No rendering or command shaping.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial proposal derivation.</item></CHANGE_SUMMARY>
*/

import { groupKey, makeProposal, proposalDigest, ranking, type DeferredFindingFact } from "./grouping.ts";
import { remediationProposalSchema, type RemediationProposalV1, type StoredRemediationEvent } from "./schemas.ts";
import { deriveProposalStates, deriveRemediationState } from "./state.ts";

export interface DerivedProposal {
  proposal: RemediationProposalV1;
  digest: string;
  score: number;
  rankingInputs: Record<string, number>;
  lifecycle: "open" | "closed" | "reopened";
  selected: boolean;
  selectionValid: boolean;
}

function factFromPayload(findingId: string, payload: Record<string, unknown>): DeferredFindingFact {
  const location = payload["location"];
  return {
    findingId,
    ...(typeof payload["axis"] === "string" ? { axis: payload["axis"] } : {}),
    ...(typeof payload["claim"] === "string" ? { claim: payload["claim"] } : {}),
    ...(typeof payload["fix"] === "string" ? { fix: payload["fix"] } : {}),
    ...(location !== null && typeof location === "object" && !Array.isArray(location) && typeof (location as Record<string, unknown>)["path"] === "string" ? { location: location as { path: string; line?: number } } : {}),
    ...(typeof payload["rootCause"] === "string" ? { rootCause: payload["rootCause"] } : {}),
    ...(typeof payload["reportPath"] === "string" ? { reportPath: payload["reportPath"] } : {}),
  };
}

export function deriveRemediationProposals(events: StoredRemediationEvent[]): { proposals: DerivedProposal[]; errors: string[] } {
  const findings = deriveRemediationState(events);
  const prior = deriveProposalStates(events);
  const errors = [...findings.malformedState];
  const facts = new Map<string, DeferredFindingFact>();
  for (const stored of events) {
    if (!stored.event.eventType.startsWith("finding-")) continue;
    const findingId = typeof stored.event.payload["findingId"] === "string" ? stored.event.payload["findingId"] as string : undefined;
    if (findingId) facts.set(findingId, { ...facts.get(findingId), ...factFromPayload(findingId, stored.event.payload) });
  }
  const active = [...findings.findings.values()].filter((f) => f.status === "deferred" && f.severity === "observation");
  const groups = new Map<string, DeferredFindingFact[]>();
  for (const finding of active) {
    const fact = facts.get(finding.findingId) ?? { findingId: finding.findingId };
    const key = groupKey(fact);
    groups.set(key, [...(groups.get(key) ?? []), fact]);
  }
  const proposals: DerivedProposal[] = [];
  const deferredAgainAt = new Map<string, string>();
  for (const stored of events) {
    if (!stored.event.eventType.startsWith("finding-")) continue;
    if ((stored.event.payload["toStatus"] ?? stored.event.payload["status"]) !== "deferred") continue;
    const findingId = typeof stored.event.payload["findingId"] === "string" ? stored.event.payload["findingId"] as string : undefined;
    if (findingId) deferredAgainAt.set(findingId, stored.event.occurredAt > (deferredAgainAt.get(findingId) ?? "") ? stored.event.occurredAt : deferredAgainAt.get(findingId)!);
  }
  for (const [key, group] of groups) {
    const proposal = makeProposal(key, group);
    const parsed = remediationProposalSchema.safeParse(proposal);
    if (!parsed.success) {
      errors.push(`${proposal.proposalId}: derived proposal does not satisfy schema`);
      continue;
    }
    const digest = proposalDigest(parsed.data);
    const state = prior.get(proposal.proposalId);
    let redeferredAfterClose = false;
    if (state?.status === "closed" && state.digest === digest) {
      const closedAt = events.filter((stored) => stored.event.eventType === "proposal-closed" && stored.event.payload["proposalId"] === proposal.proposalId && stored.event.payload["proposalDigest"] === digest).map((stored) => stored.event.occurredAt).sort().at(-1) ?? "";
      redeferredAfterClose = group.some((fact) => (deferredAgainAt.get(fact.findingId) ?? "") > closedAt);
      if (!redeferredAfterClose) continue;
    }
    const selected = state?.selectedDigest !== undefined;
    const selectedAt = events.filter((stored) => stored.event.eventType === "proposal-selected" && stored.event.payload["proposalId"] === proposal.proposalId && stored.event.payload["proposalDigest"] === digest).map((stored) => stored.event.occurredAt).sort().at(-1);
    const latestDeferredAt = group.map((fact) => deferredAgainAt.get(fact.findingId) ?? "").sort().at(-1) ?? "";
    const selectionInvalidatedByRedeferral = selectedAt === undefined || latestDeferredAt > selectedAt;
    proposals.push({
      proposal: parsed.data,
      digest,
      score: ranking(parsed.data).score,
      rankingInputs: ranking(parsed.data).inputs,
      lifecycle: redeferredAfterClose ? "reopened" : state?.status ?? "open",
      selected,
      selectionValid: selected && state?.selectedDigest === digest && !selectionInvalidatedByRedeferral,
    });
  }
  proposals.sort((a, b) => b.score - a.score || a.proposal.proposalId.localeCompare(b.proposal.proposalId));
  return { proposals, errors };
}
