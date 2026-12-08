/*
<MODULE_CONTRACT>
<purpose>Resolve the workspace a lifecycle command must govern in a Forge business control plane. Central invocations require --product; standalone repositories outside a business topology remain local.</purpose>
<non-goals>
  <item>No command-specific artifact, dev-server, release, or validation logic.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0043: shared lifecycle product targeting resolution.</item>
</CHANGE_SUMMARY>
*/

import type { Diagnostic, ForgeCommandInput, ForgeRuntimeContext } from "../../../src/types.ts";
import { resolveProductTarget } from "../../../src/business/targeting.ts";

export interface LifecycleTarget {
  workspaceRoot: string;
  product?: string;
  diagnostics: Diagnostic[];
}

/** Resolve lifecycle execution scope. A business control plane is never an implicit product workspace. */
export async function resolveLifecycleTarget(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<LifecycleTarget> {
  const target = await resolveProductTarget(context.workspaceRoot, input.flags["product"], {
    forgeRoot: context.forgeRoot,
  });
  if (target.businessRoot === null) {
    return { workspaceRoot: context.workspaceRoot, diagnostics: [] };
  }
  if (target.diagnostics.length > 0 || target.productRoot === null) {
    return { workspaceRoot: context.workspaceRoot, diagnostics: target.diagnostics };
  }
  return {
    workspaceRoot: target.productRoot,
    product: target.product?.id,
    diagnostics: [],
  };
}

export function lifecycleTargetSummary(command: string, diagnostics: Diagnostic[]): string {
  const first = diagnostics[0];
  return `[${command}] refused: ${first?.ruleId ?? "BIZ-TARGET"} ${first?.message ?? "product target refusal"}`;
}
