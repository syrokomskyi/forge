/*
<MODULE_CONTRACT>
<purpose>F-0201 AC probes for the V-62 branch-delta rule: governance-id
collision visibility at validate time — a branch-added governance doc whose
id the shared reservation ledger attributes to a foreign session, or that
develop already carries, surfaces as an error while review evidence is still
open instead of at the FLOW-INT-19 integration refusal.</purpose>
<non-goals>
  <item>FLOW-INT-19 verdict semantics stay covered by os/flow/dup-id-scan.test.ts.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>F-0201: V-62 reservation-collision probes</item>
</CHANGE_SUMMARY>
*/

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runRfcValidate } from "./validate.ts";
import type { RfcValidationResult } from "../types.ts";
import { commit, continuumShape, makeRepo, quietContext, rfcDoc, rfcPath, sh, type FixtureRepo } from "../tests/terminal-fixtures.ts";

let fixture: FixtureRepo | undefined;

afterEach(() => {
  fixture?.cleanup();
  fixture = undefined;
});

async function validate(repo: string, flags: Record<string, string | boolean> = {}): Promise<{ data: RfcValidationResult; exitCode: number }> {
  const result = await runRfcValidate({ argv: [], flags }, quietContext(repo));
  return { data: result.data as RfcValidationResult, exitCode: result.exitCode ?? 0 };
}

const byRule = (data: RfcValidationResult, rule: string) => data.violations.filter((v) => v.rule === rule);

/** The fixture branch the makeRepo default checks out — the "own" session. */
const OWN_SESSION = "auto/session-261222-01-fixture";

function writeLedger(repo: string, entries: { kind: string; id: number; session: string | null; state?: string }[]): void {
  const dir = join(repo, ".git", "forge");
  mkdirSync(dir, { recursive: true });
  const rows = entries
    .map((e) =>
      `  - kind: ${e.kind}\n    id: ${e.id}\n    session: ${e.session === null ? "null" : e.session}\n    at: 2026-12-29T00:00:00.000Z` +
      (e.state !== undefined ? `\n    state: ${e.state}` : ""),
    )
    .join("\n");
  writeFileSync(join(dir, "rfc-reservations.yaml"), `reservations:\n${rows}\n`);
}

function addBranchRfc(repo: string, id: string): void {
  commit(repo, `docs: draft ${id}`, { [rfcPath(id, "collision")]: rfcDoc({ id, status: "draft" }) });
}

describe("F-0201 V-62: reservation-collision visibility at validate time", () => {
  it("a branch-added draft whose id a foreign session has reserved is an error naming the foreign claim", async () => {
    fixture = makeRepo(continuumShape());
    addBranchRfc(fixture.repo, "RFC-0007");
    writeLedger(fixture.repo, [{ kind: "rfc", id: 7, session: "auto/session-261229-01-quality-kernel" }]);
    const before = await validate(fixture.repo);
    const v62 = byRule(before.data, "V-62").filter((v) => v.severity === "error");
    expect(v62).toHaveLength(1);
    expect(v62[0]!.rfcId).toBe("RFC-0007");
    expect(v62[0]!.message).toContain("auto/session-261229-01-quality-kernel");
    expect(v62[0]!.message).toContain("FLOW-INT-19");
    expect(before.exitCode).toBe(1);
  });

  it("the session's own claim and a pruned foreign claim are silent", async () => {
    fixture = makeRepo(continuumShape());
    addBranchRfc(fixture.repo, "RFC-0007");
    writeLedger(fixture.repo, [
      { kind: "rfc", id: 7, session: OWN_SESSION },
      { kind: "rfc", id: 4, session: "auto/foreign", state: "pruned" },
    ]);
    const result = await validate(fixture.repo);
    expect(byRule(result.data, "V-62")).toEqual([]);
  });

  it("no ledger at all is silent — hand-carried drafts cannot be distinguished from foreign-clone work", async () => {
    fixture = makeRepo(continuumShape());
    addBranchRfc(fixture.repo, "RFC-0007");
    const result = await validate(fixture.repo);
    expect(byRule(result.data, "V-62")).toEqual([]);
  });

  it("a branch-added id already carried on develop is an error even without any ledger claim", async () => {
    fixture = makeRepo(continuumShape());
    // Land rfc-0008 on develop AFTER the session branch diverged.
    sh(fixture.repo, ["checkout", "-q", "develop"]);
    commit(fixture.repo, "docs: land RFC-0008", { [rfcPath("RFC-0008", "landed")]: rfcDoc({ id: "RFC-0008", status: "draft" }) });
    sh(fixture.repo, ["checkout", "-q", OWN_SESSION]);
    addBranchRfc(fixture.repo, "RFC-0008");
    const result = await validate(fixture.repo);
    const v62 = byRule(result.data, "V-62").filter((v) => v.severity === "error");
    expect(v62.some((v) => v.rfcId === "RFC-0008" && v.message.includes("already carries"))).toBe(true);
    expect(result.exitCode).toBe(1);
  });

  it("a malformed ledger is itself an error — foreign-claim visibility is unprovable", async () => {
    fixture = makeRepo(continuumShape());
    addBranchRfc(fixture.repo, "RFC-0007");
    const dir = join(fixture.repo, ".git", "forge");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "rfc-reservations.yaml"), "reservations: [broken\n");
    const result = await validate(fixture.repo);
    const v62 = byRule(result.data, "V-62").filter((v) => v.severity === "error");
    expect(v62.some((v) => v.message.includes("unreadable"))).toBe(true);
  });

  it("--delta-evidence-only skips V-62 — the integration preflight judges the same ground through FLOW-INT-19", async () => {
    fixture = makeRepo(continuumShape());
    addBranchRfc(fixture.repo, "RFC-0007");
    writeLedger(fixture.repo, [{ kind: "rfc", id: 7, session: "auto/foreign" }]);
    const result = await validate(fixture.repo, { "delta-evidence-only": true });
    expect(byRule(result.data, "V-62")).toEqual([]);
  });
});
