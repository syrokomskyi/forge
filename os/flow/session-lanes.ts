/*
<MODULE_CONTRACT>
<purpose>Closed session-lane vocabulary and pure lane-arbitration primitives for RFC-0076 risk-laned authoring sessions.</purpose>
<non-goals>
  <item>No git diff enumeration or manifest loading — callers supply facts; this module stays pure and testable.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0076: initial lane vocabulary and effective-lane arbitration</item>
</CHANGE_SUMMARY>
*/

export const SESSION_LANES = ["ordinary", "authority-transition", "break-glass"] as const;
export type SessionLane = (typeof SESSION_LANES)[number];

export const SESSION_TOPOLOGY_STATES = [
  "bootstrap",
  "ordinary-lane-active",
  "transition-lane-active",
  "session-default",
] as const;
export type SessionTopologyState = (typeof SESSION_TOPOLOGY_STATES)[number];

export interface SessionLaneClassification {
  lane: SessionLane;
  machineLane: SessionLane;
  declaredLane?: SessionLane;
  provisional: boolean;
  reasons: string[];
  manifestSha256: string;
  baseSha: string;
  candidateSha: string;
}

const laneRank: Record<SessionLane, number> = {
  ordinary: 0,
  "authority-transition": 1,
  "break-glass": 2,
};

/** A declaration may escalate strictness, never de-escalate machine classification. */
export function effectiveSessionLane(machineLane: SessionLane, declaredLane?: SessionLane): SessionLane {
  if (declaredLane === undefined) return machineLane;
  return laneRank[declaredLane] > laneRank[machineLane] ? declaredLane : machineLane;
}
