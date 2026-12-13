/*
<MODULE_CONTRACT>
<purpose>rfc.work.complete — narrow W01 adapter from a targeted RFC work subject
to the native program.packet.complete handler. It establishes target/subject
facts first, forwards lease authority unchanged, and never opens leases itself.</purpose>
<non-goals><item>No business-wide program command access and no commit authority.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>W01: initial targeted completion adapter.</item></CHANGE_SUMMARY>
*/

import type { ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../../../src/types.ts";
import { gitHead, gitIsClean } from "../../program/discovery.ts";
import { runComplete, type CompleteResultData } from "../../program/handlers/complete.ts";
import { defaultBranch, resolveWorkTarget } from "../work-target.ts";

export async function runRfcWorkComplete(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<CompleteResultData & { workAdapter?: Record<string, unknown> }>> {
  const id = typeof input.flags["id"] === "string" ? input.flags["id"] : "";
  const candidate = typeof input.flags["candidate"] === "string" ? input.flags["candidate"] : "";
  const steward = typeof input.flags["steward"] === "string" ? input.flags["steward"] : "";
  const branch = typeof input.flags["branch"] === "string" ? input.flags["branch"] : await defaultBranch(context.workspaceRoot);
  const failure = (rule: string, message: string): ForgeCommandResult<CompleteResultData> => ({
    data: { command: "rfc.work.complete", status: "fail", program: id, packetId: "", filesModified: [], violations: [{ rule, message }] },
    exitCode: 1,
    summary: `rfc.work.complete: ${rule}`,
  });
  if (!id || !/^[0-9a-f]{40}$/.test(candidate) || !steward) {
    return failure("WORK-COMPLETE-01", "--id, full --candidate, and --steward are required");
  }
  const resolution = await resolveWorkTarget(context.workspaceRoot, id, branch);
  if (!resolution.ok) return failure(resolution.reason, resolution.message);
  const target = resolution.target;
  if (target.candidate !== candidate) return failure("CANDIDATE_MOVED", `branch ${branch} resolves ${target.candidate}, not ${candidate}`);
  // W01 direct writable checkout support: the bound branch must be the current
  // writable checkout. Other topologies resolve through the product re-entry
  // path before this adapter runs; here a mismatch is a refusal, never a fallback.
  const currentBranch = await defaultBranch(context.workspaceRoot);
  const head = await gitHead(context.workspaceRoot);
  if (currentBranch !== branch || head !== candidate) {
    return failure("TARGET_MISMATCH", `writable checkout is ${currentBranch}@${head}; requested ${branch}@${candidate}`);
  }
  if (!(await gitIsClean(context.workspaceRoot))) {
    return failure("TARGET_DIRTY", "bound checkout must be clean before native completion writes its exact paths");
  }
  const forwarded: ForgeCommandInput = {
    argv: [],
    flags: {
      program: target.program,
      packet: target.packetId,
      steward,
      "implementation-head": candidate,
      ...(typeof input.flags["lease-token"] === "string" ? { "lease-token": input.flags["lease-token"] } : {}),
      ...(input.flags["bootstrap"] === true ? { bootstrap: true } : {}),
      ...(typeof input.flags["seal-commit"] === "string" ? { "seal-commit": input.flags["seal-commit"] } : {}),
      ...(typeof input.flags["idempotency-key"] === "string" ? { "idempotency-key": input.flags["idempotency-key"] } : {}),
    },
  };
  const result = await runComplete(forwarded, context);
  const data = result.data as CompleteResultData;
  return {
    ...result,
    data: {
      ...data,
      command: "rfc.work.complete",
      workAdapter: { rfc: target.program, branch, candidate, seal: target.seal },
    },
    summary: result.summary?.replace("program.packet.complete", "rfc.work.complete"),
  };
}
