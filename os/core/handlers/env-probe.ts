/*
<MODULE_CONTRACT>
<purpose>forge env.probe — read-only machine capability report using forge/env-probe@1; required capability gaps fail honestly while recommended/optional gaps remain non-blocking.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial env.probe handler.</item>
</CHANGE_SUMMARY>
*/

import type { ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../../../src/types.ts";
import { probeEnvironment, type EnvProbeReport } from "../../../src/platform/env.ts";
import { resolveIo } from "../../../src/utils/io.ts";

export async function runEnvProbe(
  _input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<EnvProbeReport>> {
  const io = resolveIo(context.io);
  const report = await probeEnvironment({
    runner: (command, args) => io.exec(command, args, { timeoutMs: 10_000 }),
  });
  const missingRequired = report.capabilities.filter(
    (c) => c.requirement === "required" && c.status !== "present" && c.status !== "not-applicable",
  );
  return {
    data: report,
    exitCode: report.ok ? 0 : 1,
    summary: report.ok
      ? `env.probe: ok — all required capabilities present on ${report.platform}`
      : `env.probe: FAIL — missing/misconfigured required capabilities: ${missingRequired.map((c) => c.id).join(", ")}`,
    nextSteps: missingRequired.map((c) => ({
      action: `${c.id}: ${c.detail}${c.remediationId ? ` (remediation: ${c.remediationId})` : ""}`,
      kind: "required" as const,
    })),
  };
}
