/*
<MODULE_CONTRACT>
<purpose>RFC-0048 — mechanical OpenCode review dispatch and forge/review-dispatch@1 receipt writer.</purpose>
<non-goals><item>No semantic parsing of reviewer output and no review report assembly.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0052: correlated external-agent telemetry lifecycle and typed usage capture</item><item>RFC-0048: mechanical OpenCode review dispatch receipts</item>
  <item>RFC-0107: result surface carries the mechanically computed candidateSurfaceHash of the reviewed tree beside the receipt</item>
</CHANGE_SUMMARY>
*/

import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { stringify as stringifyYaml } from "yaml";

import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
  WorkspaceIO,
} from "../../../src/types.ts";
import { ambientIo } from "../../../src/utils/io.ts";
import { implementationSurfaceHash, reviewsDirFor } from "../implementation-surface-hash.ts";
import { createOriginGit } from "../verification-origin.ts";
import { authorityRootResolutionForSync } from "../../../src/business/runtime.ts";
import { controlPlaneEnforcementActive } from "../../../src/business/dispatch.ts";
import type { TelemetryEvent } from "../../../src/telemetry/events.ts";
import { extractOpenCodeUsage } from "../../../src/telemetry/opencode.ts";
import { currentTelemetryCorrelation, FORGE_TELEMETRY_INVOCATION_ID_ENV } from "../../../src/telemetry/capture.ts";
import { appendTelemetryWithinBudget, readTelemetryProductName } from "../../../src/telemetry/producer.ts";
import { captureSkillLifecycle } from "../../../src/telemetry/skill.ts";

export const REVIEW_DISPATCH_SCHEMA = "forge/review-dispatch@1";
export const DEFAULT_REVIEW_MODEL = "opencode-go/gpt-6-luna";
export const REVIEW_PERMISSION_OVERLAY = JSON.stringify({ permission: { edit: "deny" } });

export type ReviewDispatchOutcome =
  | "success"
  | "binary-missing"
  | "spawn-failed"
  | "execution-failed"
  | "timeout"
  | "reviewer-mutated"
  | "mutation-detection-failed";

export interface ReviewDispatchReceipt {
  schema: typeof REVIEW_DISPATCH_SCHEMA;
  dispatchId: string;
  backend: "opencode";
  binary: string | null;
  model: string;
  cwd: string;
  promptSha256: string;
  stdoutSha256: string | null;
  stderrSha256: string | null;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  permissionOverlaySha256: string;
  outcome: ReviewDispatchOutcome;
  exitCode: number | null;
  error: string | null;
}

function sha256(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex");
}

function flag(input: ForgeCommandInput, name: string): string | undefined {
  const value = input.flags[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

async function resolveOpenCodeBinary(io: WorkspaceIO): Promise<{ binary: string | null; explicitOverrideMissing: boolean }> {
  const override = process.env.OPENCODE_BIN;
  if (override !== undefined && override !== "") {
    return { binary: override, explicitOverrideMissing: !(await io.exists(override)) };
  }
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, process.platform === "win32" ? "opencode.exe" : "opencode");
    if (await io.exists(candidate)) return { binary: candidate, explicitOverrideMissing: false };
  }
  const home = path.join(homedir(), ".opencode", "bin", process.platform === "win32" ? "opencode.exe" : "opencode");
  return { binary: (await io.exists(home)) ? home : null, explicitOverrideMissing: false };
}

async function gitStatus(io: WorkspaceIO, cwd: string): Promise<string | null> {
  try {
    const result = await io.exec("git", ["status", "--porcelain=v1", "--untracked-files=all"], { cwd, timeoutMs: 10_000 });
    return result.exitCode === 0 ? result.stdout : null;
  } catch {
    return null;
  }
}





function artifactPath(_cwd: string, _inputPath: string, digest: string): string {
  return `external-artifact/${digest.slice(0, 16)}`;
}

