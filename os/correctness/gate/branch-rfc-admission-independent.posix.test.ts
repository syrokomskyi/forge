/*
<MODULE_CONTRACT>
<purpose>RFC-0089 independent acceptance probes (verificationTier: high,
written by a clean-context verifier from the RFC text only): CORR-03 admits an
RFC absent at the integration base, resolving its `rfc-ac` references at HEAD,
if and only if it is accepted/implemented at HEAD, lies under the BASE
rfcsDir binding and its independent-review gate passes over base..HEAD; a base
RFC is never re-resolved at HEAD (CX-82/CX-83); an unreadable git surface
refuses admission; and one branch can draft, accept, implement, stamp and
review an RFC whose promoted criteria carry rfc-ac entries.</purpose>
<non-goals>
  <item>Not a copy of the implementer's probes — expectations derive from the RFC-0089 text.</item>
  <item>Does not re-pin RFC-IMP-16 refusal (AC-6) — implement-stamp-promotes.test.ts owns it.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0089: independent acceptance probes for AC-1..AC-5</item>
</CHANGE_SUMMARY>
*/

import { rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ForgeCommandInput, ForgeRuntimeContext } from "../../../src/types.ts";
import { runRfcImplementStamp } from "../../rfc/handlers/implement-stamp.ts";
import { runCorrectnessGateCommand } from "../handlers/gate.ts";
import { runCorrectnessGate } from "./run.ts";
import type { CorrectnessGateResult } from "./types.ts";
import { makeGateFixture, manifestWith, RFC_ENTRY, type GateFixture } from "./tests/gate-fixture.ts";

const fixtures: GateFixture[] = [];
afterEach(() => fixtures.splice(0).forEach((f) => f.cleanup()));

/** A fresh fixture with a session branch cut from the integration base. */
function session(): GateFixture {
  const f = makeGateFixture({ mode: "enforce", review: true });
  fixtures.push(f);
  expect(f.root.startsWith(path.resolve(os.tmpdir()))).toBe(true);
  f.git(["checkout", "-q", "-b", "session/rfc-0089-verify"]);
  return f;
}

const quiet = { info: () => {}, warn: () => {}, error: () => {}, section: () => {}, success: () => {} };

function rfcDoc(id: string, status: string, criteria: string[], extraFrontmatter = "", kind = "contract"): string {
  return [
    "---",
    `id: ${id}`,
    `title: "Verifier RFC ${id}"`,
    `status: ${status}`,
    `kind: ${kind}`,
    "scope: workspace",
    "owners:",
    "  - architecture",
    "reviewers:",
    "  - human:verifier",
    "createdAt: 2026-12-22",
    "updatedAt: 2026-12-22",
    ...(extraFrontmatter ? [extraFrontmatter] : []),
    "---",
    "",
    `# ${id}`,
    "",
    "## Acceptance criteria",
    "",
    ...criteria.map((c) => `- [x] ${c}: THE dispatch oracle SHALL pass (evidence: test:test/dispatch.oracle.ts)`),
    "",
  ].join("\n");
}

/** Minimal closable forge/review-findings@2 report, own filename minute so chains order. */
function reviewDoc(rfcIds: string[], candidateSha: string, opts: { blockLevel?: string; minute?: string } = {}) {
  const minute = opts.minute ?? "10";
  const folder = "verifier-mod";
  const rel = `docs/reviews/code/${folder}/review-2026-12-22-14-${minute}-${folder}.md`;
  const blockLevel = opts.blockLevel ?? "pass";
  const ids = rfcIds.length === 1 ? `rfcId: ${rfcIds[0]}\n` : `rfcIds:\n${rfcIds.map((r) => `  - ${r}`).join("\n")}\n`;
  const body = `---
reviewId: REVIEW-CODE-2026-12-22-VERIFY-${minute}
date: 2026-12-22
reviewer:
  skill: fo-review
  isolation: subagent
  model: verifier
blockLevel: ${blockLevel}
findingsSchema: forge/review-findings@2
verdict: ${blockLevel === "pass" ? "approved" : "changes-requested"}
escalation: none
observations: []
diffRange: base...HEAD
candidateSha: ${candidateSha}
filesReviewed:
  - docs/correctness.yaml
${ids}contractSemantics: none
---

# verifier fixture review
`;
  return { rel, body };
}

