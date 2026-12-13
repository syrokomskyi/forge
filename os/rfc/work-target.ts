/*
<MODULE_CONTRACT>
<purpose>W01 targeted work adapter — Git-object reads at one exact ref,
program/packet extraction, evidence-store location, witness projection, and the
shared subject tuple used by status, verify, completion, and attribution.</purpose>
<non-goals><item>No checkout fallback and no packet-command execution.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>W01: initial targeted work adapter.</item><item>W01: pin the post-completion subject to the verified implementation head retained in the manifest so process-only continuations do not invalidate the proof subject</item><item>W12: packetProofBindings shares the legacy-label fallback across completion, witness projection, and the work view</item></CHANGE_SUMMARY>
*/

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { parse as parseYaml } from "yaml";

import { createEvidenceStore, type EvidenceStore } from "../../src/contract/evidence-store.ts";
import { canonicalJson, evidenceKey, sha256Hex } from "../../src/contract/fingerprint.ts";
import type { ContractNode } from "../../src/contract/types.ts";
import type { WitnessState } from "../../src/work-step.ts";
import { parseFrontmatter } from "../../src/pipeline-status.ts";
import { resolveGitCommonDir } from "../../src/sdk/context.ts";
import { programManifestSchema, programPacketSchema, programPacketLeaseSchema, programPacketCompletionSchema, type ProgramManifest, type ProgramPacket } from "../program/schemas.ts";

const execFileAsync = promisify(execFile);

export interface WorkTarget {
  product: string;
  branch: string;
  candidate: string;
  tree: string;
  seal: string;
  program: string;
  packetId: string;
  packetPath: string;
  manifest: ProgramManifest;
  packet: ProgramPacket;
  rfcFile: string;
  rfcFrontmatter: Record<string, unknown>;
  rfcBody: string;
}

export interface WorkTargetFailure {
  ok: false;
  reason: string;
  message: string;
}
export type WorkTargetResolution = { ok: true; target: WorkTarget } | WorkTargetFailure;

export async function gitAtRef(root: string, args: string[]): Promise<string | null> {
  try {
    const result = await execFileAsync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    return result.stdout;
  } catch {
    return null;
  }
}

export async function resolveRef(root: string, ref: string): Promise<{ commit: string; tree: string } | null> {
  const commit = (await gitAtRef(root, ["rev-parse", "--verify", `${ref}^{commit}`]))?.trim();
  if (!commit || !/^[0-9a-f]{40}$/.test(commit)) return null;
  const tree = (await gitAtRef(root, ["rev-parse", "--verify", `${commit}^{tree}`]))?.trim();
  if (!tree || !/^[0-9a-f]{40}$/.test(tree)) return null;
  return { commit, tree };
}

export async function readRefFile(root: string, ref: string, path: string): Promise<string | null> {
  return gitAtRef(root, ["show", `${ref}:${path}`]);
}

export async function listRefFiles(root: string, ref: string, prefix = ""): Promise<string[] | null> {
  const out = await gitAtRef(root, ["ls-tree", "-r", "--name-only", ref, ...(prefix ? [prefix] : [])]);
  if (out === null) return null;
  return out.split("\n").map((l) => l.trim()).filter(Boolean).sort();
}

function parsePacketMarkdown(raw: string, path: string): ProgramPacket {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) throw new Error(`missing frontmatter in ${path}`);
  const parsed = programPacketSchema.safeParse(parseYaml(match[1]!));
  if (!parsed.success) throw new Error(`malformed packet ${path}: ${parsed.error.issues[0]?.message ?? "schema error"}`);
  return parsed.data;
}

