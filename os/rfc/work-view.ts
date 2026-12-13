/*
<MODULE_CONTRACT>
<purpose>W01 work-view projection — adapts exact-ref durable facts to the portable
first-match resolver and renders the bounded forge/work-step@1 object.</purpose>
<non-goals><item>No validation execution, approval, mutation, or transcript state.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>W01: initial work-view projection.</item><item>W01: project the terminal disposition onto done so a fresh process reads the implemented outcome from durable state</item><item>W12: project obligations from shared proof bindings so legacy packets without a work block no longer crash the view</item></CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";

import { resolveWorkTransition, type QuestionState, type WitnessState } from "../../src/work-step.ts";
import type { ForgeRuntimeContext } from "../../src/types.ts";
import { collectCommittedReviews, evaluateIndependentReviewGate, type CommittedReview } from "./handlers/implement-stamp-deviations.ts";
import { createOriginGit } from "./verification-origin.ts";
import { listRefFiles, packetProofBindings, projectWitnesses, readRefFile, readRunnerDiagnostic, resolveWorkTarget, type WorkTarget } from "./work-target.ts";

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function preferenceOpen(workspaceRoot: string, target: WorkTarget): Promise<boolean> {
  const question = target.packet.work?.question;
  if (!question || question.kind !== "preference") return false;
  const match = /^(docs\/queues\/[^#]+\.decisions\.yaml)#(Q-\d+)$/.exec(question.decisionRef);
  if (!match) return true;
  const raw = await readRefFile(workspaceRoot, target.branch, match[1]!);
  if (raw === null) return true;
  try {
    const { parse: parseYaml } = await import("yaml");
    const { decisionLedgerSchema } = await import("../queue/types.ts");
    const ledger = decisionLedgerSchema.parse(parseYaml(raw));
    const entry = ledger.items.find((item) => item.id === match[2] && item.doc === target.program);
    if (!entry || entry.status !== "answered" || !entry.answer || !entry.answeredAt) return true;
    return !question.options.some((option) => option.label === entry.answer);
  } catch {
    return true;
  }
}

async function questionState(workspaceRoot: string, target: WorkTarget): Promise<QuestionState> {
  const question = target.packet.work?.question;
  if (!question) return "none";
  if (question.kind === "preference") return await preferenceOpen(workspaceRoot, target) ? "preference" : "none";
  // W01 has no separate trusted behavioral-amendment channel beyond reseal; a
  // behavior question in the current sealed packet therefore remains open.
  return "behavior";
}

function newestBoundReview(reviews: CommittedReview[], rfcId: string): CommittedReview | null {
  const bound = reviews.filter((review) =>
    review.legacy !== true && (review.rfcId === rfcId || review.rfcIds?.includes(rfcId)),
  );
  if (bound.length === 0) return null;
  const orderKey = (path: string): string => {
    const name = path.split("/").pop() ?? path;
    const match = /^review-(\d{4}-\d{2}-\d{2})-(\d{2})-(\d{2})-.+\.md$/.exec(name);
    return match ? `${match[1]}T${match[2]}:${match[3] ?? "00"}` : "0000";
  };
  return bound.sort((a, b) => {
    const byName = orderKey(b.path).localeCompare(orderKey(a.path));
    if (byName !== 0) return byName;
    if (a.commitOrder !== undefined && b.commitOrder !== undefined && a.commitOrder !== b.commitOrder) {
      return a.commitOrder - b.commitOrder;
    }
    return b.path.localeCompare(a.path);
  })[0] ?? null;
}

async function reviewState(workspaceRoot: string, target: WorkTarget): Promise<"missing" | "stale" | "findings" | "pass"> {
  let reviewsDir = "docs/reviews";
  try {
    const { loadForgeConfig } = await import("../../src/config/forge-config.ts");
    reviewsDir = loadForgeConfig(workspaceRoot).bindings?.paths?.reviewsDir ?? reviewsDir;
  } catch {
    // default evidence root
  }
  const git = createOriginGit(workspaceRoot);
  const gate = await evaluateIndependentReviewGate({ rfcId: target.program, git, reviewsDir });
  if (gate.errors.length === 0) return "pass";
  const latest = newestBoundReview(await collectCommittedReviews(git, reviewsDir), target.program);
  if (!latest) return "missing";
  if (latest.blockLevel === "hard-block" || latest.blockLevel === "soft-block") return "findings";
  const text = gate.errors.map((error) => error.message).join("\n");
  if (text.includes("implementation surface changed") || text.includes("cannot verify whether implementation changed")) return "stale";
  return "missing";
}

function firstMissingPipelineFact(target: WorkTarget, refFiles: string[]): boolean {
  const fm = target.rfcFrontmatter;
  const id = target.program.toLowerCase();
  const hasAudit = refFiles.some((p) => p.startsWith("docs/audits/") && p.toLowerCase().includes(`audit-${id}`));
  const hasPlan = refFiles.some((p) => p.startsWith("docs/plans/") && p.toLowerCase().includes(`plan-${id}`));
  return !(hasAudit && typeof fm["enhancedAt"] === "string" && (hasPlan || fm["status"] === "accepted"));
}

export interface WorkViewBuild {
  work: Record<string, unknown>;
  facts: {
    terminal: string | null;
    witnesses: WitnessState[];
    packet: "open" | "complete";
    review: "missing" | "stale" | "findings" | "pass";
  };
}

export async function buildWorkView(
  input: { id: string; branch?: string },
  context: ForgeRuntimeContext,
): Promise<WorkViewBuild> {
  const resolution = await resolveWorkTarget(context.workspaceRoot, input.id, input.branch);
  const baseWork = (partial: Record<string, unknown>): Record<string, unknown> => ({
    schema: "forge/work-step@1",
    rfc: input.id.toUpperCase(),
    program: input.id.toUpperCase(),
    packet: null,
    goal: null,
    subject: null,
    action: "blocked",
    actor: "executor",
    tools: ["read-diagnostic"],
    allowedFiles: [],
    forbiddenFiles: [],
    read: [],
    obligations: [],
    decisionRef: null,
    ...partial,
  });
  if (!resolution.ok) {
    return {
      work: baseWork({ reason: resolution.reason, detail: resolution.message }),
      facts: { terminal: null, witnesses: [], packet: "open", review: "missing" },
    };
  }
  const target = resolution.target;
  const registrations = context.commandRegistry?.listContractRegistrations?.() ?? [];
  const nodes = registrations.map((r) => r.node);
  const proofBindings = packetProofBindings(target.packet);
  const missingNodes = proofBindings.filter((binding) => !nodes.some((node) => node.id === binding.nodeId));
  const witnesses = await projectWitnesses(context.workspaceRoot, target, nodes);
  let runnerDiagnostic = false;
  for (const binding of proofBindings) {
    if ((await readRunnerDiagnostic(context.workspaceRoot, target.product, binding.nodeId, target.candidate, target.tree, target.seal)) !== null) runnerDiagnostic = true;
  }
  const terminalValue = typeof target.rfcFrontmatter["status"] === "string" && ["implemented", "rejected", "superseded"].includes(String(target.rfcFrontmatter["status"]))
    ? String(target.rfcFrontmatter["status"]) as "implemented" | "rejected" | "superseded"
    : null;
  const refFiles = await listRefFiles(context.workspaceRoot, target.branch) ?? [];
  const packetEntry = target.manifest.packets.find((p) => p.packetId === target.packetId);
  const packetState = packetEntry?.state === "completed" || packetEntry?.completion ? "complete" as const : "open" as const;
  const review = packetState === "complete" ? await reviewState(context.workspaceRoot, target) : "missing" as const;
  const changed = target.candidate !== target.seal;
  const facts = {
    trusted: missingNodes.length === 0,
    terminal: terminalValue,
    ready: !firstMissingPipelineFact(target, refFiles),
    question: await questionState(context.workspaceRoot, target),
    changed,
    runner: missingNodes.length > 0 ? "missing" as const : runnerDiagnostic ? "error" as const : "available" as const,
    witnesses: witnesses.map((w) => w.state),
    packet: packetState,
    review,
    stampReady: target.rfcFrontmatter["status"] === "accepted",
  };
  const transition = resolveWorkTransition(facts);
  const read = [];
  for (const source of target.packet.normativeSources) {
    const raw = await readRefFile(context.workspaceRoot, target.branch, source.path);
    read.push({ path: source.path, sha256: raw === null ? source.sha256 : sha256(raw) });
  }
  const obligations = proofBindings.map((binding) => {
    const witness = witnesses.find((w) => w.nodeId === binding.nodeId);
    return {
      nodeId: binding.nodeId,
      expected: binding.command,
      observed: witness?.state === "pass" || witness?.state === "fail" ? witness.observed : null,
      evidenceKey: witness?.evidenceKey ?? null,
      state: witness?.state ?? "missing",
    };
  }).sort((a, b) => a.nodeId.localeCompare(b.nodeId));
  const reason =
    missingNodes.length > 0 ? "MISSING_VERIFIER" :
    transition.action === "verify" ? (witnesses.some((w) => w.state === "stale") ? "WITNESS_STALE" : "WITNESS_MISSING") :
    transition.action === "complete-packet" ? "PROOF_READY" :
    transition.action === "implement" ? "NO_IMPLEMENTATION_CHANGE" :
    transition.action === "review" ? "REVIEW_MISSING" :
    transition.action === "stamp" ? "STAMP_READY" :
    transition.action === "blocked" ? "STAMP_PREREQUISITE_FAILED" :
    transition.action === "done" ? "TERMINAL" : null;
  const work = baseWork({
    packet: target.packetId,
    goal: target.packet.work!.goal,
    subject: {
      product: target.product,
      branch: target.branch,
      candidate: target.candidate,
      tree: target.tree,
      seal: target.seal,
    },
    action: transition.action,
    actor: transition.actor,
    tools: transition.capabilities,
    ...(transition.disposition ? { disposition: transition.disposition } : {}),
    allowedFiles: [...target.packet.allowedFiles].sort(),
    forbiddenFiles: [...target.packet.forbiddenFiles].sort(),
    read,
    obligations,
    ...(reason ? { reason } : {}),
    decisionRef: target.packet.work!.question?.decisionRef ?? null,
  });
  const bytes = Buffer.byteLength(JSON.stringify(work), "utf8");
  if (bytes > 8192) {
    return {
      work: baseWork({
        packet: target.packetId,
        goal: target.packet.work!.goal,
        reason: "CONTEXT_TOO_LARGE",
        detail: `work view requires ${bytes} bytes; read sealed packet ${target.packetPath}`,
      }),
      facts: { terminal: terminalValue, witnesses: facts.witnesses, packet: packetState, review },
    };
  }
  return { work, facts: { terminal: terminalValue, witnesses: facts.witnesses, packet: packetState, review } };
}