function bindReview(f: GateFixture, rfcIds: string[], opts: { blockLevel?: string; minute?: string } = {}): string {
  const candidate = f.git(["rev-parse", "HEAD"]);
  const r = reviewDoc(rfcIds, candidate, opts);
  f.write(r.rel, r.body);
  f.commit(`review: bind ${rfcIds.join(", ")}`);
  return r.rel;
}

const gate = async (f: GateFixture, extra: { static?: boolean } = { static: true }): Promise<CorrectnessGateResult> => {
  const out = await runCorrectnessGate(f.root, { base: f.base, bundleDir: path.join(f.root, ".bundles"), ...extra });
  if (!out.ok) throw new Error(out.usageError);
  return out.result;
};

const corr03 = (r: CorrectnessGateResult) => r.violations.filter((v) => v.message.startsWith("CORR-03"));
/** CORR-03 violations naming `needle` (an RFC id or a manifest entry id). */
const corr03For = (r: CorrectnessGateResult, needle: string) => corr03(r).filter((v) => v.message.includes(needle));
const admitted = (r: CorrectnessGateResult, id: string) => (r.admittedBranchRfcs ?? []).find((a) => a.rfcId === id);

/** Branch adds `docs/rfcs/<file>` and references `refs` from the manifest. */
function branchAddRfc(
  f: GateFixture,
  opts: { id: string; status: string; criteria?: string[]; refs: string[]; file?: string },
): void {
  const file = opts.file ?? `docs/rfcs/${opts.id.toLowerCase()}-branch-added.md`;
  f.write(file, rfcDoc(opts.id, opts.status, opts.criteria ?? ["AC-1"]));
  f.write("docs/correctness.yaml", manifestWith(opts.refs.map((ref, i) => RFC_ENTRY(ref, `CM-verify-0${i + 1}`)).join("")));
  f.commit(`implement: ${opts.id}\n\nX-RFC: ${opts.id}`);
}

// ─── AC-1 ──────────────────────────────────────────────────────────────────

describe("RFC-0089 AC-1: a reviewed branch-added RFC is admitted and resolved at HEAD", () => {
  it("resolves the rfc-ac reference at HEAD and lists the RFC under admittedBranchRfcs (full gate run)", async () => {
    const f = session();
    branchAddRfc(f, { id: "RFC-0201", status: "accepted", criteria: ["AC-1", "AC-2"], refs: ["RFC-0201/AC-1", "RFC-0201/AC-2"] });
    const review = bindReview(f, ["RFC-0201"]);
    const r = await gate(f, {});
    expect(corr03(r)).toEqual([]);
    expect(r.status).toBe("pass");
    expect(r.admittedBranchRfcs).toEqual([{ rfcId: "RFC-0201", resolvedAt: "head-reviewed", review, refs: 2 }]);
  }, 90_000);

  it("admits an RFC already implemented at HEAD, and the command JSON carries the admission", async () => {
    const f = session();
    branchAddRfc(f, { id: "RFC-0202", status: "implemented", refs: ["RFC-0202/AC-1"] });
    bindReview(f, ["RFC-0202"]);
    const context = { workspaceRoot: f.root, logger: quiet, outputFormat: "json", dryRun: false } as unknown as ForgeRuntimeContext;
    const result = await runCorrectnessGateCommand(
      { argv: [], flags: { base: f.base, static: true } } as unknown as ForgeCommandInput,
      context,
    );
    const data = result.data as CorrectnessGateResult;
    expect(data.status).toBe("pass");
    expect(admitted(data, "RFC-0202")?.resolvedAt).toBe("head-reviewed");
  }, 90_000);

  it("control: admission does not invent criteria — an unknown AC of an admitted RFC still fails CORR-03", async () => {
    const f = session();
    branchAddRfc(f, { id: "RFC-0203", status: "accepted", refs: ["RFC-0203/AC-1", "RFC-0203/AC-9"] });
    bindReview(f, ["RFC-0203"]);
    const r = await gate(f);
    expect(r.status).toBe("fail");
    expect(corr03For(r, "CM-verify-02")[0]?.message).toMatch(/RFC-0203 declares no AC-9/);
    expect(corr03For(r, "CM-verify-01")).toEqual([]);
  }, 90_000);

  it("control: without branch-added references there is no admission output at all", async () => {
    const f = session();
    const r = await gate(f);
    expect(r.status).toBe("pass");
    expect(r.admittedBranchRfcs ?? []).toEqual([]);
  }, 90_000);
});

