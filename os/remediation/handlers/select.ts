/*
<MODULE_CONTRACT>
<purpose>RFC-0087 remediation.select — digest-bound operator selection and plan approval events.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial select handler.</item></CHANGE_SUMMARY>
*/

import { join } from "node:path";

import type { ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../../../src/types.ts";
import { resolveIo } from "../../../src/utils/io.ts";
import { deriveRemediationProposals } from "../derive.ts";
import { appendRemediationEvent, loadRemediationEvents, sha256Text, withRemediationWriteLock } from "../store.ts";
import { remediationWindowsRefusal } from "../windows.ts";
import type { PlatformRefusal } from "../../../src/platform/platform.ts";

export interface RemediationSelectResult { command: "remediation.select"; status: "pass" | "fail"; artifacts: string[]; counts: Record<string, number>; diagnostics: Array<{ rule: string; message: string; fixHint?: string }>; error?: PlatformRefusal }
function fail(msg: string, rule = "REM-SELECT-01"): ForgeCommandResult<RemediationSelectResult> { return { data: { command: "remediation.select", status: "fail", artifacts: [], counts: {}, diagnostics: [{ rule, message: msg }] }, exitCode: 1, summary: msg }; }
const rank = { low: 0, medium: 1, high: 2 } as const;

export async function runRemediationSelect(input: ForgeCommandInput, context: ForgeRuntimeContext): Promise<ForgeCommandResult<RemediationSelectResult>> {
  if (process.platform === "win32") { const refusal = remediationWindowsRefusal("remediation.select"); return { data: { command: "remediation.select", status: "fail", artifacts: [], counts: {}, diagnostics: [{ rule: refusal.error.id, message: refusal.message }], error: refusal.error }, exitCode: 1, summary: refusal.message }; }
  const io = resolveIo(context.io);
  const proposalId = input.flags["proposal"];
  const digest = input.flags["digest"];
  const by = input.flags["by"];
  const reason = input.flags["reason"];
  if (typeof proposalId !== "string" || typeof digest !== "string" || typeof by !== "string" || !by.startsWith("human:") || typeof reason !== "string" || reason.trim() === "") {
    return fail("select requires --proposal, --digest, --by human:<handle>, and non-empty --reason");
  }
  if (process.env["AI_AGENT"] !== undefined || process.env["WERKSTATT_AGENT_ID"] !== undefined) {
    return fail("remediation.select is operator-only; an agent runtime environment may not record human selection or plan approval", "REM-SELECT-05");
  }
  const riskOverride = typeof input.flags["risk-tier"] === "string" ? String(input.flags["risk-tier"]) : undefined;
  if (riskOverride !== undefined && !["low", "medium", "high"].includes(riskOverride)) return fail("--risk-tier must be low, medium, or high");
  try {
    return await withRemediationWriteLock(context.workspaceRoot, io, async () => {
      const stored = await loadRemediationEvents(context.workspaceRoot, io);
      if (stored.malformed.length > 0) return fail(`malformed remediation event store: ${stored.malformed[0]}`, "REM-STORE-01");
      const derived = deriveRemediationProposals(stored.events);
      const current = derived.proposals.find((p) => p.proposal.proposalId === proposalId);
      if (!current) return fail(`proposal ${proposalId} is not an actionable current proposal`, "REM-SELECT-02");
      if (current.digest !== digest) return fail(`selection digest ${digest} is stale for ${proposalId}; current digest is ${current.digest}`, "REM-SELECT-03");
      if (riskOverride !== undefined && rank[riskOverride as keyof typeof rank] < rank[current.proposal.riskTier]) return fail("operator selection may raise but never lower the deterministic risk floor", "REM-SELECT-04");
      let planRef: string | undefined; let planSha256: string | undefined;
      if (typeof input.flags["plan"] === "string") {
        planRef = String(input.flags["plan"]).replaceAll("\\", "/");
        if (planRef.startsWith("/") || planRef.includes("..")) return fail("--plan must be workspace-relative and non-escaping");
        try { planSha256 = sha256Text(await io.readFile(join(context.workspaceRoot, planRef))); }
        catch (error) { return fail(`plan artifact cannot be read: ${(error as Error).message}`); }
      }
      const written = await appendRemediationEvent(context.workspaceRoot, "proposal-selected", by, {
        proposalId, proposalDigest: digest, selectedBy: by, reason,
        ...(riskOverride !== undefined ? { riskTier: riskOverride } : {}),
        ...(planRef !== undefined ? { planRef, planSha256 } : {}),
      }, io);
      return { data: { command: "remediation.select", status: "pass", artifacts: [written.path], counts: { selected: 1 }, diagnostics: [] }, exitCode: 0, summary: `selected ${proposalId}` };
    });
  } catch (error) { return fail((error as Error).message, "REM-SELECT-05"); }
}