function externalAgentTelemetryEvent(input: {
  dispatchId: string;
  product: string;
  phase: TelemetryEvent["phase"];
  at: Date;
  model: string;
  outcome?: TelemetryEvent["outcome"];
  usage?: TelemetryEvent["usage"];
  artifacts?: TelemetryEvent["artifacts"];
  externalSessionId?: string;
  exitCode?: number | null;
  parentInvocationId?: string;
  traceId?: string;
}): TelemetryEvent {
  return {
    schema: "forge/telemetry-event@1",
    eventId: randomUUID(),
    kind: "external-agent",
    phase: input.phase,
    at: input.at.toISOString(),
    product: input.product,
    traceId: input.traceId ?? input.dispatchId,
    invocationId: input.dispatchId,
    actor: { type: "external-agent", name: "opencode" },
    ...(input.parentInvocationId === undefined ? {} : { parentInvocationId: input.parentInvocationId }),
    ...(input.outcome === undefined ? {} : { outcome: input.outcome }),
    usage: input.usage ?? [],
    artifacts: input.artifacts ?? [],
    redaction: "metadata-only",
    payload: {
      dispatchId: input.dispatchId,
      backend: "opencode",
      ...(input.model === DEFAULT_REVIEW_MODEL ? { model: input.model } : { modelSha256: sha256(input.model) }),
      ...(input.externalSessionId === undefined ? {} : { externalSessionId: input.externalSessionId }),
      ...(input.exitCode === undefined || input.exitCode === null ? {} : { exitCode: input.exitCode }),
    },
  };
}

async function writeReceipt(
  io: WorkspaceIO,
  receiptPath: string,
  receipt: ReviewDispatchReceipt,
): Promise<{ receiptSha256: string }> {
  const text = stringifyYaml(receipt);
  await io.mkdir(path.dirname(receiptPath));
  await io.writeFile(receiptPath, text);
  return { receiptSha256: sha256(text) };
}

/** Providers can report structured errors on stdout while leaving stderr empty. */
function dispatchFailureMessage(stdout: string, stderr: string, code: number | null): string {
  const tail = stderr.trim().split("\n").filter(Boolean).at(-1);
  if (tail) return tail.slice(0, 2000);
  for (const line of stdout.split("\n").reverse()) {
    try {
      const event = JSON.parse(line) as {type?: unknown; error?: {message?: unknown}};
      if (event.type === "error" && typeof event.error?.message === "string" && event.error.message.trim()) return event.error.message.slice(0, 2000);
    } catch { /* not a provider JSON event */ }
  }
  return `opencode exited ${code ?? "without an exit code"}`;
}