// ─── AC-2 ──────────────────────────────────────────────────────────────────

describe("RFC-0089 AC-2: a branch-added RFC that fails an admission condition fails CORR-03 naming it", () => {
  it("no review at all → CORR-03 'no closable independent review names it (FLOW-INT-21: …)'", async () => {
    const f = session();
    branchAddRfc(f, { id: "RFC-0211", status: "accepted", refs: ["RFC-0211/AC-1"] });
    const r = await gate(f);
    expect(r.status).toBe("fail");
    const v = corr03For(r, "RFC-0211");
    expect(v.length).toBeGreaterThan(0);
    expect(v[0]!.message).toMatch(/no closable independent review names it \(FLOW-INT-21: .+\)/);
    expect(admitted(r, "RFC-0211")).toBeUndefined();
  }, 90_000);

  it("a review naming a different RFC does not admit it", async () => {
    const f = session();
    branchAddRfc(f, { id: "RFC-0212", status: "accepted", refs: ["RFC-0212/AC-1"] });
    bindReview(f, ["RFC-0999"]);
    const r = await gate(f);
    expect(r.status).toBe("fail");
    expect(corr03For(r, "RFC-0212")[0]?.message).toMatch(/no closable independent review names it \(FLOW-INT-21:/);
    expect(admitted(r, "RFC-0212")).toBeUndefined();
  }, 90_000);

  it("a non-closable (blockLevel warn) review does not admit it", async () => {
    const f = session();
    branchAddRfc(f, { id: "RFC-0213", status: "accepted", refs: ["RFC-0213/AC-1"] });
    bindReview(f, ["RFC-0213"], { blockLevel: "warn" });
    const r = await gate(f);
    expect(r.status).toBe("fail");
    expect(corr03For(r, "RFC-0213")[0]?.message).toMatch(/no closable independent review names it \(FLOW-INT-21:/);
    expect(admitted(r, "RFC-0213")).toBeUndefined();
  }, 90_000);

  it("DNA-5: an RFC changed after its review is not admitted (stale review)", async () => {
    const f = session();
    branchAddRfc(f, { id: "RFC-0214", status: "accepted", criteria: ["AC-1"], refs: ["RFC-0214/AC-1"] });
    bindReview(f, ["RFC-0214"]);
    f.write("docs/rfcs/rfc-0214-branch-added.md", rfcDoc("RFC-0214", "accepted", ["AC-1", "AC-2"]));
    f.commit("session: edit RFC after review");
    const r = await gate(f);
    expect(r.status).toBe("fail");
    expect(corr03For(r, "RFC-0214")[0]?.message).toMatch(/no closable independent review names it \(FLOW-INT-21:/);
    expect(admitted(r, "RFC-0214")).toBeUndefined();
  }, 90_000);

  it("draft at HEAD → CORR-03 'not accepted at HEAD', whatever review exists", async () => {
    const f = session();
    branchAddRfc(f, { id: "RFC-0215", status: "draft", refs: ["RFC-0215/AC-1"] });
    bindReview(f, ["RFC-0215"]);
    const r = await gate(f);
    expect(r.status).toBe("fail");
    expect(corr03For(r, "RFC-0215")[0]?.message).toMatch(/not accepted at HEAD/);
    expect(admitted(r, "RFC-0215")).toBeUndefined();
  }, 90_000);

  it("RFC placed outside the base rfcsDir → CORR-03 'outside the base rfcsDir'", async () => {
    const f = session();
    branchAddRfc(f, { id: "RFC-0216", status: "accepted", refs: ["RFC-0216/AC-1"], file: "docs/elsewhere/rfc-0216-planted.md" });
    bindReview(f, ["RFC-0216"]);
    const r = await gate(f);
    expect(r.status).toBe("fail");
    expect(corr03For(r, "RFC-0216")[0]?.message).toMatch(/outside the base rfcsDir/);
    expect(admitted(r, "RFC-0216")).toBeUndefined();
  }, 90_000);

  it("a HEAD rebind of rfcsDir does not admit a planted RFC (CX-78) → 'outside the base rfcsDir'", async () => {
    const f = session();
    f.write("forge.yaml", f.read("forge.yaml").replace("paths: {}", "paths:\n  rfcsDir: docs/planted"));
    branchAddRfc(f, { id: "RFC-0217", status: "accepted", refs: ["RFC-0217/AC-1"], file: "docs/planted/rfc-0217-planted.md" });
    bindReview(f, ["RFC-0217"]);
    const r = await gate(f);
    expect(r.status).toBe("fail");
    expect(corr03For(r, "RFC-0217")[0]?.message).toMatch(/outside the base rfcsDir/);
    expect(admitted(r, "RFC-0217")).toBeUndefined();
  }, 90_000);
});

// ─── AC-3 ──────────────────────────────────────────────────────────────────

describe("RFC-0089 AC-3: a base RFC is never re-resolved at HEAD (CX-82/CX-83)", () => {
  /** Lands RFC-0221 (AC-1 only) on the integration base, then moves the base. */
  function withBaseRfc(file = "docs/rfcs/rfc-0221-on-base.md"): GateFixture {
    const f = makeGateFixture({ mode: "enforce", review: true });
    fixtures.push(f);
    f.write(file, rfcDoc("RFC-0221", "accepted", ["AC-1"]));
    f.commit("develop: land RFC-0221");
    const base = f.git(["rev-parse", "HEAD"]);
    (f as { base: string }).base = base;
    f.git(["checkout", "-q", "-b", "session/rfc-0089-ac3"]);
    return f;
  }

  it("control: a criterion that exists at the base resolves (no admission involved)", async () => {
    const f = withBaseRfc();
    f.write("docs/correctness.yaml", manifestWith(RFC_ENTRY("RFC-0221/AC-1", "CM-verify-01")));
    f.commit("session: reference base criterion");
    const r = await gate(f);
    expect(corr03(r)).toEqual([]);
    expect(r.status).toBe("pass");
    expect(admitted(r, "RFC-0221")).toBeUndefined();
  }, 90_000);

  it("HEAD adds AC-2 to a base RFC → CORR-03 for AC-2 even with a closable review naming the RFC", async () => {
    const f = withBaseRfc();
    f.write("docs/rfcs/rfc-0221-on-base.md", rfcDoc("RFC-0221", "accepted", ["AC-1", "AC-2"]));
    f.write(
      "docs/correctness.yaml",
      manifestWith(RFC_ENTRY("RFC-0221/AC-1", "CM-verify-01") + RFC_ENTRY("RFC-0221/AC-2", "CM-verify-02")),
    );
    f.commit("session: add a criterion to a base RFC\n\nX-RFC: RFC-0221");
    bindReview(f, ["RFC-0221"]);
    const r = await gate(f);
    expect(r.status).toBe("fail");
    expect(corr03For(r, "CM-verify-02")[0]?.message).toMatch(/RFC-0221 declares no AC-2/);
    expect(corr03For(r, "CM-verify-01")).toEqual([]);
    expect(admitted(r, "RFC-0221")).toBeUndefined();
  }, 90_000);

  it("a base RFC in the archive cannot be shadowed by a reviewed HEAD copy at the rfcsDir root", async () => {
    const f = withBaseRfc("docs/rfcs/archive/rfc-0221-archived.md");
    f.write("docs/rfcs/rfc-0221-shadow.md", rfcDoc("RFC-0221", "accepted", ["AC-1", "AC-2"]));
    f.write("docs/correctness.yaml", manifestWith(RFC_ENTRY("RFC-0221/AC-2", "CM-verify-02")));
    f.commit("session: plant a shadow copy\n\nX-RFC: RFC-0221");
    bindReview(f, ["RFC-0221"]);
    const r = await gate(f);
    expect(r.status).toBe("fail");
    expect(corr03For(r, "CM-verify-02")[0]?.message).toMatch(/RFC-0221 declares no AC-2/);
    expect(admitted(r, "RFC-0221")).toBeUndefined();
  }, 90_000);
});

// ─── AC-4 ──────────────────────────────────────────────────────────────────

describe("RFC-0089 AC-4: an unreadable git surface refuses admission (fail closed)", () => {
  const dropLooseObject = (f: GateFixture, rel: string) => {
    const sha = f.git(["rev-parse", `HEAD:${rel}`]);
    rmSync(path.join(f.root, ".git", "objects", sha.slice(0, 2), sha.slice(2)), { force: true });
  };

  it("control: the same branch is admitted while its objects are intact", async () => {
    const f = session();
    branchAddRfc(f, { id: "RFC-0231", status: "accepted", refs: ["RFC-0231/AC-1"] });
    bindReview(f, ["RFC-0231"]);
    const r = await gate(f);
    expect(r.status).toBe("pass");
    expect(admitted(r, "RFC-0231")).toBeDefined();
  }, 90_000);

  it("the review report blob is unreadable → no admission, the reference does not pass", async () => {
    const f = session();
    branchAddRfc(f, { id: "RFC-0232", status: "accepted", refs: ["RFC-0232/AC-1"] });
    const review = bindReview(f, ["RFC-0232"]);
    dropLooseObject(f, review);
    const r = await gate(f);
    expect(r.status).toBe("fail");
    expect(admitted(r, "RFC-0232")).toBeUndefined();
    expect(corr03For(r, "RFC-0232").length).toBeGreaterThan(0);
  }, 90_000);

  it("the RFC blob at HEAD is unreadable → no admission, CORR-03 carries the reason, gate fails closed", async () => {
    const f = session();
    branchAddRfc(f, { id: "RFC-0233", status: "accepted", refs: ["RFC-0233/AC-1"] });
    bindReview(f, ["RFC-0233"]);
    dropLooseObject(f, "docs/rfcs/rfc-0233-branch-added.md");
    const r = await gate(f);
    expect(r.status).toBe("fail");
    expect(admitted(r, "RFC-0233")).toBeUndefined();
    const v = corr03For(r, "RFC-0233");
    expect(v.length).toBeGreaterThan(0);
    expect(v[0]!.message).toMatch(/unreadable|fail closed/);
  }, 90_000);
});

// ─── AC-5 ──────────────────────────────────────────────────────────────────

describe("RFC-0089 AC-5: one branch drafts, accepts, implements, stamps and reviews a promoting RFC", () => {
  it("rfc.implement.stamp and the integration correctness gate both pass on that branch (F-0143 pin)", async () => {
    const f = session();
    const file = "docs/rfcs/rfc-0241-same-branch.md";
    const promotes = "promotes: [AC-1]";
    // kind: policy — RFC-IMP-08 demands acceptance probes of post-cutoff contract RFCs, which is orthogonal to AC-5.
    // draft
    f.write(file, rfcDoc("RFC-0241", "draft", ["AC-1"], promotes, "policy"));
    f.commit("rfc: draft RFC-0241");
    // accept
    f.write(file, rfcDoc("RFC-0241", "accepted", ["AC-1"], promotes, "policy"));
    f.commit("rfc: accept RFC-0241");
    // implement — the promoted criterion gets its rfc-ac manifest entry on the branch
    f.write("docs/correctness.yaml", manifestWith(RFC_ENTRY("RFC-0241/AC-1", "CM-verify-01")));
    const implementation = f.commit("implement: RFC-0241 manifest entry\n\nX-RFC: RFC-0241");
    // independent review of the implementation
    bindReview(f, ["RFC-0241"], { minute: "10" });

    // stamp
    const context = { workspaceRoot: f.root, logger: quiet, outputFormat: "json", dryRun: false } as unknown as ForgeRuntimeContext;
    const stamp = await runRfcImplementStamp(
      { argv: [], flags: { id: "RFC-0241", "implementation-commit": implementation } } as unknown as ForgeCommandInput,
      context,
    );
    const rules = (stamp.data?.violations ?? []).map((v: { rule: string; message?: string }) => `${v.rule}: ${v.message ?? ""}`);
    expect(rules.filter((r) => r.startsWith("RFC-IMP-16"))).toEqual([]);
    expect(rules).toEqual([]);
    expect(stamp.exitCode).toBe(0);
    expect(f.read(file)).toMatch(/^status:\s*implemented\s*$/m);
    f.commit("rfc: stamp RFC-0241 implemented");
    // closing review over the post-stamp HEAD
    bindReview(f, ["RFC-0241"], { minute: "20" });

    const r = await gate(f, {});
    expect(corr03(r)).toEqual([]);
    expect(r.status).toBe("pass");
    expect(admitted(r, "RFC-0241")).toMatchObject({ rfcId: "RFC-0241", resolvedAt: "head-reviewed", refs: 1 });
  }, 180_000);
});
