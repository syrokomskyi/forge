/*
<MODULE_CONTRACT>
<purpose>Portable work-step projection (W01) — one ordered first-match resolver
for the next action, its responsible actor, and the symbolic capabilities that
may be offered for that action. Pure facts in, deterministic row out; adapters
own Git/evidence extraction.</purpose>
<non-goals>
  <item>No filesystem, Git, evidence-store, policy, or model access.</item>
  <item>No transcript or chat state — the projection is recomputable from durable facts.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>W01: initial ordered work-transition resolver.</item>
</CHANGE_SUMMARY>
*/

export type WorkAction =
  | "blocked"
  | "done"
  | "prepare"
  | "ask-owner"
  | "ask-expert"
  | "implement"
  | "repair"
  | "restore-verifier"
  | "verify"
  | "complete-packet"
  | "review"
  | "stamp";

export type WorkActor =
  | "executor"
  | "owner"
  | "expert"
  | "verifier"
  | "steward"
  | "reviewer"
  | "reader"
  | "maintainer";

export type WitnessState = "missing" | "stale" | "fail" | "pass";
export type RunnerState = "available" | "missing" | "error";
export type PacketStateFact = "open" | "complete";
export type ReviewState = "missing" | "stale" | "findings" | "pass";
export type QuestionState = "none" | "preference" | "behavior";

export interface WorkTransitionFacts {
  trusted: boolean;
  terminal: "implemented" | "rejected" | "superseded" | null;
  ready: boolean;
  question: QuestionState;
  changed: boolean;
  runner: RunnerState;
  witnesses: WitnessState[];
  packet: PacketStateFact;
  review: ReviewState;
  stampReady: boolean;
}

export interface WorkTransition {
  action: WorkAction;
  actor: WorkActor;
  capabilities: string[];
  disposition?: "implemented" | "rejected" | "superseded";
}

const ROW_CAPABILITIES: Record<WorkAction, string[]> = {
  blocked: ["read-diagnostic"],
  done: ["read-disposition"],
  prepare: ["pipeline-prepare"],
  "ask-owner": [],
  "ask-expert": [],
  implement: ["edit-scoped"],
  repair: ["edit-scoped"],
  "restore-verifier": ["rfc.work.verify"],
  verify: ["rfc.work.verify"],
  "complete-packet": ["rfc.work.complete"],
  review: ["independent-review"],
  stamp: ["rfc.implement.stamp"],
};

const ROW_ACTORS: Record<WorkAction, WorkActor> = {
  blocked: "executor",
  done: "reader",
  prepare: "executor",
  "ask-owner": "owner",
  "ask-expert": "expert",
  implement: "executor",
  repair: "executor",
  "restore-verifier": "maintainer",
  verify: "verifier",
  "complete-packet": "steward",
  review: "reviewer",
  stamp: "steward",
};

function row(action: WorkAction, disposition?: WorkTransition["disposition"]): WorkTransition {
  return {
    action,
    actor: ROW_ACTORS[action],
    capabilities: [...ROW_CAPABILITIES[action]],
    ...(disposition ? { disposition } : {}),
  };
}

/**
 * The single ordered first-match table from the W01 runtime contract. Keep
 * product failure precedence explicit: an observed failing witness is repair
 * work even when other witnesses are still missing; missing/stale evidence is
 * verification only when no current failure exists.
 */
export function resolveWorkTransition(facts: WorkTransitionFacts): WorkTransition {
  if (!facts.trusted) return row("blocked");
  if (facts.terminal !== null) return row("done", facts.terminal);
  if (!facts.ready) return row("prepare");
  if (facts.question === "preference") return row("ask-owner");
  if (facts.question === "behavior") return row("ask-expert");
  if (!facts.changed) return row("implement");
  if (facts.witnesses.includes("fail")) return row("repair");
  if (facts.runner !== "available") return row("restore-verifier");
  if (facts.witnesses.some((w) => w === "missing" || w === "stale")) return row("verify");
  if (facts.packet === "open") return row("complete-packet");
  if (facts.review === "findings") return row("repair");
  if (facts.review === "missing" || facts.review === "stale") return row("review");
  if (!facts.stampReady) return row("blocked");
  return row("stamp");
}
