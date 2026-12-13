/* W01 completion evidence and publish tests. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import type { ForgeRuntimeContext } from "../../../src/types.ts";
import type { ContractNode, EvidenceRecord } from "../../../src/contract/types.ts";
import { createEvidenceStore } from "../../../src/contract/evidence-store.ts";
import { runComplete } from "./complete.ts";
import { writeLease, hashLeaseToken, readLease } from "../lease.ts";
import { completionEvidenceClass, programPacketCompletionSchema } from "../schemas.ts";
import { openWorkEvidenceStore, recomputeWorkEvidenceKey, writeWorkIndexEntry, type WorkTarget } from "../../rfc/work-target.ts";

let root: string;

function git(...args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
}

function write(rel: string, content: string): void {
  const file = join(root, rel);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, content);
}

function commit(message: string): string {
  execFileSync("git", ["-C", root, "add", "."], { stdio: "ignore" });
  execFileSync("git", ["-C", root, "commit", "-m", message, "-m", "X-RFC: RFC-0001"], { stdio: "ignore" });
  return git("rev-parse", "HEAD");
}

function ctx(nodes: ContractNode[]): ForgeRuntimeContext {
  return {
    workspaceRoot: root,
    outputFormat: "json",
    logger: { info() {}, warn() {}, error() {}, success() {}, section() {} },
    commandRegistry: {
      listContractRegistrations: () => nodes.map((node) => ({ pluginId: "forge-astro", node, execute: async () => ({ status: "pass" }) })),
    },
  } as unknown as ForgeRuntimeContext;
}

const node: ContractNode = {
  id: "forge-astro.scan.stable-key",
  kind: "oracle",
  owner: "forge-astro",
  inputs: [
    { kind: "git-ref", ref: "candidate" },
    { kind: "file-content", path: "packages/forge-astro/src/commands/modernize-scan.ts" },
    { kind: "file-content", path: "packages/forge-astro/src/mwg/scan.ts" },
    { kind: "environment", keys: ["FORGE_WORK_SUBJECT"] },
  ],
  substrate: "execution",
  severity: "blocking",
  executorRef: "scan-stable-key",
  executorVersion: "2.0.0",
  dependsOn: [],
  cachePolicy: "content-addressed",
  description: "test oracle",
};

interface Fixture {
  base: string;
  seal: string;
  candidate: string;
  tree: string;
  token: string;
}

function seedProgram(packetTransform: (packet: string) => string = (x) => x): Fixture {
  execFileSync("git", ["init", "-b", "main", root], { stdio: "ignore" });
  git("config", "user.name", "W01");
  git("config", "user.email", "w01@example.com");
  write(".gitignore", ".forge/\n");
  write("packages/forge-astro/src/commands/modernize-scan.ts", "// scan command v1\n");
  write("packages/forge-astro/src/mwg/scan.ts", "// scan implementation v1\n");
  write("docs/rfcs/rfc-0001-work.md", "---\nid: RFC-0001\nstatus: accepted\n---\n");
  const rfcHash = createHash("sha256").update(readFileSync(join(root, "docs/rfcs/rfc-0001-work.md"))).digest("hex");
  write("docs/plans/rfc-0001/program.yaml", `schema: forge/program@1
program: RFC-0001
title: Work pilot
state: executing
currentPacket: "001"
steward: human:owner
sequential: true
parallelism: 1
packets:
  - order: 0
    packetId: "001"
    file: 001.md
    state: sealed
    governingDecision: RFC-0001
    decisionKind: rfc
    resolvedRfc: RFC-0001
    dependsOnPacket: null
    baseCommit: null
    sealCommit: null
    completion: null
`);
  write("docs/plans/rfc-0001/001.md", packetTransform(`---
schema: forge/program-packet@1
program: RFC-0001
packetId: "001"
state: sealed
governingDecision: RFC-0001
decisionKind: rfc
resolvedRfc: RFC-0001
dependsOnPacket: null
baseCommit: null
steward: human:owner
normativeSources:
  - path: docs/rfcs/rfc-0001-work.md
    sha256: ${rfcHash}
allowedFiles:
  - packages/forge-astro/src/**
forbiddenFiles:
  - packages/forge-astro/src/contracts/**
permittedTransitionDiagnostics: []
requiredValidations:
  - command: astro.scan.stable-key
    expectedStatus: pass
    expectedDiagnostics: []
work:
  goal: Stable scan keys.
  proof:
    - command: astro.scan.stable-key
      nodeId: forge-astro.scan.stable-key
---
`));
  const base = commit("base fixture");
  for (const rel of ["docs/plans/rfc-0001/program.yaml", "docs/plans/rfc-0001/001.md"]) {
    write(rel, readFileSync(join(root, rel), "utf8").replaceAll("baseCommit: null", `baseCommit: ${base}`));
  }
  const seal = commit("seal packet");
  const token = "test-lease-token";
  writeLease(root, "RFC-0001", {
    schema: "forge/program-packet-lease@1",
    program: "RFC-0001",
    packetId: "001",
    phase: "execution",
    actor: "agent:executor",
    baseCommit: seal,
    sealCommit: seal,
    tokenHash: hashLeaseToken(token),
    startedAt: new Date().toISOString(),
    heartbeatAt: new Date().toISOString(),
    timeoutSeconds: 3600,
  });
  write("packages/forge-astro/src/commands/modernize-scan.ts", "// scan command v2 — candidate implementation\n");
  const candidate = commit("implement candidate");
  return { base, seal, candidate, tree: git("rev-parse", `${candidate}^{tree}`), token };
}

async function seedEvidence(fixture: Fixture, verdict: "pass" | "fail" | "uncacheable-pass" = "pass", artifactOverride?: string): Promise<{ artifact: string; evidenceKey: string }> {
  const product = root.split("/").filter(Boolean).pop()!;
  const store = await openWorkEvidenceStore(root, product);
  if (!store) throw new Error("store unavailable");
  const target = {
    product,
    branch: "main",
    candidate: fixture.candidate,
    tree: fixture.tree,
    seal: fixture.seal,
    program: "RFC-0001",
    packetId: "001",
    packetPath: "docs/plans/rfc-0001/001.md",
    packet: {
      allowedFiles: ["packages/forge-astro/src/**"],
      forbiddenFiles: ["packages/forge-astro/src/contracts/**"],
    },
  } as WorkTarget;
  const evidenceKey = await recomputeWorkEvidenceKey(root, node, target);
  if (!evidenceKey) throw new Error("evidence key unavailable");
  const artifact = store.writeArtifact(JSON.stringify({
    schema: "forge/work-witness@1",
    nodeId: node.id,
    oracleVersion: "test-oracle@1",
    fixtureDigest: "a".repeat(64),
    candidate: fixture.candidate,
    rfc: "RFC-0001",
    packet: "001",
    tree: fixture.tree,
    seal: fixture.seal,
    expected: "expected",
    actual: verdict === "pass" ? "expected" : "actual",
    outcome: verdict === "pass" ? "pass" : "fail",
  }));
  if (artifactOverride) {
    const raw = store.readArtifact(artifact);
    if (!raw) throw new Error("artifact missing");
    // Corrupt by writing a different blob at a different address, then point the record there.
  }
  const record: EvidenceRecord = {
    schema: "forge:evidence/v1",
    key: evidenceKey,
    nodeId: node.id,
    inputFingerprint: { nodeId: node.id, digest: "0".repeat(64), inputs: {}, computedAt: new Date().toISOString() },
    verdict: verdict === "pass" ? { status: "pass" } : verdict === "fail" ? { status: "fail", violations: [{ ruleId: "X", message: "mismatch", severity: "blocking" }] } : { status: "uncacheable-pass" },
    executorVersion: node.executorVersion,
    startedAt: new Date().toISOString(),
    durationMs: 1,
    changeUnitId: "test",
    artifactRefs: [artifact],
  };
  store.write(record);
  await writeWorkIndexEntry(root, product, { nodeId: node.id, candidate: fixture.candidate, tree: fixture.tree, seal: fixture.seal, evidenceKey, artifact });
  return { artifact, evidenceKey };
}

function completeArgs(fixture: Fixture, extra: Record<string, unknown> = {}) {
  return {
    argv: [],
    flags: {
      program: "RFC-0001",
      packet: "001",
      steward: "human:owner",
      "lease-token": fixture.token,
      "implementation-head": fixture.candidate,
      ...extra,
    },
  } as never;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "forge-complete-w01-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("W01 completion evidence", () => {
  it("refuses when no eligible verifier pass exists and writes nothing", async () => {
    const fixture = seedProgram();
    const beforeManifest = readFileSync(join(root, "docs/plans/rfc-0001/program.yaml"), "utf8");
    const result = await runComplete(completeArgs(fixture), ctx([node]));
    expect(result.exitCode).toBe(1);
    expect(result.data?.violations[0]?.rule).toBe("PROGRAM-PACKET-12");
    expect(readFileSync(join(root, "docs/plans/rfc-0001/program.yaml"), "utf8")).toBe(beforeManifest);
    expect(readLease(root, "RFC-0001", "001")).not.toBeNull();
    expect(() => readFileSync(join(root, "docs/plans/rfc-0001/completions/001.json"), "utf8")).toThrow();
  });

  it("refuses a failing verdict without mutating manifest or lease", async () => {
    const fixture = seedProgram();
    await seedEvidence(fixture, "fail");
    const beforeManifest = readFileSync(join(root, "docs/plans/rfc-0001/program.yaml"), "utf8");
    const result = await runComplete(completeArgs(fixture), ctx([node]));
    expect(result.exitCode).toBe(1);
    expect(result.data?.violations[0]?.message).toContain("lacks a current eligible verifier pass");
    expect(readFileSync(join(root, "docs/plans/rfc-0001/program.yaml"), "utf8")).toBe(beforeManifest);
    expect(readLease(root, "RFC-0001", "001")).not.toBeNull();
  });

  it("completes with sha256 witness artifact digests and advances once", async () => {
    const fixture = seedProgram();
    const evidence = await seedEvidence(fixture, "pass");
    const result = await runComplete(completeArgs(fixture), ctx([node]));
    expect(result.exitCode).toBe(0);
    expect(result.data?.filesModified.sort()).toEqual(["docs/plans/rfc-0001/completions/001.json", "docs/plans/rfc-0001/program.yaml"].sort());
    const completion = JSON.parse(readFileSync(join(root, "docs/plans/rfc-0001/completions/001.json"), "utf8")) as { validations: Array<{ command: string; evidenceDigest: string }>; implementationHead: string };
    expect(completion.implementationHead).toBe(fixture.candidate);
    expect(completion.validations).toEqual([{ command: "astro.scan.stable-key", status: "pass", evidenceDigest: `sha256:${evidence.artifact}` }]);
    const manifest = parseYaml(readFileSync(join(root, "docs/plans/rfc-0001/program.yaml"), "utf8")) as { state: string; packets: Array<{ state: string; completion: string }> };
    expect(manifest.state).toBe("complete");
    expect(manifest.packets[0]?.state).toBe("completed");
    expect(manifest.packets[0]?.completion).toBe(fixture.candidate);
    expect(readLease(root, "RFC-0001", "001")).toBeNull();
  });

  it("an identical retry after interruption finishes lease cleanup without a second logical completion", async () => {
    const fixture = seedProgram();
    await seedEvidence(fixture, "pass");
    const first = await runComplete(completeArgs(fixture), ctx([node]));
    expect(first.exitCode).toBe(0);
    const completionBytes = readFileSync(join(root, "docs/plans/rfc-0001/completions/001.json"), "utf8");
    const manifestBytes = readFileSync(join(root, "docs/plans/rfc-0001/program.yaml"), "utf8");
    // Recreate the same lease to model interruption after the manifest write
    // but before lease cleanup. The retry must recognize byte-identical files.
    writeLease(root, "RFC-0001", {
      schema: "forge/program-packet-lease@1",
      program: "RFC-0001",
      packetId: "001",
      phase: "execution",
      actor: "agent:executor",
      baseCommit: fixture.seal,
      sealCommit: fixture.seal,
      tokenHash: hashLeaseToken(fixture.token),
      startedAt: new Date().toISOString(),
      heartbeatAt: new Date().toISOString(),
      timeoutSeconds: 3600,
    });
    const retry = await runComplete(completeArgs(fixture), ctx([node]));
    expect(retry.exitCode).toBe(0);
    expect(readFileSync(join(root, "docs/plans/rfc-0001/completions/001.json"), "utf8")).toBe(completionBytes);
    expect(readFileSync(join(root, "docs/plans/rfc-0001/program.yaml"), "utf8")).toBe(manifestBytes);
    expect(readLease(root, "RFC-0001", "001")).toBeNull();
  });

  it("simultaneous completions produce one winner and no second mutation", async () => {
    const fixture = seedProgram();
    await seedEvidence(fixture, "pass");
    const [a, b] = await Promise.all([
      runComplete(completeArgs(fixture), ctx([node])),
      runComplete(completeArgs(fixture), ctx([node])),
    ]);
    const exits = [a.exitCode, b.exitCode].sort();
    expect(exits).toEqual([0, 1]);
    const completion = JSON.parse(readFileSync(join(root, "docs/plans/rfc-0001/completions/001.json"), "utf8")) as { implementationHead: string };
    expect(completion.implementationHead).toBe(fixture.candidate);
    expect(readLease(root, "RFC-0001", "001")).toBeNull();
  });
  it("W12: refuses an unknown legacy validation label with UNBOUND_VALIDATION and writes nothing", async () => {
    const dropWorkAndRename = (packet: string): string =>
      packet
        .replace("astro.scan.stable-key\n", "astro.scan.no-such-oracle\n")
        .replace(/work:[\s\S]*$/, "---\n")
        .replace("requiredValidations:\n  - command: astro.scan.stable-key", "requiredValidations:\n  - command: astro.scan.no-such-oracle");
    const fixture = seedProgram(dropWorkAndRename);
    const result = await runComplete(completeArgs(fixture), ctx([node]));
    expect(result.exitCode).toBe(1);
    expect(JSON.stringify(result)).toContain("UNBOUND_VALIDATION");
    expect(() => readFileSync(join(root, "docs/plans/rfc-0001/completions/001.json"), "utf8")).toThrow();
  });

  it("W12: a known legacy label without a work block still requires a live verified binding", async () => {
    const dropWork = (packet: string): string => packet.replace(/work:[\s\S]*$/, "---\n");
    const fixture = seedProgram(dropWork);

    // No witness — the legacy label resolves to the namespaced node but the
    // binding must be a current eligible pass, not the historical label alone.
    const refused = await runComplete(completeArgs(fixture), ctx([node]));
    expect(refused.exitCode).toBe(1);
    expect(JSON.stringify(refused)).toContain("lacks a current eligible verifier pass");

    await seedEvidence(fixture, "pass");
    const completed = await runComplete(completeArgs(fixture), ctx([node]));
    expect(completed.exitCode).toBe(0);
    const report = JSON.parse(readFileSync(join(root, "docs/plans/rfc-0001/completions/001.json"), "utf8"));
    expect(report.validations[0].evidenceDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("W12: a pre-W01 report without digests stays readable and classifies legacy-unverified", () => {
    const legacy = {
      schema: "forge/program-packet-completion@1",
      program: "RFC-0001",
      packetId: "001",
      baseCommit: "a".repeat(40),
      sealCommit: "b".repeat(40),
      implementationCommits: ["c".repeat(40)],
      implementationHead: "c".repeat(40),
      changedFiles: ["packages/forge-astro/src/commands/modernize-scan.ts"],
      validations: [{ command: "astro.scan.stable-key", status: "pass" }],
      remainingTransitionDiagnostics: [],
      unexpectedDiagnostics: [],
      recoveryStatus: "not-applicable",
      cleanTrees: true,
      completedBy: "human:owner",
    };
    const parsed = programPacketCompletionSchema.parse(legacy);
    expect(completionEvidenceClass(parsed.validations[0]!)).toBe("legacy-unverified");
    expect(
      completionEvidenceClass({ evidenceDigest: `sha256:${"d".repeat(64)}` }),
    ).toBe("verified");
  });

});