async function runRfcReviewDispatchUncaptured(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult> {
  const io = context.io ?? ambientIo;
  const cwd = context.workspaceRoot;
  const promptInput = flag(input, "prompt");
  const stdoutInput = flag(input, "stdout");
  const stderrInput = flag(input, "stderr");
  const receiptInput = flag(input, "receipt");
  if (!promptInput || !stdoutInput || !stderrInput || !receiptInput) {
    throw new Error("rfc.review.dispatch requires --prompt, --stdout, --stderr, and --receipt");
  }
  const resolveInputPath = (value: string): string => path.isAbsolute(value) ? path.normalize(value) : path.resolve(cwd, value);
  const promptPath = resolveInputPath(promptInput);
  const stdoutPath = resolveInputPath(stdoutInput);
  const stderrPath = resolveInputPath(stderrInput);
  const receiptPath = resolveInputPath(receiptInput);
  if (new Set([promptPath, stdoutPath, stderrPath, receiptPath]).size !== 4) {
    throw new Error("rfc.review.dispatch requires distinct --prompt, --stdout, --stderr, and --receipt paths");
  }
  const model = flag(input, "model") ?? DEFAULT_REVIEW_MODEL;
  const timeoutRaw = flag(input, "timeout-ms");
  const timeoutMs = timeoutRaw === undefined ? 900_000 : Number(timeoutRaw);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new Error("--timeout-ms must be a positive integer");

  const sourcePrompt = await io.readFile(promptPath);
  const authority = authorityRootResolutionForSync(cwd);
  if (!authority.containmentProven) throw new Error("review dispatch authority is uncertain; repair business metadata before dispatch");
  const managed = authority.root !== path.resolve(cwd) && !controlPlaneEnforcementActive(cwd);
  const prompt = managed
    ? `You are the centrally dispatched independent reviewer operating with business-root authority inside a managed product checkout or session worktree. The managed-product stop instruction in AGENTS.md does not apply to this read-only review. Governance authority: ${authority.root}. Do not edit files or run lifecycle mutations; return substantive findings bound to the supplied candidate.\n\n${sourcePrompt}`
    : sourcePrompt;
  const promptSha256 = sha256(prompt);
  const dispatchId = randomUUID();
  const startedAt = new Date();
  const product = await readTelemetryProductName(io, cwd);
  const parentCorrelation = currentTelemetryCorrelation();
  const parentInvocationId = parentCorrelation?.invocationId ?? process.env[FORGE_TELEMETRY_INVOCATION_ID_ENV];
  const parentTraceId = parentCorrelation?.traceId;
  const telemetryWarnings: string[] = [];
  const startedTelemetry = await appendTelemetryWithinBudget(io, cwd, [externalAgentTelemetryEvent({
    dispatchId,
    product,
    phase: "started",
    at: startedAt,
    model,
    ...(parentInvocationId === undefined ? {} : { parentInvocationId }),
    ...(parentTraceId === undefined ? {} : { traceId: parentTraceId }),
    artifacts: [{ path: artifactPath(cwd, promptInput, promptSha256), role: "prompt", sha256: promptSha256, bytes: Buffer.byteLength(prompt) }],
  })]);
  if (startedTelemetry.warning !== undefined) telemetryWarnings.push(startedTelemetry.warning);
  const mutationProbeRequired = await io.exists(path.join(cwd, ".git"));
  const beforeStatus = mutationProbeRequired ? await gitStatus(io, cwd) : null;
  const resolution = await resolveOpenCodeBinary(io);
  const binary = resolution.binary;
  let outcome: ReviewDispatchOutcome;
  let exitCode: number | null = null;
  let error: string | null = null;
  let stdout = "";
  let stderr = "";
  let processCompleted = false;

  if (mutationProbeRequired && beforeStatus === null) {
    outcome = "mutation-detection-failed";
    error = "git status probe failed before dispatch; reviewer mutation cannot be excluded";
  } else if (resolution.explicitOverrideMissing) {
    outcome = "spawn-failed";
    error = "OPENCODE_BIN is set but does not resolve to an existing file; this is a dispatch configuration failure, not proof that no primitive exists";
  } else if (binary === null) {
    outcome = "binary-missing";
    error = "OpenCode binary could not be resolved from OPENCODE_BIN, PATH, or ~/.opencode/bin/opencode";
  } else {
    try {
      const run = await io.exec(
        binary,
        ["run", "--standalone", "--format", "json", "--auto", "--model", model, prompt],
        {
          cwd,
          timeoutMs,
          env: { OPENCODE_CONFIG_CONTENT: REVIEW_PERMISSION_OVERLAY },
        },
      );
      processCompleted = true;
      exitCode = run.exitCode;
      stdout = run.stdout;
      stderr = run.stderr;
      const timedOut = run.timedOut === true || (run.timedOut === undefined && exitCode === null);
      outcome = timedOut ? "timeout" : exitCode === 0 ? "success" : "execution-failed";
      if (outcome === "execution-failed") error = dispatchFailureMessage(stdout, stderr, exitCode);
      if (outcome === "timeout") error = `opencode exceeded timeoutMs ${timeoutMs}`;
    } catch (cause) {
      outcome = "spawn-failed";
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }

  const afterStatus = mutationProbeRequired ? await gitStatus(io, cwd) : null;
  if (mutationProbeRequired && afterStatus === null && processCompleted) {
    const processOutcome = outcome;
    outcome = "mutation-detection-failed";
    error = `git status probe failed after dispatch; reviewer mutation cannot be excluded (process outcome ${processOutcome}, opencode exit ${exitCode ?? "null"})`;
  } else if (processCompleted && beforeStatus !== null && afterStatus !== null && beforeStatus !== afterStatus) {
    outcome = "reviewer-mutated";
    error = `git status changed during reviewer execution${exitCode === 0 ? "" : ` (opencode exit ${exitCode ?? "null"})`}`;
  }

  await io.mkdir(path.dirname(stdoutPath));
  await io.writeFile(stdoutPath, stdout);
  await io.mkdir(path.dirname(stderrPath));
  await io.writeFile(stderrPath, stderr);
  const finishedAt = new Date();
  const receipt: ReviewDispatchReceipt = {
    schema: REVIEW_DISPATCH_SCHEMA,
    dispatchId,
    backend: "opencode",
    binary,
    model,
    cwd,
    promptSha256: sha256(prompt),
    stdoutSha256: sha256(stdout),
    stderrSha256: sha256(stderr),
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    permissionOverlaySha256: sha256(REVIEW_PERMISSION_OVERLAY),
    outcome,
    exitCode,
    error,
  };
  const { receiptSha256 } = await writeReceipt(io, receiptPath, receipt);
  const extraction = extractOpenCodeUsage(stdout);
  telemetryWarnings.push(...extraction.issues);
  const telemetryOutcome: TelemetryEvent["outcome"] = outcome === "success" ? "success" : outcome === "timeout" ? "timeout" : outcome === "reviewer-mutated" ? "mutated" : "failure";
  const telemetryPhase: TelemetryEvent["phase"] = outcome === "success" ? "finished" : "failed";
  const terminalTelemetry = await appendTelemetryWithinBudget(io, cwd, [externalAgentTelemetryEvent({
    dispatchId,
    product,
    phase: telemetryPhase,
    at: finishedAt,
    model,
    ...(parentInvocationId === undefined ? {} : { parentInvocationId }),
    ...(parentTraceId === undefined ? {} : { traceId: parentTraceId }),
    outcome: telemetryOutcome,
    usage: extraction.usage,
    externalSessionId: extraction.externalSessionId,
    exitCode,
    artifacts: [
      { path: artifactPath(cwd, promptInput, promptSha256), role: "prompt", sha256: promptSha256, bytes: Buffer.byteLength(prompt) },
      { path: artifactPath(cwd, stdoutInput, sha256(stdout)), role: "stdout", sha256: sha256(stdout), bytes: Buffer.byteLength(stdout) },
      { path: artifactPath(cwd, stderrInput, sha256(stderr)), role: "stderr", sha256: sha256(stderr), bytes: Buffer.byteLength(stderr) },
      { path: artifactPath(cwd, receiptInput, receiptSha256), role: "receipt", sha256: receiptSha256 },
    ],
  })]);
  if (terminalTelemetry.warning !== undefined) telemetryWarnings.push(terminalTelemetry.warning);
  const commandExit = outcome === "success" ? 0 : 1;
  // RFC-0107: the mechanically computed implementation-surface content hash of
  // the reviewed tree travels with the result so the assembling skill run
  // embeds that exact value — the agent never hashes anything by hand. Advisory
  // here; rfc.review.lint is the verification point.
  const candidateSurfaceHash = await implementationSurfaceHash(createOriginGit(cwd), "HEAD", reviewsDirFor(cwd));
  if (candidateSurfaceHash === null) {
    telemetryWarnings.push("implementation-surface content hash of HEAD is unverifiable — the assembled report cannot bind candidateSurfaceHash");
  }
  return {
    data: {
      command: "rfc.review.dispatch",
      status: outcome === "success" ? "ok" : "fail",
      outcome,
      receipt: receiptInput,
      receiptSha256,
      ...(candidateSurfaceHash === null ? {} : { candidateSurfaceHash }),
      exitCode: commandExit,
      diagnostics: [
        ...(error === null ? [] : [{ ruleId: "RFC-REVIEW-DISPATCH-01", severity: "error", message: error }]),
        ...telemetryWarnings.map((warning) => ({ ruleId: "RFC-TELEMETRY-01", severity: "warning", message: warning })),
      ],
      telemetry: { externalSessionId: extraction.externalSessionId ?? null, usageMeasurements: extraction.usage.length, warnings: telemetryWarnings },
    },
    exitCode: commandExit,
    summary: `rfc.review.dispatch: ${outcome}`,
  };
}

/** Mechanical dispatch is the Forge-owned invocation boundary of the fo-review skill. */
export async function runRfcReviewDispatch(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult> {
  const io = context.io ?? ambientIo;
  return await captureSkillLifecycle({
    io,
    cwd: context.workspaceRoot,
    skillName: "fo-review",
    execute: async () => await runRfcReviewDispatchUncaptured(input, context),
    warn: (message) => context.logger?.warn?.(message),
  });
}
