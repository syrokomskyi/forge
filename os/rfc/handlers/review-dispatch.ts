/*
<MODULE_CONTRACT>
<purpose>RFC-0048 — mechanical OpenCode review dispatch and forge/review-dispatch@1 receipt writer.</purpose>
<non-goals><item>No semantic parsing of reviewer output and no review report assembly.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0052: correlated external-agent telemetry lifecycle and typed usage capture</item><item>RFC-0048: mechanical OpenCode review dispatch receipts</item></CHANGE_SUMMARY>
*/

import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
  WorkspaceIO,
} from "../../../src/types.ts";
import { ambientIo } from "../../../src/utils/io.ts";
import type { TelemetryEvent } from "../../../src/telemetry/events.ts";
import { extractOpenCodeUsage } from "../../../src/telemetry/opencode.ts";
import { appendTelemetryEvents, type TelemetryWriteResult } from "../../../src/telemetry/store.ts";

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



const TELEMETRY_WRITE_BUDGET_MS = 1_000;

async function appendTelemetryWithinBudget(io: WorkspaceIO, cwd: string, events: readonly TelemetryEvent[]): Promise<TelemetryWriteResult> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<TelemetryWriteResult>((resolve) => {
    timer = setTimeout(() => resolve({ written: 0, warning: `telemetry write exceeded ${TELEMETRY_WRITE_BUDGET_MS}ms budget` }), TELEMETRY_WRITE_BUDGET_MS);
    timer.unref?.();
  });
  const write = appendTelemetryEvents(io, cwd, events);
  const result = await Promise.race([write, timeout]);
  if (timer !== undefined) clearTimeout(timer);
  if (result.warning?.includes("exceeded")) {
    const healthId = randomUUID();
    const health: TelemetryEvent = {
      schema: "forge/telemetry-event@1",
      eventId: healthId,
      kind: "telemetry-health",
      phase: "completed",
      at: new Date().toISOString(),
      product: events[0]?.product ?? "unknown",
      traceId: healthId,
      invocationId: healthId,
      actor: { type: "forge", name: "forge-review-dispatch" },
      outcome: "unknown",
      usage: [{ name: "uncertainTelemetryEvents", value: events.length, semantic: "count", unit: "count", source: "forge-runtime", fidelity: "derived" }],
      artifacts: [],
      redaction: "metadata-only",
      payload: { reasonClass: "write-timeout", writeOutcome: "timeout-uncertain", originalInvocationIds: events.map((event) => event.invocationId) },
    };
    void appendTelemetryEvents(io, cwd, [health]).catch(() => undefined);
    return { written: 0, warning: `${result.warning}; outcome uncertain; one-shot telemetry-health accounting dispatched` };
  }
  return result;
}

async function readProductName(io: WorkspaceIO, cwd: string): Promise<string> {
  try {
    const parsed = parseYaml(await io.readFile(path.join(cwd, "forge.yaml"))) as Record<string, unknown>;
    const project = typeof parsed["project"] === "object" && parsed["project"] !== null ? parsed["project"] as Record<string, unknown> : undefined;
    return typeof project?.["name"] === "string" && project["name"] !== "" ? project["name"] as string : "unknown";
  } catch {
    return "unknown";
  }
}

function artifactPath(cwd: string, inputPath: string, digest: string): string {
  const absolute = path.isAbsolute(inputPath) ? inputPath : path.resolve(cwd, inputPath);
  const relative = path.relative(cwd, absolute);
  if (!relative.startsWith("..") && !path.isAbsolute(relative)) return relative;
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
}): TelemetryEvent {
  return {
    schema: "forge/telemetry-event@1",
    eventId: randomUUID(),
    kind: "external-agent",
    phase: input.phase,
    at: input.at.toISOString(),
    product: input.product,
    traceId: input.dispatchId,
    invocationId: input.dispatchId,
    actor: { type: "external-agent", name: "opencode" },
    ...(input.outcome === undefined ? {} : { outcome: input.outcome }),
    usage: input.usage ?? [],
    artifacts: input.artifacts ?? [],
    redaction: "metadata-only",
    payload: {
      dispatchId: input.dispatchId,
      backend: "opencode",
      model: input.model,
      ...(input.externalSessionId === undefined ? {} : { externalSessionId: input.externalSessionId }),
      ...(input.exitCode === undefined ? {} : { exitCode: input.exitCode }),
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

export async function runRfcReviewDispatch(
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

  const prompt = await io.readFile(promptPath);
  const promptSha256 = sha256(prompt);
  const dispatchId = randomUUID();
  const startedAt = new Date();
  const product = await readProductName(io, cwd);
  const telemetryWarnings: string[] = [];
  const startedTelemetry = await appendTelemetryWithinBudget(io, cwd, [externalAgentTelemetryEvent({
    dispatchId,
    product,
    phase: "started",
    at: startedAt,
    model,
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
      if (outcome === "execution-failed") error = stderr.trim().split("\n").at(-1) ?? `opencode exited ${exitCode}`;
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
  return {
    data: {
      command: "rfc.review.dispatch",
      status: outcome === "success" ? "ok" : "fail",
      outcome,
      receipt: receiptInput,
      receiptSha256,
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
