/* Test helpers for W01 event-level trajectory attribution. */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createEvidenceStore } from "../../../src/contract/evidence-store.ts";

export const EVENT_COMMIT = "b".repeat(40);
export const EVENT_ACTION = `RFC-0001/001/repair/${EVENT_COMMIT}`;

export function seedWitnessArtifact(root: string): string {
  mkdirSync(join(root, ".git"), { recursive: true });
  const store = createEvidenceStore(join(root, ".git", "forge", "work-evidence", "test-product"));
  return store.writeArtifact(JSON.stringify({
    schema: "forge/work-witness@1",
    nodeId: "forge-astro.scan.stable-key",
    oracleVersion: "test-oracle@1",
    fixtureDigest: "a".repeat(64),
    candidate: EVENT_COMMIT,
    rfc: "RFC-0001",
    packet: "001",
    tree: "c".repeat(40),
    seal: "d".repeat(40),
    expected: "expected",
    actual: "expected",
    outcome: "pass",
  }));
}

export function eventOutcomeFlags(recallId: string, unit: string, evidence: string, label: "helped" | "hurt" = "helped") {
  return {
    argv: [],
    flags: {
      recall: recallId,
      unit,
      action: EVENT_ACTION,
      evidence,
      helped: label === "helped",
      hurt: label === "hurt",
    },
  } as never;
}
