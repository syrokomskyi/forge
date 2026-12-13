/*
<MODULE_CONTRACT>
<purpose>Command handler for program.packet.complete — Steward validates the
implementation range, writes the completion report, and updates the program
manifest. Supports --bootstrap for packet 000 (RFC-0856).</purpose>
<non-goals>
  <item>Do not commit — complete writes files only; canonical commit is separate.</item>
  <item>Do not import from @warpgogol/* — forge must remain dependency-free.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0856: initial complete command handler.</item>
</CHANGE_SUMMARY>
*/

import * as fs from "../../../src/utils/sync-fs.ts";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
} from "../../../src/types.ts";
import { writeFileAtomic } from "../../../src/utils/fs-atomic.ts";
import {
  discoverProgram,
  findPacketEntry,
  resolvePacketPath,
  parsePacketFile,
  gitHead,
  gitIsClean,
  gitAncestorOf,
  gitChangedFilesBetween,
} from "../discovery.ts";
import { readLease, deleteLease, isLeaseStale, hashLeaseToken } from "../lease.ts";
import { validateCompleteTransition, type PacketViolation } from "../state.ts";
import type { ProgramManifest, ProgramPacket, ProgramPacketCompletion } from "../schemas.ts";
import { openWorkEvidenceStore, projectWitnesses, readWorkIndex } from "../../rfc/work-target.ts";
import { verifierGit } from "../../../src/utils/verifier-git.ts";
import { resolveGitCommonDir } from "../../../src/sdk/context.ts";
import { withFlowLock } from "../../flow/locks.ts";
import { ambientIo, resolveIo } from "../../../src/utils/io.ts";


const LEGACY_WORK_BINDINGS: Record<string, string> = {
  "astro.scan.stable-key": "forge-astro.scan.stable-key",
};

interface CompletionEvidenceBinding {
  command: string;
  nodeId: string;
  evidenceDigest: string;
}

async function resolveCompletionEvidence(
  workspaceRoot: string,
  packet: ProgramPacket,
  candidate: string,
  seal: string,
  nodes: readonly import("../../../src/contract/types.ts").ContractNode[] = [],
): Promise<{ bindings?: CompletionEvidenceBinding[]; violation?: PacketViolation }> {
  if (packet.requiredValidations.length === 0) return { bindings: [] };
  const product = workspaceRoot.split("/").filter(Boolean).pop() ?? "workspace";
  const store = await openWorkEvidenceStore(workspaceRoot, product);
  const index = await readWorkIndex(workspaceRoot, product);
  if (!store) {
    return { violation: { rule: "PROGRAM-PACKET-12", message: "verifier-owned work evidence store is unavailable" } };
  }
  const proof = packet.work?.proof ?? packet.requiredValidations.map((validation) => ({
    command: validation.command,
    nodeId: LEGACY_WORK_BINDINGS[validation.command] ?? "",
  }));
  const treeResult = await verifierGit(workspaceRoot, ["rev-parse", `${candidate}^{tree}`]);
  const tree = treeResult.exitCode === 0 ? treeResult.stdout.trim() : "";
  const target = {
    product,
    branch: "",
    candidate,
    tree,
    seal,
    program: packet.program,
    packetId: packet.packetId,
    packetPath: "",
    manifest: { packets: [] } as never,
    packet,
    rfcFile: "",
    rfcFrontmatter: {},
    rfcBody: "",
  };
  const witnesses = await projectWitnesses(workspaceRoot, target, nodes);
  const bindings: CompletionEvidenceBinding[] = [];
  for (const binding of proof) {
    if (!binding.nodeId) {
      return { violation: { rule: "PROGRAM-PACKET-12", message: `UNBOUND_VALIDATION: ${binding.command} — migrate the packet work.proof block to a namespaced nodeId` } };
    }
    const witness = witnesses.find((w) => w.nodeId === binding.nodeId);
    if (!witness || witness.state !== "pass") {
      return { violation: { rule: "PROGRAM-PACKET-12", message: `required validation ${binding.command} lacks a current eligible verifier pass (${witness?.state ?? "missing"})` } };
    }
    const entry = index[`${binding.nodeId}@${candidate}`];
    const record = witness.evidenceKey ? store.read(witness.evidenceKey) : null;
    const artifact = entry?.artifact ?? record?.artifactRefs[0];
    if (!artifact) {
      return { violation: { rule: "PROGRAM-PACKET-12", message: `required validation ${binding.command} has no readable witness artifact` } };
    }
    bindings.push({ command: binding.command, nodeId: binding.nodeId, evidenceDigest: `sha256:${artifact}` });
  }
  return { bindings };
}

