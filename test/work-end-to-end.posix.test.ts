/* W01 disposable-consumer registry-level proof. */
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { parse as yamlParse } from "yaml";
import { describe, expect, it } from "vitest";

import { hashLeaseToken, writeLease } from "../os/program/lease.ts";

const execFileAsync = promisify(execFile);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(packageRoot, "bin", "cli.ts");
const astroPlugin = resolve(packageRoot, "..", "forge-astro");

interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
  json: Record<string, unknown> | null;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function git(root: string, ...args: string[]): string {
  const out = execFileAsync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  return out.then((r) => r.stdout.trim()) as never;
}

async function gitAsync(root: string, ...args: string[]): Promise<string> {
  return (await execFileAsync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 })).stdout.trim();
}

async function commit(root: string, message: string): Promise<string> {
  await gitAsync(root, "add", "-A");
  await gitAsync(root, "commit", "-m", message, "-m", "X-RFC: RFC-0001");
  return gitAsync(root, "rev-parse", "HEAD");
}

function parseJsonEnvelope(stdout: string): Record<string, unknown> | null {
  const start = stdout.search(/^\s*\{/m);
  if (start < 0) return null;
  try { return JSON.parse(stdout.slice(start)) as Record<string, unknown>; } catch { return null; }
}

async function runCli(root: string, args: string[]): Promise<CliRun> {
  try {
    const result = await execFileAsync(process.execPath, [cli, ...args, "--json"], {
      cwd: root,
      encoding: "utf8",
      timeout: 120000,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, NODE_OPTIONS: "" },
    });
    return { code: 0, stdout: result.stdout, stderr: result.stderr, json: parseJsonEnvelope(result.stdout) };
  } catch (error) {
    const err = error as { code?: number | null; stdout?: string; stderr?: string; message?: string; signal?: string; killed?: boolean };
    let json: Record<string, unknown> | null = null;
    json = parseJsonEnvelope(err.stdout ?? "");
    return { code: err.code ?? 1, stdout: err.stdout ?? "", stderr: err.stderr ?? "", json };
  }
}

async function work(root: string): Promise<Record<string, unknown>> {
  const run = await runCli(root, ["rfc.pipeline.status", "--id", "RFC-0001", "--work", "--branch", "main"]);
  expect(run.stderr).not.toContain("plugin");
  expect(run.code).toBe(0);
  expect(run.json).not.toBeNull();
  return run.json!["work"] as Record<string, unknown>;
}

