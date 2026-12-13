/*
<MODULE_CONTRACT>
<purpose>rfc.work.verify — materialize one exact candidate tree, evaluate only
packet-bound trusted contract nodes through the normal registry closure, and
publish/index their immutable verifier evidence for the exact subject.</purpose>
<non-goals><item>No packet-text execution and no completion/write-side authority.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>W01: initial targeted verifier command.</item></CHANGE_SUMMARY>
*/

import type { ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../../../src/types.ts";
import { createEvidenceStore } from "../../../src/contract/evidence-store.ts";
import { evaluateGraph } from "../../../src/contract/evaluator.ts";
import { loadContractGraph, subgraphForNodes } from "../../../src/contract/graph.ts";
import { materializeTree } from "../../../src/integration/materialize.ts";
import { clearRunnerDiagnostic, openWorkEvidenceStore, resolveRef, resolveWorkTarget, writeRunnerDiagnostic, writeWorkIndexEntry } from "../work-target.ts";

export interface WorkVerifyResult {
  command: "rfc.work.verify";
  status: "pass" | "fail";
  rfc: string;
  candidate: string;
  tree: string;
  obligations: Array<{ nodeId: string; verdict: string; evidenceKey: string | null; reused: boolean }>;
  violations: Array<{ rule: string; message: string }>;
  dryRun?: boolean;
}

function fail(id: string, candidate: string, tree: string, rule: string, message: string): ForgeCommandResult<WorkVerifyResult> {
  return {
    data: { command: "rfc.work.verify", status: "fail", rfc: id.toUpperCase(), candidate, tree, obligations: [], violations: [{ rule, message }] },
    exitCode: 1,
    summary: `rfc.work.verify: ${rule}`,
  };
}

export async function runRfcWorkVerify(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<WorkVerifyResult>> {
  const id = typeof input.flags["id"] === "string" ? input.flags["id"] : "";
  const candidateFlag = typeof input.flags["candidate"] === "string" ? input.flags["candidate"] : "";
  const branch = typeof input.flags["branch"] === "string" ? input.flags["branch"] : undefined;
  const dryRun = context.dryRun || input.flags["dry-run"] === true;
  if (!id || !/^[0-9a-f]{40}$/.test(candidateFlag)) {
    return fail(id || "<missing>", candidateFlag, "", "WORK-VERIFY-01", "--id and a full --candidate commit are required");
  }
  const resolution = await resolveWorkTarget(context.workspaceRoot, id, branch);
  if (!resolution.ok) return fail(id, candidateFlag, "", resolution.reason, resolution.message);
  const target = resolution.target;
  if (target.candidate !== candidateFlag) {
    return fail(id, candidateFlag, target.tree, "CANDIDATE_MOVED", `branch ${target.branch} now resolves ${target.candidate}, not ${candidateFlag}`);
  }
  const registrations = context.commandRegistry?.listContractRegistrations?.() ?? [];
  const bindings = target.packet.work?.proof ?? [];
  const missing = bindings.filter((binding) => !registrations.some((r) => r.node.id === binding.nodeId));
  if (missing.length > 0) {
    return fail(id, candidateFlag, target.tree, "MISSING_VERIFIER", missing.map((b) => b.nodeId).sort().join(", "));
  }
  const obligations = bindings.map((binding) => ({
    nodeId: binding.nodeId,
    verdict: "pending",
    evidenceKey: null,
    reused: false,
  }));
  if (dryRun) {
    return {
      data: { command: "rfc.work.verify", status: "pass", rfc: target.program, candidate: target.candidate, tree: target.tree, obligations, violations: [], dryRun: true },
      exitCode: 0,
      summary: `rfc.work.verify: dry-run — ${obligations.length} obligation(s) for ${target.program}`,
    };
  }

  const grouped = new Map<string, { pluginId: string; nodes: NonNullable<typeof registrations[number]["node"]>[] }>();
  const executors: Record<string, typeof registrations[number]["execute"]> = {};
  for (const registration of registrations) {
    const group = grouped.get(registration.pluginId) ?? { pluginId: registration.pluginId, nodes: [] };
    group.nodes.push(registration.node);
    grouped.set(registration.pluginId, group);
    executors[registration.node.executorRef] = registration.execute;
  }
  const loaded = loadContractGraph([...grouped.values()], new Set(Object.keys(executors)));
  if (!loaded.ok) {
    return fail(id, candidateFlag, target.tree, "VERIFIER_REGISTRATION_INVALID", loaded.errors.map((e) => `${e.ruleId}:${e.message}`).join("; "));
  }
  const graph = subgraphForNodes(loaded.graph, bindings.map((b) => b.nodeId));
  const materialized = materializeTree(context.workspaceRoot, target.tree);
  try {
    const storeRoot = await openWorkEvidenceStore(context.workspaceRoot, target.product);
    if (!storeRoot) return fail(id, candidateFlag, target.tree, "EVIDENCE_STORE_UNAVAILABLE", "common git dir unavailable");
    const changeUnit = {
      id: `${target.program}/${target.packetId}/${target.candidate}`,
      treeDigest: target.tree,
      baseRef: target.branch,
      createdAt: new Date().toISOString(),
      frozenRefs: { candidate: target.candidate },
      metadata: { program: target.program, packet: target.packetId, seal: target.seal, product: target.product, oracleFixtureDigest: "a132ce0d04c32201bf9af690ab03d67c4aea8cf03ca12fdae68367af14e81225" },
    };
    const report = await evaluateGraph({
      graph,
      store: storeRoot,
      changeUnit,
      executors,
      treeRoot: materialized.root,
      env: { FORGE_WORK_SUBJECT: JSON.stringify({ candidate: target.candidate, tree: target.tree, seal: target.seal, program: target.program, packet: target.packetId, allowedFiles: target.packet.allowedFiles, forbiddenFiles: target.packet.forbiddenFiles, oracleFixtureDigest: "a132ce0d04c32201bf9af690ab03d67c4aea8cf03ca12fdae68367af14e81225" }) },
      executorTimeoutMs: 8000,
    });
    // Re-resolve the mutable branch before linking results into the work projection.
    const again = await resolveRef(context.workspaceRoot, target.branch);
    if (!again || again.commit !== target.candidate || again.tree !== target.tree) {
      return fail(id, candidateFlag, target.tree, "CANDIDATE_MOVED", `branch ${target.branch} moved while verification ran`);
    }
    const rows = report.nodes.filter((n) => bindings.some((b) => b.nodeId === n.nodeId)).map((n) => ({
      nodeId: n.nodeId,
      verdict: n.verdict.status,
      evidenceKey: n.evidenceKey,
      reused: n.reused,
    }));
    for (const row of rows) {
      if (row.evidenceKey && (row.verdict === "pass" || row.verdict === "fail")) {
        const record = storeRoot.read(row.evidenceKey);
        await writeWorkIndexEntry(context.workspaceRoot, target.product, {
          nodeId: row.nodeId,
          candidate: target.candidate,
          tree: target.tree,
          seal: target.seal,
          evidenceKey: row.evidenceKey,
          artifact: record?.artifactRefs[0],
        });
        await clearRunnerDiagnostic(context.workspaceRoot, target.product, row.nodeId, target.candidate);
      } else if (row.verdict === "error") {
        const nodeReport = report.nodes.find((n) => n.nodeId === row.nodeId);
        await writeRunnerDiagnostic(context.workspaceRoot, target.product, {
          nodeId: row.nodeId,
          candidate: target.candidate,
          tree: target.tree,
          seal: target.seal,
          message: nodeReport?.verdict.status === "error" ? nodeReport.verdict.message : "verifier runner error",
          at: new Date().toISOString(),
        });
      }
    }
    const failing = rows.filter((row) => row.verdict !== "pass");
    return {
      data: {
        command: "rfc.work.verify",
        status: failing.length === 0 ? "pass" : "fail",
        rfc: target.program,
        candidate: target.candidate,
        tree: target.tree,
        obligations: rows,
        violations: failing.map((row) => ({ rule: "WORK-VERIFY-02", message: `${row.nodeId}: ${row.verdict}` })),
      },
      exitCode: failing.length === 0 ? 0 : 1,
      summary: `rfc.work.verify: ${failing.length === 0 ? "all obligations pass" : `${failing.length} obligation(s) not passing`}`,
    };
  } finally {
    materialized.cleanup();
  }
}
