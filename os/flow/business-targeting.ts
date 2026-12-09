/*
<MODULE_CONTRACT>
<purpose>Resolve the repository a flow command must govern when invoked inside a Forge business control plane. Explicit --product targets win; invocation in the direct control-plane root without a product target refuses; invocation inside an existing product repository or session worktree keeps that repository as the target.</purpose>
<non-goals>
  <item>No command-specific mutation or reporting logic.</item>
</non-goals>
<CHANGE_SUMMARY>
  <item>RFC-0043: shared flow command target resolution for direct business control planes.</item>
</CHANGE_SUMMARY>
</MODULE_CONTRACT>
*/

import path from "node:path";
import type { Diagnostic, ForgeCommandInput, ForgeRuntimeContext, WorkspaceIO } from "../../src/types.ts";

import { businessDiscoverySync } from "../../src/business/runtime.ts";
import { resolveProductTarget } from "../../src/business/targeting.ts";
import { topLevel } from "./git.ts";

export interface FlowCommandTarget {
  repoRoot: string | null;
  product: string | null;
  diagnostics: Diagnostic[];
}

function diagnostic(ruleId: string, message: string, fixHint: string): Diagnostic {
  return { ruleId, severity: "error", message, fixHint };
}

function samePath(a: string, b: string): boolean {
  return path.resolve(a) === path.resolve(b);
}

/**
 * Flow commands remain repository-local in standalone and managed-product
 * checkouts. Only the direct business control plane requires an explicit
 * target; an explicit --product is honored anywhere beneath the control plane.
 */
export async function resolveFlowCommandTarget(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
  io: WorkspaceIO,
  command: string,
): Promise<FlowCommandTarget> {
  const initialRepoRoot = await topLevel(context.workspaceRoot, io);
  if (initialRepoRoot === null) {
    return {
      repoRoot: null,
      product: null,
      diagnostics: [
        diagnostic(
          "FLOW-TARGET-01",
          `${command} must run inside a git repository`,
          "run inside the business control plane or a managed product checkout",
        ),
      ],
    };
  }

  const discovery = businessDiscoverySync(context.workspaceRoot);
  if (discovery.root === null && discovery.uncertain) {
    return {
      repoRoot: null,
      product: null,
      diagnostics: [
        diagnostic(
          "BIZ-TARGET-07",
          "business discovery is uncertain here — malformed declaration evidence means the workspace may lie inside business territory, so targeting refuses rather than treating it as standalone",
          "repair the malformed business declaration surface so discovery can prove the topology, then re-run the command",
        ),
      ],
    };
  }
  const businessRoot = discovery.root;
  if (businessRoot === null) {
    return { repoRoot: initialRepoRoot, product: null, diagnostics: [] };
  }

  const productFlag = input.flags["product"];
  if (typeof productFlag === "string" && productFlag !== "") {
    const target = await resolveProductTarget(context.workspaceRoot, productFlag, { forgeRoot: context.forgeRoot });
    if (target.diagnostics.length > 0 || target.productRoot === null) {
      return { repoRoot: null, product: null, diagnostics: target.diagnostics };
    }
    const productRepoRoot = await topLevel(target.productRoot, io);
    if (productRepoRoot === null) {
      return {
        repoRoot: null,
        product: target.product?.id ?? productFlag,
        diagnostics: [
          diagnostic(
            "BIZ-TARGET-05",
            `managed product '${productFlag}' is not inside a git repository`,
            "restore or clone the product repository before running flow commands",
          ),
        ],
      };
    }
    return { repoRoot: productRepoRoot, product: target.product?.id ?? productFlag, diagnostics: [] };
  }

  if (samePath(initialRepoRoot, businessRoot)) {
    return {
      repoRoot: null,
      product: null,
      diagnostics: [
        diagnostic(
          "BIZ-DIRECT-01",
          `business control plane is direct-mode only; ${command} requires a managed product target`,
          `run ${command} from the business root with --product <id>`,
        ),
      ],
    };
  }

  return { repoRoot: initialRepoRoot, product: null, diagnostics: [] };
}
