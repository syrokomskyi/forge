/*
<MODULE_CONTRACT>
<purpose>RFC-0087 deterministic fold of remediation events into lifecycle state.</purpose>
<non-goals><item>No filesystem access.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial remediation state fold.</item></CHANGE_SUMMARY>
*/

import { payloadString, type StoredRemediationEvent } from "./schemas.ts";

export interface FindingState {
  findingId: string;
  status: string;
  severity?: string;
  claimSha256?: string;
  reportPath?: string;
  reportSha256?: string;
  eventTypes: string[];
}

export interface RemediationState {
  findings: Map<string, FindingState>;
  malformedState: string[];
}

export function findingEventKey(eventType: string, findingId: string, reportSha256: string, toStatus: string): string {
  return `${eventType}\0${findingId}\0${reportSha256}\0${toStatus}`;
}

export function eventSemanticKey(event: StoredRemediationEvent): string | null {
  const findingId = payloadString(event.event.payload, "findingId");
  const reportSha256 = payloadString(event.event.payload, "reportSha256");
  const toStatus = payloadString(event.event.payload, "toStatus") ?? payloadString(event.event.payload, "status");
  if (!findingId || !reportSha256 || !toStatus) return null;
  return findingEventKey(event.event.eventType, findingId, reportSha256, toStatus);
}

export function deriveRemediationState(events: StoredRemediationEvent[]): RemediationState {
  const findings = new Map<string, FindingState>();
  const malformedState: string[] = [];
  for (const stored of events) {
    if (!stored.event.eventType.startsWith("finding-")) continue;
    const findingId = payloadString(stored.event.payload, "findingId");
    const status = payloadString(stored.event.payload, "toStatus") ?? payloadString(stored.event.payload, "status");
    if (!findingId || !status) {
      malformedState.push(`${stored.path}: finding event lacks findingId/toStatus`);
      continue;
    }
    const current = findings.get(findingId) ?? { findingId, status, eventTypes: [] };
    current.status = status;
    current.severity = payloadString(stored.event.payload, "severity") ?? current.severity;
    current.claimSha256 = payloadString(stored.event.payload, "claimSha256") ?? current.claimSha256;
    current.reportPath = payloadString(stored.event.payload, "reportPath") ?? current.reportPath;
    current.reportSha256 = payloadString(stored.event.payload, "reportSha256") ?? current.reportSha256;
    current.eventTypes.push(stored.event.eventType);
    findings.set(findingId, current);
  }
  return { findings, malformedState };
}


export interface ProposalState {
  proposalId: string;
  digest?: string;
  proposal?: unknown;
  status: "open" | "closed" | "reopened";
  selectedDigest?: string;
  selectionEventId?: string;
  selectionPlanRef?: string;
  selectionPlanSha256?: string;
  selectionRiskTier?: string;
  selectedBy?: string;
}

export function deriveProposalStates(events: StoredRemediationEvent[]): Map<string, ProposalState> {
  const proposals = new Map<string, ProposalState>();
  for (const stored of events) {
    const p = stored.event.payload;
    const proposalId = payloadString(p, "proposalId");
    if (!proposalId) continue;
    const current = proposals.get(proposalId) ?? { proposalId, status: "open" as const };
    if (stored.event.eventType === "proposal-opened" || stored.event.eventType === "proposal-refreshed") {
      current.proposal = p["proposal"];
      const nextDigest = payloadString(p, "proposalDigest");
      if (current.status !== "closed" || current.digest !== nextDigest) current.status = "open";
      current.digest = nextDigest;
    } else if (stored.event.eventType === "proposal-selected") {
      current.selectedDigest = payloadString(p, "proposalDigest");
      current.selectionEventId = stored.event.eventId;
      current.selectionPlanRef = payloadString(p, "planRef");
      current.selectionPlanSha256 = payloadString(p, "planSha256");
      current.selectionRiskTier = payloadString(p, "riskTier");
      current.selectedBy = payloadString(p, "selectedBy");
    } else if (stored.event.eventType === "proposal-closed") {
      current.status = "closed";
    } else if (stored.event.eventType === "proposal-reopened") {
      current.status = "reopened";
    }
    proposals.set(proposalId, current);
  }
  return proposals;
}