export interface CompleteResultData {
  command: string;
  status: "pass" | "fail";
  program: string;
  packetId: string;
  filesModified: string[];
  violations: PacketViolation[];
}

async function runCompleteUnlocked(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<CompleteResultData>> {
  const program = input.flags.program as string | undefined;
  const packetId = input.flags.packet as string | undefined;
  const steward = input.flags.steward as string | undefined;
  const leaseToken = input.flags["lease-token"] as string | undefined;
  const implementationHead = input.flags["implementation-head"] as string | undefined;
  const _idempotencyKey = input.flags["idempotency-key"] as string | undefined;
  const isBootstrap = input.flags.bootstrap === true;

  if (!program || !packetId || !steward) {
    return completeFail(program ?? "<missing>", packetId ?? "<missing>", [
      { rule: "PROGRAM-PACKET-01", message: "--program, --packet, and --steward are required" },
    ]);
  }

  const { workspaceRoot } = context;

  // Discover program
  let programLocation;
  try {
    programLocation = discoverProgram(workspaceRoot, program);
  } catch (err) {
    return completeFail(program, packetId, [
      { rule: "PROGRAM-PACKET-01", message: String((err as Error).message) },
    ]);
  }
  if (!programLocation) {
    return completeFail(program, packetId, [
      { rule: "PROGRAM-PACKET-01", message: `program ${program} not found` },
    ]);
  }

  const { manifest, manifestPath, programDir } = programLocation;
  const entry = findPacketEntry(manifest, packetId);
  if (!entry) {
    return completeFail(program, packetId, [
      { rule: "PROGRAM-PACKET-01", message: `packet ${packetId} not found` },
    ]);
  }

  // --- Bootstrap path (packet 000 only) ---
  if (isBootstrap) {
    return bootstrapComplete(input, context, program, packetId, steward, programLocation);
  }

  // --- Normal completion path ---
  if (!leaseToken || !implementationHead) {
    return completeFail(program, packetId, [
      {
        rule: "PROGRAM-PACKET-01",
        message: "--lease-token and --implementation-head are required (non-bootstrap)",
      },
    ]);
  }

  // Read lease
  const lease = readLease(workspaceRoot, program, packetId);
  if (!lease) {
    return completeFail(program, packetId, [
      { rule: "PROGRAM-PACKET-05", message: "no active lease found" },
    ]);
  }

  // Verify token
  const tokenHash = hashLeaseToken(leaseToken);
  if (tokenHash !== lease.tokenHash) {
    return completeFail(program, packetId, [
      { rule: "PROGRAM-PACKET-11", message: "lease token mismatch" },
    ]);
  }

  // Check lease is not stale
  if (isLeaseStale(lease)) {
    return completeFail(program, packetId, [
      { rule: "PROGRAM-PACKET-05", message: "lease is stale — recover before completing" },
    ]);
  }

  // Parse packet
  let packet;
  try {
    packet = parsePacketFile(resolvePacketPath(programDir, entry));
  } catch (err) {
    return completeFail(program, packetId, [
      { rule: "PROGRAM-PACKET-01", message: String((err as Error).message) },
    ]);
  }

  // Git state
  let head = "";
  let isClean = false;
  try {
    head = await gitHead(workspaceRoot);
    isClean = await gitIsClean(workspaceRoot);
  } catch {
    return completeFail(program, packetId, [
      { rule: "PROGRAM-PACKET-02", message: "failed to read git state" },
    ]);
  }

  // Check ancestry: implementation head must descend from seal commit
  const sealCommit = lease.sealCommit ?? lease.baseCommit;
  const ancestryValid = await gitAncestorOf(workspaceRoot, sealCommit, implementationHead);

  // Get changed files between seal and implementation head — a refused
  // diff is unverifiable, not empty (CX-165): the allowed/forbidden
  // checks below must never run on a silently narrowed enumeration.
  const changedFiles = await gitChangedFilesBetween(workspaceRoot, sealCommit, implementationHead);
  if (changedFiles === null) {
    return completeFail(program, packetId, [
      {
        rule: "PROGRAM-PACKET-02",
        message: "changed-file evidence between seal and implementation head is unverifiable",
      },
    ]);
  }

  const registeredNodes = context.commandRegistry?.listContractRegistrations?.().map((registration) => registration.node) ?? [];
  const evidence = await resolveCompletionEvidence(workspaceRoot, packet, implementationHead, sealCommit, registeredNodes);
  if (evidence.violation) return completeFail(program, packetId, [evidence.violation]);

  // W01 resumable publish: an interrupted or retried completion may already
  // have produced exactly the immutable completion bytes and the manifest
  // advance. Those files are still uncommitted, so the normal dirty-tree
  // transition check would otherwise deadlock the restart. Byte equality is
  // the retry token — conflicting content never takes this path.
  const completionsDirProbe = path.join(programDir, "completions");
  const completionPathProbe = path.join(completionsDirProbe, `${packetId}.json`);
  const expectedCompletionProbe: ProgramPacketCompletion = {
    schema: "forge/program-packet-completion@1",
    program,
    packetId,
    baseCommit: entry.baseCommit ?? lease.baseCommit,
    sealCommit: lease.sealCommit ?? lease.baseCommit,
    implementationCommits: [implementationHead],
    implementationHead,
    changedFiles,
    validations: (evidence.bindings ?? []).map((binding) => ({
      command: binding.command,
      status: "pass" as const,
      evidenceDigest: binding.evidenceDigest,
    })),
    remainingTransitionDiagnostics: [],
    unexpectedDiagnostics: [],
    recoveryStatus: "not-applicable",
    cleanTrees: true,
    completedBy: steward as ProgramPacketCompletion["completedBy"],
  };
  const expectedCompletionBytes = JSON.stringify(expectedCompletionProbe, null, 2) + "\n";
  if (fs.existsSync(completionPathProbe) && fs.readFileSync(completionPathProbe, "utf8") === expectedCompletionBytes) {
    const manifestNow = parseYaml(fs.readFileSync(manifestPath, "utf8")) as ProgramManifest;
    const entryNow = manifestNow.packets.find((p) => p.packetId === packetId);
    const nextEntry = manifest.packets.find((p) => p.dependsOnPacket === packetId);
    const advanced = entryNow?.state === "completed" && entryNow.completion === head &&
      (nextEntry ? manifestNow.currentPacket === nextEntry.packetId : manifestNow.state === "complete");
    if (advanced) {
      deleteLease(workspaceRoot, program, packetId);
      const filesModified = [path.relative(workspaceRoot, completionPathProbe), path.relative(workspaceRoot, manifestPath)];
      return {
        data: { command: "program.packet.complete", status: "pass", program, packetId, filesModified, violations: [] },
        exitCode: 0,
        summary: `program.packet.complete: ${packetId} completion already prepared at ${head.slice(0, 8)} — commit the returned paths`,
      };
    }
  }

  // Validate transition
  const violations = validateCompleteTransition(manifest, entry, lease, {
    head,
    isClean,
    steward: steward as ProgramPacketCompletion["completedBy"],
    implementationHead,
    changedFiles,
    allowedFiles: packet.allowedFiles,
    forbiddenFiles: packet.forbiddenFiles,
    ancestryValid,
  });

  if (violations.length > 0) {
    return completeFail(program, packetId, violations);
  }

  // Write completion report
  const completionsDir = path.join(programDir, "completions");
  fs.mkdirSync(completionsDir, { recursive: true });

  const completion: ProgramPacketCompletion = {
    schema: "forge/program-packet-completion@1",
    program,
    packetId,
    baseCommit: entry.baseCommit ?? lease.baseCommit,
    sealCommit: lease.sealCommit ?? lease.baseCommit,
    implementationCommits: [implementationHead],
    implementationHead,
    changedFiles,
    validations: (evidence.bindings ?? []).map((binding) => ({
      command: binding.command,
      status: "pass" as const,
      evidenceDigest: binding.evidenceDigest,
    })),
    remainingTransitionDiagnostics: [],
    unexpectedDiagnostics: [],
    recoveryStatus: "not-applicable",
    cleanTrees: true,
    completedBy: steward as ProgramPacketCompletion["completedBy"],
  };

  const completionPath = path.join(completionsDir, `${packetId}.json`);
  writeFileAtomic(completionPath, JSON.stringify(completion, null, 2) + "\n");

  // Update manifest: packet state → completed, completion → head
  const manifestRaw = fs.readFileSync(manifestPath, "utf8");
  const manifestParsed = parseYaml(manifestRaw) as ProgramManifest;
  const idx = manifestParsed.packets.findIndex((p) => p.packetId === packetId);
  if (idx !== -1) {
    manifestParsed.packets[idx].state = "completed";
    manifestParsed.packets[idx].completion = head;
  }
  // Advance currentPacket to next packet
  const nextEntry = manifest.packets.find((p) => p.dependsOnPacket === packetId);
  if (nextEntry) {
    manifestParsed.currentPacket = nextEntry.packetId;
  } else {
    // No next packet — program is complete
    manifestParsed.state = "complete";
  }
  writeFileAtomic(manifestPath, stringifyYaml(manifestParsed));

  // Delete lease
  deleteLease(workspaceRoot, program, packetId);

  const filesModified = [
    path.relative(workspaceRoot, completionPath),
    path.relative(workspaceRoot, manifestPath),
  ];

  return {
    data: {
      command: "program.packet.complete",
      status: "pass",
      program,
      packetId,
      filesModified,
      violations: [],
    },
    exitCode: 0,
    summary: `program.packet.complete: ${packetId} completed at ${head.slice(0, 8)}`,
    nextSteps: [
      {
        action: `Seal the next packet: pnpm exec forge run program.packet.seal --packet <next-packet-id>`,
        kind: "optional",
      },
    ],
  };
}


export async function runComplete(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<CompleteResultData>> {
  const program = typeof input.flags.program === "string" ? input.flags.program : "<missing>";
  const packetId = typeof input.flags.packet === "string" ? input.flags.packet : "<missing>";
  const common = await resolveGitCommonDir(context.workspaceRoot);
  if (!common) {
    return completeFail(program, packetId, [
      { rule: "PROGRAM-PACKET-13", message: "common git dir unavailable — completion compare-and-publish cannot be serialized" },
    ]);
  }
  const io = resolveIo(context.io ?? ambientIo);
  try {
    fs.mkdirSync(path.join(common, "forge"), { recursive: true });
    return await withFlowLock(
      path.join(common, "forge", `program-complete-${program.replace(/[^A-Za-z0-9._-]/g, "_")}.lock`),
      { waitMs: 10_000, staleMs: 300_000, extraContent: { command: "program.packet.complete", program, packetId } },
      async () => await runCompleteUnlocked(input, context),
      { readFile: async (file) => await io.readFile(file) },
    );
  } catch (error) {
    return completeFail(program, packetId, [
      { rule: "PROGRAM-PACKET-13", message: `completion lock or publish failure: ${error instanceof Error ? error.message : String(error)}` },
    ]);
  }
}

// ---------------------------------------------------------------------------
// Bootstrap completion (packet 000 only)
// ---------------------------------------------------------------------------

async function bootstrapComplete(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
  program: string,
  packetId: string,
  steward: string,
  programLocation: NonNullable<ReturnType<typeof discoverProgram>>,
): Promise<ForgeCommandResult<CompleteResultData>> {
  const { workspaceRoot } = context;
  const { manifest, manifestPath, programDir } = programLocation;

  // Bootstrap only for packet 000 (dependsOnPacket === null)
  const entry = findPacketEntry(manifest, packetId);
  if (!entry || entry.dependsOnPacket !== null) {
    return completeFail(program, packetId, [
      {
        rule: "PROGRAM-PACKET-04",
        message: "--bootstrap is only valid for packet 000 (no predecessor)",
      },
    ]);
  }

  // Program must be in preparing state
  if (manifest.state !== "preparing") {
    return completeFail(program, packetId, [
      {
        rule: "PROGRAM-PACKET-04",
        message: `--bootstrap requires program state 'preparing', got '${manifest.state}'`,
      },
    ]);
  }

  const sealCommit = input.flags["seal-commit"] as string | undefined;
  if (!sealCommit) {
    return completeFail(program, packetId, [
      { rule: "PROGRAM-PACKET-01", message: "--seal-commit is required for --bootstrap" },
    ]);
  }

  let head = "";
  let isClean = false;
  try {
    head = await gitHead(workspaceRoot);
    isClean = await gitIsClean(workspaceRoot);
  } catch {
    return completeFail(program, packetId, [
      { rule: "PROGRAM-PACKET-02", message: "failed to read git state" },
    ]);
  }

  if (!isClean) {
    return completeFail(program, packetId, [
      { rule: "PROGRAM-PACKET-10", message: "dirty tree at bootstrap completion" },
    ]);
  }

  // Verify ancestry: head must descend from seal commit
  const ancestryValid = await gitAncestorOf(workspaceRoot, sealCommit, head);
  if (!ancestryValid) {
    return completeFail(program, packetId, [
      {
        rule: "PROGRAM-PACKET-09",
        message: `HEAD does not descend from seal commit ${sealCommit}`,
      },
    ]);
  }

  // Get changed files — refused diff is unverifiable, not empty (CX-165)
  const changedFiles = await gitChangedFilesBetween(workspaceRoot, sealCommit, head);
  if (changedFiles === null) {
    return completeFail(program, packetId, [
      {
        rule: "PROGRAM-PACKET-02",
        message: "changed-file evidence since the seal commit is unverifiable",
      },
    ]);
  }

  // Parse packet for allowed/forbidden files
  let packet;
  try {
    packet = parsePacketFile(resolvePacketPath(programDir, entry));
  } catch (err) {
    return completeFail(program, packetId, [
      { rule: "PROGRAM-PACKET-01", message: String((err as Error).message) },
    ]);
  }

  // Validate paths
  for (const file of changedFiles) {
    if (packet.forbiddenFiles.length > 0 && isPathForbidden(file, packet.forbiddenFiles)) {
      return completeFail(program, packetId, [
        { rule: "PROGRAM-PACKET-06", path: file, message: `changed file ${file} is forbidden` },
      ]);
    }
  }

  const evidence = await resolveCompletionEvidence(workspaceRoot, packet, head, sealCommit, context.commandRegistry?.listContractRegistrations?.().map((registration) => registration.node) ?? []);
  if (evidence.violation) return completeFail(program, packetId, [evidence.violation]);

  // Write completion report
  const completionsDir = path.join(programDir, "completions");
  fs.mkdirSync(completionsDir, { recursive: true });

  const completion: ProgramPacketCompletion = {
    schema: "forge/program-packet-completion@1",
    program,
    packetId,
    baseCommit: sealCommit,
    sealCommit,
    implementationCommits: [head],
    implementationHead: head,
    changedFiles,
    validations: (evidence.bindings ?? []).map((binding) => ({
      command: binding.command,
      status: "pass" as const,
      evidenceDigest: binding.evidenceDigest,
    })),
    remainingTransitionDiagnostics: [],
    unexpectedDiagnostics: [],
    recoveryStatus: "not-applicable",
    cleanTrees: true,
    completedBy: steward as ProgramPacketCompletion["completedBy"],
  };

  const completionPath = path.join(completionsDir, `${packetId}.json`);
  writeFileAtomic(completionPath, JSON.stringify(completion, null, 2) + "\n");

  // Update manifest: packet → completed, program → executing
  const manifestRaw = fs.readFileSync(manifestPath, "utf8");
  const manifestParsed = parseYaml(manifestRaw) as ProgramManifest;
  const idx = manifestParsed.packets.findIndex((p) => p.packetId === packetId);
  if (idx !== -1) {
    manifestParsed.packets[idx].state = "completed";
    manifestParsed.packets[idx].completion = head;
  }
  // Transition program to executing
  manifestParsed.state = "executing";
  // Advance currentPacket
  const nextEntry = manifest.packets.find((p) => p.dependsOnPacket === packetId);
  if (nextEntry) {
    manifestParsed.currentPacket = nextEntry.packetId;
  }
  writeFileAtomic(manifestPath, stringifyYaml(manifestParsed));

  const filesModified = [
    path.relative(workspaceRoot, completionPath),
    path.relative(workspaceRoot, manifestPath),
  ];

  return {
    data: {
      command: "program.packet.complete",
      status: "pass",
      program,
      packetId,
      filesModified,
      violations: [],
    },
    exitCode: 0,
    summary: `program.packet.complete: ${packetId} bootstrap completed — program now executing`,
    nextSteps: [
      {
        action: `Seal the first execution packet: pnpm exec forge run program.packet.seal --packet <first-packet-id>`,
        kind: "optional",
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

import { isPathForbidden } from "../discovery.ts";

function completeFail(
  program: string,
  packetId: string,
  violations: PacketViolation[],
): ForgeCommandResult<CompleteResultData> {
  return {
    data: {
      command: "program.packet.complete",
      status: "fail",
      program,
      packetId,
      filesModified: [],
      violations,
    },
    exitCode: 1,
    summary: `program.packet.complete: ${packetId} failed with ${violations.length} violation${violations.length === 1 ? "" : "s"}`,
    nextSteps: [
      {
        action: `Fix the ${violations.length} violation${violations.length === 1 ? "" : "s"} above, then re-run: pnpm exec forge run program.packet.complete --packet ${packetId}`,
        kind: "required",
      },
    ],
  };
}