export function sha256Text(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export async function defaultBranch(root: string): Promise<string> {
  const branch = (await gitAtRef(root, ["branch", "--show-current"]))?.trim();
  return branch || "HEAD";
}

/** Resolve all durable target facts from the requested ref only. */
export async function resolveWorkTarget(workspaceRoot: string, rfcIdRaw: string, branchInput?: string): Promise<WorkTargetResolution> {
  const rfcId = rfcIdRaw.toUpperCase();
  const branch = branchInput?.trim() || await defaultBranch(workspaceRoot);
  const resolved = await resolveRef(workspaceRoot, branch);
  if (!resolved) return { ok: false, reason: "TARGET_UNRESOLVABLE", message: `branch/ref ${branch} is not a full resolvable commit` };

  const planFiles = await listRefFiles(workspaceRoot, branch, "docs/plans");
  if (!planFiles) return { ok: false, reason: "TARGET_UNRESOLVABLE", message: "docs/plans cannot be enumerated at the target ref" };
  const manifests = planFiles.filter((p) => /(^|\/)program\.yaml$/.test(p));
  const matches: Array<{ manifestPath: string; manifest: ProgramManifest }> = [];
  for (const manifestPath of manifests) {
    const raw = await readRefFile(workspaceRoot, branch, manifestPath);
    if (raw === null) continue;
    let parsedYaml: unknown;
    try { parsedYaml = parseYaml(raw); } catch { continue; }
    const parsed = programManifestSchema.safeParse(parsedYaml);
    if (parsed.success && parsed.data.program === rfcId) matches.push({ manifestPath, manifest: parsed.data });
  }
  if (matches.length !== 1) {
    return { ok: false, reason: matches.length === 0 ? "PROGRAM_MISSING" : "PROGRAM_AMBIGUOUS", message: `${matches.length} program manifests bind ${rfcId}` };
  }
  const { manifestPath, manifest } = matches[0]!;
  const programDir = dirname(manifestPath).split("\\").join("/");
  const entry = manifest.packets.find((p) => p.packetId === manifest.currentPacket);
  if (!entry) return { ok: false, reason: "PACKET_MISSING", message: `currentPacket ${manifest.currentPacket} is absent` };
  if (entry.resolvedRfc !== rfcId) return { ok: false, reason: "RFC_MISMATCH", message: `current packet resolves ${entry.resolvedRfc ?? "null"}, not ${rfcId}` };
  const packetPath = `${programDir}/${entry.file}`.replace(/\/+/g, "/");
  const packetRaw = await readRefFile(workspaceRoot, branch, packetPath);
  if (packetRaw === null) return { ok: false, reason: "PACKET_MISSING", message: `packet ${packetPath} is absent at ${branch}` };
  let packet: ProgramPacket;
  try { packet = parsePacketMarkdown(packetRaw, packetPath); } catch (error) {
    return { ok: false, reason: "PACKET_MALFORMED", message: error instanceof Error ? error.message : String(error) };
  }
  if (!packet.work) return { ok: false, reason: "WORK_BLOCK_MISSING", message: "packet has no strict work block" };

  const rfcFiles = await listRefFiles(workspaceRoot, branch, "docs/rfcs");
  const rfcFile = (rfcFiles ?? []).find((p) => p.toLowerCase().includes(`/${rfcId.toLowerCase()}-`) || p.toLowerCase().endsWith(`/${rfcId.toLowerCase()}.md`) || p.toLowerCase().startsWith(`${rfcId.toLowerCase()}-`));
  if (!rfcFile) return { ok: false, reason: "RFC_MISSING", message: `${rfcId} is absent under docs/rfcs at ${branch}` };
  const rfcRaw = await readRefFile(workspaceRoot, branch, rfcFile);
  if (rfcRaw === null) return { ok: false, reason: "RFC_MISSING", message: `${rfcFile} is unreadable at ${branch}` };
  const parsedRfc = parseFrontmatter(rfcRaw);

  // The implementation seal authority is the active packet lease boundary
  // when one exists: native completion validates ancestry and evidence against
  // exactly that lease fact. Before lease start, fall back to the sealed packet
  // boundary recorded in Git. The lease is local execution state, never a
  // substitute for packet authority, and a malformed/mismatched one is ignored
  // here rather than widening scope.
  let seal = entry.sealCommit ?? packet.baseCommit ?? entry.baseCommit ?? "";
  try {
    const leasePath = join(workspaceRoot, ".forge", "program-leases", rfcId, `${packet.packetId}.json`);
    const leaseParsed = programPacketLeaseSchema.safeParse(JSON.parse(readFileSync(leasePath, "utf8")));
    if (leaseParsed.success && leaseParsed.data.program === rfcId && leaseParsed.data.packetId === packet.packetId) {
      seal = leaseParsed.data.sealCommit ?? leaseParsed.data.baseCommit;
    }
  } catch {
    // No active readable lease — the sealed packet boundary is the subject fact.
  }
  if (!/^[0-9a-f]{40}$/.test(seal)) return { ok: false, reason: "SEAL_MISSING", message: "current packet has no full seal/base commit" };

  // After native packet completion, the subject is the verified implementation
  // head retained in the manifest, not the moving branch tip: steward commits
  // for completion metadata, review evidence, and stamp certification are
  // process-only continuations and must not invalidate the proof subject.
  let candidate = resolved.commit;
  let tree = resolved.tree;
  if (entry.completion && /^[0-9a-f]{40}$/.test(entry.completion)) {
    const completed = await resolveRef(workspaceRoot, entry.completion);
    if (!completed) return { ok: false, reason: "COMPLETION_UNRESOLVABLE", message: `completion ${entry.completion} is not a resolvable commit` };
    const completionRaw = await readRefFile(workspaceRoot, branch, `${programDir}/completions/${packet.packetId}.json`);
    if (completionRaw !== null) {
      try {
        const completion = programPacketCompletionSchema.parse(JSON.parse(completionRaw));
        if (completion.program === rfcId && completion.packetId === packet.packetId && completion.implementationHead === entry.completion) {
          seal = completion.sealCommit;
        }
      } catch {
        return { ok: false, reason: "COMPLETION_MALFORMED", message: `completion report for ${packet.packetId} is unreadable or schema-invalid` };
      }
    }
    candidate = completed.commit;
    tree = completed.tree;
  }

  return {
    ok: true,
    target: {
      product: workspaceRoot.split("/").filter(Boolean).pop() ?? "workspace",
      branch,
      candidate,
      tree,
      seal,
      program: manifest.program,
      packetId: packet.packetId,
      packetPath,
      manifest,
      packet,
      rfcFile,
      rfcFrontmatter: parsedRfc.frontmatter,
      rfcBody: parsedRfc.body,
    },
  };
}


export const PILOT_ORACLE_FIXTURE_DIGEST = "a132ce0d04c32201bf9af690ab03d67c4aea8cf03ca12fdae68367af14e81225";

/** Exact environment subject string supplied to verifier fingerprinting. */
export function workSubjectEnv(target: Pick<WorkTarget, "candidate" | "tree" | "seal" | "program" | "packetId" | "packet">): string {
  return JSON.stringify({
    candidate: target.candidate,
    tree: target.tree,
    seal: target.seal,
    program: target.program,
    packet: target.packetId,
    allowedFiles: target.packet.allowedFiles,
    forbiddenFiles: target.packet.forbiddenFiles,
    oracleFixtureDigest: PILOT_ORACLE_FIXTURE_DIGEST,
  });
}

/**
 * Recompute the pilot evidence key from durable Git objects and the trusted
 * binding, without materializing the candidate or trusting the work index.
 * Unsupported input kinds make the node ineligible rather than silently bound.
 */
export async function recomputeWorkEvidenceKey(workspaceRoot: string, node: ContractNode, target: WorkTarget): Promise<string | null> {
  try {
    const perInput: Record<string, string> = {};
    for (const [index, input] of node.inputs.entries()) {
      if (input.kind === "git-ref") {
        const frozen = input.ref === "candidate" ? target.candidate : undefined;
        if (!frozen) return null;
        perInput[String(index)] = sha256Hex(canonicalJson({ kind: "git-ref", ref: input.ref, value: frozen }));
      } else if (input.kind === "environment") {
        const env: Record<string, string> = { FORGE_WORK_SUBJECT: workSubjectEnv(target) };
        const values = input.keys.map((key) => ({ key, value: env[key] ?? null }));
        perInput[String(index)] = sha256Hex(canonicalJson({ kind: "environment", values }));
      } else if (input.kind === "file-content") {
        const content = await readRefFile(workspaceRoot, target.candidate, input.path);
        if (content === null) return null;
        perInput[String(index)] = sha256Hex(canonicalJson({ kind: "file-content", path: input.path, digest: sha256Hex(content) }));
      } else {
        return null;
      }
    }
    const digest = sha256Hex(canonicalJson({ nodeId: node.id, inputs: perInput }));
    return evidenceKey(node.id, digest, node.executorVersion);
  } catch {
    return null;
  }
}

export async function workEvidenceRoot(workspaceRoot: string, product: string): Promise<string | null> {
  const common = await resolveGitCommonDir(workspaceRoot);
  if (!common) return null;
  return join(common, "forge", "work-evidence", product.replace(/[^A-Za-z0-9._-]/g, "_"));
}

export async function openWorkEvidenceStore(workspaceRoot: string, product: string): Promise<EvidenceStore | null> {
  const root = await workEvidenceRoot(workspaceRoot, product);
  return root ? createEvidenceStore(root) : null;
}

interface WorkIndexEntry {
  nodeId: string;
  candidate: string;
  tree: string;
  seal: string;
  evidenceKey: string;
  artifact?: string;
}
type WorkIndex = Record<string, WorkIndexEntry>;

function indexSlot(nodeId: string, candidate: string): string {
  return `${nodeId}@${candidate}`;
}

export async function readWorkIndex(workspaceRoot: string, product: string): Promise<WorkIndex> {
  const root = await workEvidenceRoot(workspaceRoot, product);
  if (!root) return {};
  const file = join(root, "work-index.json");
  try { return JSON.parse(readFileSync(file, "utf8")) as WorkIndex; } catch { return {}; }
}

export async function writeWorkIndexEntry(workspaceRoot: string, product: string, entry: WorkIndexEntry): Promise<void> {
  const root = await workEvidenceRoot(workspaceRoot, product);
  if (!root) throw new Error("common git dir unavailable");
  mkdirSync(root, { recursive: true });
  const file = join(root, "work-index.json");
  const index = await readWorkIndex(workspaceRoot, product);
  index[indexSlot(entry.nodeId, entry.candidate)] = entry;
  writeFileSync(file, `${JSON.stringify(index, null, 2)}\n`, "utf8");
}

export interface RunnerDiagnostic {
  nodeId: string;
  candidate: string;
  tree: string;
  seal: string;
  message: string;
  at: string;
}

function runnerDiagnosticPath(root: string, nodeId: string, candidate: string): string {
  return join(root, "runner-diagnostics", `${createHash("sha256").update(`${nodeId}@${candidate}`).digest("hex")}.json`);
}

export async function writeRunnerDiagnostic(workspaceRoot: string, product: string, diagnostic: RunnerDiagnostic): Promise<void> {
  const root = await workEvidenceRoot(workspaceRoot, product);
  if (!root) return;
  const file = runnerDiagnosticPath(root, diagnostic.nodeId, diagnostic.candidate);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(diagnostic, null, 2)}\n`, "utf8");
}

export async function readRunnerDiagnostic(workspaceRoot: string, product: string, nodeId: string, candidate: string, tree: string, seal: string): Promise<RunnerDiagnostic | null> {
  const root = await workEvidenceRoot(workspaceRoot, product);
  if (!root) return null;
  try {
    const parsed = JSON.parse(readFileSync(runnerDiagnosticPath(root, nodeId, candidate), "utf8")) as RunnerDiagnostic;
    return parsed.tree === tree && parsed.seal === seal ? parsed : null;
  } catch {
    return null;
  }
}

export async function clearRunnerDiagnostic(workspaceRoot: string, product: string, nodeId: string, candidate: string): Promise<void> {
  const root = await workEvidenceRoot(workspaceRoot, product);
  if (!root) return;
  try { (await import("node:fs")).rmSync(runnerDiagnosticPath(root, nodeId, candidate), { force: true }); } catch { /* absent */ }
}

export function workNodeInputDigest(node: ContractNode, target: WorkTarget, oracleFixtureDigest: string): string {
  return sha256Text(JSON.stringify({
    nodeId: node.id,
    candidate: target.candidate,
    tree: target.tree,
    seal: target.seal,
    program: target.program,
    packet: target.packetId,
    scope: { allowed: target.packet.allowedFiles, forbidden: target.packet.forbiddenFiles },
    oracleFixtureDigest,
  }));
}

export function expectedWorkEvidenceKey(node: ContractNode, target: WorkTarget, oracleFixtureDigest: string): string {
  return evidenceKey(node.id, workNodeInputDigest(node, target, oracleFixtureDigest), node.executorVersion);
}

export interface WitnessProjection {
  nodeId: string;
  state: WitnessState;
  evidenceKey: string | null;
  observed: unknown | null;
  reason?: string;
}

/** W12: labels bound before the work.proof schema existed still resolve to their namespaced nodes. */
export const LEGACY_WORK_BINDINGS: Record<string, string> = {
  "astro.scan.stable-key": "forge-astro.scan.stable-key",
};

/**
 * Proof bindings of a packet — the explicit work.proof block when present,
 * otherwise the legacy requiredValidations labels mapped through
 * LEGACY_WORK_BINDINGS (unknown labels yield an empty nodeId, which no
 * witness can satisfy and completion refuses as UNBOUND_VALIDATION).
 */
export function packetProofBindings(packet: ProgramPacket): Array<{ command: string; nodeId: string }> {
  if (packet.work) return packet.work.proof;
  return packet.requiredValidations.map((validation) => ({
    command: validation.command,
    nodeId: LEGACY_WORK_BINDINGS[validation.command] ?? "",
  }));
}

/** Read back only index-linked verifier-owned evidence and validate the artifact binding. */
export async function projectWitnesses(workspaceRoot: string, target: WorkTarget, nodes: readonly ContractNode[]): Promise<WitnessProjection[]> {
  const store = await openWorkEvidenceStore(workspaceRoot, target.product);
  const index = await readWorkIndex(workspaceRoot, target.product);
  const projections: WitnessProjection[] = [];
  for (const binding of [...packetProofBindings(target.packet)].sort((a, b) => a.nodeId.localeCompare(b.nodeId))) {
    const entry = index[indexSlot(binding.nodeId, target.candidate)];
    if (!entry || !store) {
      projections.push({ nodeId: binding.nodeId, state: "missing", evidenceKey: null, observed: null });
      continue;
    }
    if (entry.tree !== target.tree || entry.seal !== target.seal) {
      projections.push({ nodeId: binding.nodeId, state: "stale", evidenceKey: entry.evidenceKey, observed: null, reason: "SUBJECT_CHANGED" });
      continue;
    }
    const node = nodes.find((candidateNode) => candidateNode.id === binding.nodeId);
    const expectedKey = node ? await recomputeWorkEvidenceKey(workspaceRoot, node, target) : null;
    if (!node || expectedKey === null || entry.evidenceKey !== expectedKey) {
      projections.push({ nodeId: binding.nodeId, state: "stale", evidenceKey: entry.evidenceKey, observed: null, reason: "BINDING_MISMATCH" });
      continue;
    }
    const record = store.read(entry.evidenceKey);
    if (!record || record.nodeId !== binding.nodeId) {
      projections.push({ nodeId: binding.nodeId, state: "stale", evidenceKey: entry.evidenceKey, observed: null, reason: "RECORD_MISSING" });
      continue;
    }
    const artifactRef = record.artifactRefs[0];
    const artifact = artifactRef ? store.readArtifact(artifactRef) : null;
    if (!artifact) {
      projections.push({ nodeId: binding.nodeId, state: "stale", evidenceKey: entry.evidenceKey, observed: null, reason: "ARTIFACT_MISSING" });
      continue;
    }
    let observed: Record<string, unknown> | null = null;
    try { observed = JSON.parse(artifact.toString("utf8")) as Record<string, unknown>; } catch { observed = null; }
    if (!observed || observed["schema"] !== "forge/work-witness@1" || observed["nodeId"] !== binding.nodeId || observed["candidate"] !== target.candidate || observed["tree"] !== target.tree || observed["seal"] !== target.seal) {
      projections.push({ nodeId: binding.nodeId, state: "stale", evidenceKey: entry.evidenceKey, observed: null, reason: "ARTIFACT_MISMATCH" });
      continue;
    }
    if (record.verdict.status === "pass") projections.push({ nodeId: binding.nodeId, state: "pass", evidenceKey: entry.evidenceKey, observed });
    else if (record.verdict.status === "fail") projections.push({ nodeId: binding.nodeId, state: "fail", evidenceKey: entry.evidenceKey, observed });
    else projections.push({ nodeId: binding.nodeId, state: "stale", evidenceKey: entry.evidenceKey, observed, reason: "INELIGIBLE_VERDICT" });
  }
  return projections;
}

export { existsSync as workPathExists };
