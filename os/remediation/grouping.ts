/*
<MODULE_CONTRACT>
<purpose>RFC-0087 deterministic grouping, risk, effort, and ranking arithmetic.</purpose>
<non-goals><item>No event I/O.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial deterministic proposal arithmetic.</item></CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";

import type { RemediationProposalV1 } from "./schemas.ts";

export interface DeferredFindingFact {
  findingId: string;
  axis?: string;
  claim?: string;
  fix?: string;
  location?: { path: string; line?: number };
  rootCause?: string;
  reportPath?: string;
}

const STOP = new Set(["the","a","an","and","or","of","to","in","is","are","should","must","be","with","for","missing"]);
export function normalizeTokens(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((x) => x !== "" && !STOP.has(x));
}
export function moduleKey(path?: string): string {
  if (!path) return "unknown";
  const parts = path.split("/");
  return parts.length <= 1 ? parts[0]! : parts.slice(0, -1).join("/");
}
export function groupKey(fact: DeferredFindingFact): string {
  if (fact.rootCause?.trim()) return `root:${normalizeTokens(fact.rootCause).join(" ")}`;
  return `${moduleKey(fact.location?.path)}|${fact.axis ?? "?"}|${normalizeTokens(fact.fix ?? fact.claim ?? "").slice(0, 8).join(" ")}`;
}
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
export function proposalIdFor(key: string): string {
  return `rmp-${createHash("sha256").update(`forge/remediation-proposal@1\n${key}`).digest("hex").slice(0, 16)}`;
}
export function proposalDigest(proposal: RemediationProposalV1): string {
  return createHash("sha256").update(canonicalJson(proposal)).digest("hex");
}
export function riskTierFor(facts: DeferredFindingFact[]): "low" | "medium" | "high" {
  const text = facts.map((f) => `${f.claim ?? ""} ${f.fix ?? ""} ${f.location?.path ?? ""}`).join(" ").toLowerCase();
  if (/(contract|schema|trust|security|privacy|integrity|irreversible|migration|multi-repo|architecture|hook|policy)/.test(text)) return "high";
  const paths = new Set(facts.map((f) => f.location?.path).filter(Boolean));
  const low = facts.length === 1 && paths.size === 1 && /\.(md|mdx|txt)$/.test([...paths][0] ?? "") && !/(behavior|runtime|command|logic|execute|bug|broken)/.test(text);
  return low ? "low" : "medium";
}
export function makeProposal(key: string, facts: DeferredFindingFact[]): RemediationProposalV1 {
  const paths = new Set(facts.map((f) => f.location?.path).filter(Boolean));
  const riskTier = riskTierFor(facts);
  const impact = riskTier === "high" ? "high" : facts.length > 1 ? "medium" : "medium";
  const urgency = "medium";
  const maxMinutes = Math.max(15, Math.min(240, facts.length * Math.max(20, paths.size * 15)));
  const minMinutes = Math.max(5, Math.floor(maxMinutes / 3));
  const rootCauseHypothesis = facts[0]?.rootCause?.trim() || `shared remediation shape in ${moduleKey(facts[0]?.location?.path)}`;
  return {
    schema: "forge/remediation-proposal@1",
    proposalId: proposalIdFor(key),
    rootCauseHypothesis,
    findingIds: facts.map((f) => f.findingId).sort(),
    riskTier,
    dimensionImpacts: [...new Set(facts.map((f) => f.axis ?? "unknown"))].sort(),
    evidenceRefs: [...new Set(facts.map((f) => f.reportPath).filter((x): x is string => typeof x === "string"))].sort(),
    valueEstimate: { impact, urgency, recurrence: facts.length, rationale: "deterministic v1 estimate from recurrence, risk surface, and blast radius" },
    effortEstimate: { minMinutes, maxMinutes, confidence: 0.5 },
    groupingRationale: [`groupKey=${key}`, `singleton-biased exact deterministic grouping; membership=${facts.length}`],
  };
}
export function ranking(proposal: RemediationProposalV1): { score: number; inputs: Record<string, number> } {
  const impactPoints = { low: 10, medium: 25, high: 40 }[proposal.valueEstimate.impact];
  const urgencyPoints = { low: 0, medium: 10, high: 20 }[proposal.valueEstimate.urgency];
  const recurrencePoints = Math.min(10, 5 * proposal.valueEstimate.recurrence);
  const constitutionalPoints = proposal.dimensionImpacts.some((x) => ["A","B","C"].includes(x)) ? 10 : 0;
  const effortPoints = Math.min(15, Math.ceil(proposal.effortEstimate.maxMinutes / 30));
  return { score: impactPoints + urgencyPoints + recurrencePoints + constitutionalPoints - effortPoints, inputs: { impactPoints, urgencyPoints, recurrencePoints, constitutionalPoints, effortPoints } };
}