function write(root: string, rel: string, content: string): void {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

async function seedConsumer(root: string, questionYaml = ""): Promise<{ seal: string; token: string; scanSource: string }> {
  await gitAsync(root, "init", "-b", "main");
  await gitAsync(root, "config", "user.name", "W01");
  await gitAsync(root, "config", "user.email", "w01@example.com");
  mkdirSync(join(root, "packages/forge-astro/src"), { recursive: true });
  cpSync(join(astroPlugin, "src", "mwg"), join(root, "packages/forge-astro/src/mwg"), { recursive: true });
  mkdirSync(join(root, "packages/forge-astro/src/commands"), { recursive: true });
  const scanSource = readFileSync(join(astroPlugin, "src", "commands", "modernize-scan.ts"), "utf8");
  write(root, "packages/forge-astro/src/commands/modernize-scan.ts", "// baseline scan command — replaced by the packet implementation\n");
  write(root, "src/a.astro", "<div>x</div>\n");
  write(root, ".gitignore", ".forge/\n");
  write(root, "forge.yaml", `schema: forge/config@1
project:
  name: disposable-w01
paths: {}
bindings:
  schema: forge/bindings@1
  commands: {}
  paths:
    reviewsDir: docs/reviews
plugins:
  - ${JSON.stringify(astroPlugin)}
`);
  const probe = "  - probe: file-exists\n    path: packages/forge-astro/src/commands/modernize-scan.ts\n    criterion: AC-1";
  const rfc = `---
id: RFC-0001
title: Stable modernization scan keys
status: accepted
kind: command
scope: workspace
owners:
  - architecture
createdAt: 2026-10-01
updatedAt: 2026-10-01
enhancedAt: 2026-10-02
acceptance:
${probe}
---

# RFC-0001

## Context

A consumer can recognize the same finding on a second modernization scan.

## Acceptance criteria

- [x] AC-1: The scan implementation SHALL exist (evidence: test: packages/forge/test/work-end-to-end.posix.test.ts)
`;
  write(root, "docs/rfcs/rfc-0001-stable-scan-keys.md", rfc);
  write(root, "docs/audits/audit-rfc-0001.md", "# audit\n");
  write(root, "docs/plans/plan-rfc-0001.md", "# plan\n");
  const rfcHash = sha256(rfc);
  write(root, "docs/plans/rfc-0001/program.yaml", `schema: forge/program@1
program: RFC-0001
title: Stable scan keys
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
  write(root, "docs/plans/rfc-0001/001.md", `---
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
  - path: docs/rfcs/rfc-0001-stable-scan-keys.md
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
  goal: A consumer can recognize the same finding on a second modernization scan.
  proof:
    - command: astro.scan.stable-key
      nodeId: forge-astro.scan.stable-key
${questionYaml}---
`);
  const base = await commit(root, "chore: prepare RFC-0001 packet fixture");
  for (const rel of ["docs/plans/rfc-0001/program.yaml", "docs/plans/rfc-0001/001.md"]) {
    write(root, rel, readFileSync(join(root, rel), "utf8").replaceAll("baseCommit: null", `baseCommit: ${base}`));
  }
  const seal = await commit(root, "chore: seal RFC-0001 packet 001");
  const token = "w01-lease-token";
  const now = new Date().toISOString();
  writeLease(root, "RFC-0001", {
    schema: "forge/program-packet-lease@1",
    program: "RFC-0001",
    packetId: "001",
    phase: "execution",
    actor: "agent:executor",
    baseCommit: seal,
    sealCommit: seal,
    tokenHash: hashLeaseToken(token),
    startedAt: now,
    heartbeatAt: now,
    timeoutSeconds: 3600,
  });
  return { seal, token, scanSource };
}

describe("W01 disposable consumer end-to-end", () => {
  it("drives verify, repair, retry, completion, review, stamp, restart, and attribution from durable state", async () => {
    expect(existsSync(join(astroPlugin, "dist", "contracts", "scan-stable-key.js"))).toBe(true);
    const root = mkdtempSync(join(tmpdir(), "forge-w01-consumer-"));
    try {
      const fixture = await seedConsumer(root);

      const buggy = fixture.scanSource.replace("rawFindings.map((f) => ({ ...f, path: stagedToOriginal.get(f.path) ?? f.path }))", "rawFindings");
      expect(buggy).not.toBe(fixture.scanSource);
      write(root, "packages/forge-astro/src/commands/modernize-scan.ts", buggy);
      const candidateA = await commit(root, "feat: implement RFC-0001 stable scan keys");

      const projectedTools: string[][] = [];
      const recordTools = (v: Record<string, unknown>): void => {
        if (Array.isArray(v["tools"])) projectedTools.push([...(v["tools"] as string[])]);
      };

      let view = await work(root);
      recordTools(view);
      expect(view["action"]).toBe("verify");
      expect(view["subject"]).toMatchObject({ candidate: candidateA });
      expect(view["allowedFiles"]).toEqual(["packages/forge-astro/src/**"]);
      expect((view["tools"] as string[]).includes("rfc.work.verify")).toBe(true);
      recordTools(view);

      const verifyA = await runCli(root, ["rfc.work.verify", "--id", "RFC-0001", "--branch", "main", "--candidate", candidateA]);
      expect(verifyA.code).toBe(1);
      expect(String((verifyA.json?.["obligations"] as Array<Record<string, unknown>>)?.[0]?.["verdict"])).toBe("fail");

      view = await work(root);
      recordTools(view);
      expect(view["action"]).toBe("repair");
      const obligationA = (view["obligations"] as Array<Record<string, unknown>>)[0]!;
      const observedA = obligationA["observed"] as Record<string, unknown>;
      expect(observedA["expected"]).toBe("41e4f918e3e9a4ff10ea");
      expect(observedA["actual"]).not.toBe(observedA["expected"]);
      expect(observedA["actual"]).not.toBe(observedA["repeated"]);

      write(root, "packages/forge-astro/src/commands/modernize-scan.ts", fixture.scanSource);
      const candidateB = await commit(root, "feat: implement RFC-0001 stable scan keys");
      view = await work(root);
      recordTools(view);
      expect(view["action"]).toBe("verify");
      expect(view["subject"]).toMatchObject({ candidate: candidateB });

      const verifyB1 = await runCli(root, ["rfc.work.verify", "--id", "RFC-0001", "--branch", "main", "--candidate", candidateB]);
      expect(verifyB1.code).toBe(0);
      const verifyB2 = await runCli(root, ["rfc.work.verify", "--id", "RFC-0001", "--branch", "main", "--candidate", candidateB]);
      expect(verifyB2.code).toBe(0);
      const rows1 = verifyB1.json?.["obligations"] as Array<Record<string, unknown>>;
      const rows2 = verifyB2.json?.["obligations"] as Array<Record<string, unknown>>;
      expect(rows1[0]?.["evidenceKey"]).toBe(rows2[0]?.["evidenceKey"]);
      expect(rows2[0]?.["reused"]).toBe(true);

      view = await work(root);
      recordTools(view);
      expect(view["action"]).toBe("complete-packet");
      const obligationB = (view["obligations"] as Array<Record<string, unknown>>)[0]!;
      const observedB = obligationB["observed"] as Record<string, unknown>;
      expect(observedB["actual"]).toBe("41e4f918e3e9a4ff10ea");
      expect(observedB["repeated"]).toBe("41e4f918e3e9a4ff10ea");
      expect(observedB["returnedPath"]).toBe("src/a.astro");
      const witnessArtifact = rows1[0]?.["evidenceKey"] ? readFileSync(join(root, ".git", "forge", "work-evidence", basename(root), "work-index.json"), "utf8") : "";
      expect(witnessArtifact).toContain(String(rows1[0]?.["evidenceKey"]));

      const complete = await runCli(root, ["rfc.work.complete", "--id", "RFC-0001", "--branch", "main", "--candidate", candidateB, "--steward", "human:owner", "--lease-token", fixture.token]);
      expect(complete.code).toBe(0);
      const completion = JSON.parse(readFileSync(join(root, "docs/plans/rfc-0001/completions/001.json"), "utf8")) as { implementationHead: string; validations: Array<{ evidenceDigest: string }> };
      expect(completion.implementationHead).toBe(candidateB);
      expect(completion.validations[0]?.evidenceDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
      // W16: the completion resolves to B's witness — the digest names a real
      // content-addressed artifact whose bytes hash to the same digest and
      // whose binding names candidate B.
      const witnessDigest = completion.validations[0]!.evidenceDigest.replace(/^sha256:/, "");
      const artifactPath = join(root, ".git", "forge", "work-evidence", basename(root), "artifacts", witnessDigest.slice(0, 2), witnessDigest);
      const artifactBytes = readFileSync(artifactPath);
      expect(createHash("sha256").update(artifactBytes).digest("hex")).toBe(witnessDigest);
      expect(artifactBytes.toString("utf8")).toContain(candidateB);
      await commit(root, "chore: complete RFC-0001 packet 001");

      view = await work(root);
      recordTools(view);
      expect(view["action"]).toBe("review");

      const premature = await runCli(root, ["rfc.implement.stamp", "--id", "RFC-0001", "--branch", "main", "--implementation-commit", candidateB]);
      expect(premature.code).toBe(1);
      expect(premature.stdout + premature.stderr).toContain("RFC-IMP-17");

      const reviewDir = join(root, "docs/reviews/code/packages-forge-astro");
      const dispatchDir = join(root, "docs/reviews/dispatch");
      mkdirSync(reviewDir, { recursive: true });
      mkdirSync(dispatchDir, { recursive: true });
      const receipt = `schema: forge/review-dispatch@1\ndispatchId: fixture-dispatch\nbackend: opencode\nbinary: /fixture/opencode\nmodel: opencode-go/fixture\ncwd: ${root}\npromptSha256: ${sha256("prompt")}\nstdoutSha256: ${sha256("stdout")}\nstderrSha256: ${sha256("stderr")}\nstartedAt: 2026-12-12T12:00:00.000Z\nfinishedAt: 2026-12-12T12:00:01.000Z\ndurationMs: 1000\npermissionOverlaySha256: ${sha256("overlay")}\noutcome: execution-failed\nexitCode: 1\nerror: fixture dispatch failure\n`;
      writeFileSync(join(dispatchDir, "fixture.yaml"), receipt);
      writeFileSync(join(reviewDir, "review-2026-12-12-12-00-packages-forge-astro.md"), `---
reviewId: REVIEW-CODE-2026-12-12-01
date: 2026-12-12
reviewer:
  skill: fo-review
  isolation: subagent
  backend: platform-native
  model: fixture-reviewer
  dispatchReceipt: docs/reviews/dispatch/fixture.yaml
  dispatchReceiptSha256: ${sha256(receipt)}
blockLevel: pass
verdict: approved
escalation: none
findingsSchema: forge/review-findings@2
observations: []
diffRange: ${fixture.seal}...HEAD
candidateSha: ${candidateB}
filesReviewed:
  - packages/forge-astro/src/commands/modernize-scan.ts
rfcId: RFC-0001
contractSemantics: none
---

# fixture independent review
`);
      await commit(root, "review: RFC-0001 independent evidence");
      view = await work(root);
      recordTools(view);
      expect(view["action"]).toBe("stamp");

      const stamp = await runCli(root, ["rfc.implement.stamp", "--id", "RFC-0001", "--branch", "main", "--implementation-commit", candidateB]);
      expect(stamp.stdout + stamp.stderr).not.toContain("RFC-IMP-17");
      expect(stamp.code).toBe(0);
      await gitAsync(root, "add", "docs/rfcs", "docs/metrics");
      await gitAsync(root, "commit", "-m", "chore: stamp RFC-0001 implemented", "-m", "X-RFC: RFC-0001");
      view = await work(root);
      recordTools(view);
      expect(view["action"]).toBe("done");
      expect(view["disposition"]).toBe("implemented");

      // W16: no projection ever offers a topology-denied tool — exposures are
      // exactly the work-transition capabilities.
      const allowedTools = new Set(["read-diagnostic", "read-disposition", "pipeline-prepare", "edit-scoped", "rfc.work.verify", "rfc.work.complete", "independent-review", "rfc.implement.stamp"]);
      expect(projectedTools.length).toBeGreaterThanOrEqual(6);
      for (const tools of projectedTools) {
        for (const tool of tools) {
          expect(allowedTools.has(tool), `topology-denied or unknown tool exposed: ${tool}`).toBe(true);
        }
      }

      mkdirSync(join(root, "docs/sessions"), { recursive: true });
      for (const [id, command] of [["aaaa01", "mission.reconcile"], ["aaaa02", "mission.reconcile"]] as const) {
        write(root, `docs/sessions/2026-10-30-12-00-00-${id}.md`, `---\nid: ${id}\nverdict: green\ntaskKind: reconcile\ncommands: [${command}]\ndate: 2026-10-30\n---\nbody\n`);
      }
      expect((await runCli(root, ["trajectory.index"])).code).toBe(0);
      const recall = await runCli(root, ["trajectory.recall", "--task", "reconcile"]);
      expect(recall.code).toBe(0);
      const recallId = String(recall.json?.["recallId"]);
      const units = recall.json?.["units"] as Array<Record<string, unknown>>;
      expect(units.length).toBeGreaterThanOrEqual(2);
      const artifactDigest = completion.validations[0]!.evidenceDigest.replace(/^sha256:/, "");
      const outcome = await runCli(root, ["trajectory.outcome.record", "--recall", recallId, "--unit", String(units[0]!["id"]), "--action", `RFC-0001/001/repair/${candidateB}`, "--evidence", artifactDigest, "--helped"]);
      expect(outcome.code).toBe(0);
      expect((await runCli(root, ["trajectory.index"])).code).toBe(0);
      const unitsYaml = readFileSync(join(root, "docs/.index/trajectory/units.yaml"), "utf8");
      const rebuilt = yamlParse(unitsYaml) as {
        indexVersion: number;
        units: Array<{ id: string; usedBy: { recalled: number; helped: number; hurt: number } }>;
      };
      expect(rebuilt.indexVersion).toBe(2);
      const usedUnit = rebuilt.units.find((u) => u.id === String(units[0]!["id"]));
      const otherUnit = rebuilt.units.find((u) => u.id !== String(units[0]!["id"]));
      // W15: the rebuild from durable journals converges with the live index —
      // recall exposure counts on both units, but only the explicitly used
      // repair tip gains helped weight; the unreturned unit stays untouched.
      expect(usedUnit?.usedBy.recalled).toBe(1);
      expect(usedUnit?.usedBy.helped).toBe(1);
      expect(otherUnit?.usedBy.recalled).toBe(1);
      expect(otherUnit?.usedBy.helped).toBe(0);
    } finally {
      if (process.env.KEEP_W01_FIXTURE !== "1") rmSync(root, { recursive: true, force: true });
    }
  }, 180000);

  it("routes open preference input to the owner until the ledger records a declared option", async () => {
    const root = mkdtempSync(join(tmpdir(), "forge-w01-consumer-"));
    try {
      const question = `  question:
    kind: preference
    prompt: Which scan output ordering should the consumer see?
    options:
      - label: stable-order
        consequence: Keys survive rescanning with input ordering preserved.
      - label: grouped-order
        consequence: Findings group by rule before key assignment.
    decisionRef: docs/queues/w01.decisions.yaml#Q-1
`;
      await seedConsumer(root, question);

      // No ledger at all — the preference is unavailable input, routed to the owner.
      let view = await work(root);
      expect(view["action"]).toBe("ask-owner");
      expect(view["decisionRef"]).toBe("docs/queues/w01.decisions.yaml#Q-1");

      const ledger = (entry: string): string => `id: w01
queue: w01
createdAt: "2026-10-30T12:00:00Z"
items:
${entry}`;
      const openEntry = `  - id: Q-1
    doc: RFC-0001
    stage: implement
    question: Which scan output ordering should the consumer see?
    resolutionPath: none
    status: open
`;
      // An open entry changes nothing.
      write(root, "docs/queues/w01.decisions.yaml", ledger(openEntry));
      await commit(root, "docs: open preference question");
      view = await work(root);
      expect(view["action"]).toBe("ask-owner");

      // An answer outside the declared options is not a disposition.
      write(root, "docs/queues/w01.decisions.yaml", ledger(openEntry.replace("status: open", 'status: answered\n    answer: invented-order\n    answeredAt: "2026-10-30T13:00:00Z"')));
      await commit(root, "docs: answer with undeclared option");
      view = await work(root);
      expect(view["action"]).toBe("ask-owner");

      // A declared option discharges the routing; the owner ledger commits
      // moved the candidate past the seal, so verification of the moved
      // candidate is the next step rather than another owner round-trip.
      write(root, "docs/queues/w01.decisions.yaml", ledger(openEntry.replace("status: open", 'status: answered\n    answer: stable-order\n    answeredAt: "2026-10-30T13:00:00Z"')));
      await commit(root, "docs: owner chooses stable order");
      view = await work(root);
      expect(view["action"]).toBe("verify");
    } finally {
      if (process.env.KEEP_W01_FIXTURE !== "1") rmSync(root, { recursive: true, force: true });
    }
  }, 60000);

  it("moved candidate invalidates the prior witness and demands re-verification before completion", async () => {
    const root = mkdtempSync(join(tmpdir(), "forge-w01-consumer-"));
    try {
      const fixture = await seedConsumer(root);
      write(root, "packages/forge-astro/src/commands/modernize-scan.ts", fixture.scanSource);
      const candidateB = await commit(root, "feat: implement RFC-0001 stable scan keys");

      const verifyB = await runCli(root, ["rfc.work.verify", "--id", "RFC-0001", "--branch", "main", "--candidate", candidateB]);
      expect(verifyB.code).toBe(0);
      const keyB = String((verifyB.json?.["obligations"] as Array<Record<string, unknown>>)?.[0]?.["evidenceKey"]);
      expect(keyB).toMatch(/^[0-9a-f]{64}$/);

      // B is fully proven — completion is the projected next step.
      let view = await work(root);
      expect(view["action"]).toBe("complete-packet");

      // The candidate moves with a further in-scope edit before completion:
      // B's witness binds B's exact tree and cannot speak for C.
      write(root, "packages/forge-astro/src/commands/modernize-scan.ts", `${fixture.scanSource}// moved-candidate amendment\n`);
      const candidateC = await commit(root, "feat: amend the scan implementation");
      expect(candidateC).not.toBe(candidateB);

      view = await work(root);
      expect(view["action"]).toBe("verify");
      expect(view["subject"]).toMatchObject({ candidate: candidateC });
      // Evidence keys are candidate-scoped: nothing was ever proven about C,
      // so the honest projection is a missing witness (stale is the reseal
      // semantic — same candidate, moved seal authority).
      const obligation = (view["obligations"] as Array<Record<string, unknown>>)[0]!;
      expect(obligation["state"]).toBe("missing");

      // CONTRACT: verifying the moved-away target is refused as CANDIDATE_MOVED.
      const movedProbe = await runCli(root, ["rfc.work.verify", "--id", "RFC-0001", "--branch", "main", "--candidate", candidateB]);
    expect(movedProbe.code + " " + JSON.stringify(movedProbe.json)).toContain("CANDIDATE_MOVED");

      // Re-verifying the moved candidate publishes a fresh binding under a
      // different evidence key, and completion becomes available again.
      const verifyC = await runCli(root, ["rfc.work.verify", "--id", "RFC-0001", "--branch", "main", "--candidate", candidateC]);
      expect(verifyC.code).toBe(0);
      const keyC = String((verifyC.json?.["obligations"] as Array<Record<string, unknown>>)?.[0]?.["evidenceKey"]);
      expect(keyC).toMatch(/^[0-9a-f]{64}$/);
      expect(keyC).not.toBe(keyB);

      view = await work(root);
      expect(view["action"]).toBe("complete-packet");
    } finally {
      if (process.env.KEEP_W01_FIXTURE !== "1") rmSync(root, { recursive: true, force: true });
    }
  }, 120000);

  it("keeps a sealed behavior question routed to the expert", async () => {
    const root = mkdtempSync(join(tmpdir(), "forge-w01-consumer-"));
    try {
      const question = `  question:
    kind: behavior
    prompt: Should rescanning reuse or rotate staging paths?
    options:
      - label: reuse
        consequence: The executor amends the sealed behavior.
      - label: rotate
        consequence: The packet keeps random staging.
    decisionRef: docs/queues/w01.decisions.yaml#Q-1
`;
      await seedConsumer(root, question);
      const view = await work(root);
      expect(view["action"]).toBe("ask-expert");
      expect(view["decisionRef"]).toBe("docs/queues/w01.decisions.yaml#Q-1");
    } finally {
      if (process.env.KEEP_W01_FIXTURE !== "1") rmSync(root, { recursive: true, force: true });
    }
  }, 60000);
});
