/*
<MODULE_CONTRACT>
<purpose>Resolve lifecycle command templates declared by stack profiles. A literal command is used as written; exact ref(bindings.commands.<key>) form resolves through the target workspace forge.yaml so product bindings remain data inputs and execution stays in the targeted product cwd.</purpose>
<non-goals>
  <item>No command execution and no approval policy — resolved product commands are evidence-producing subprocess input only.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import type { ForgeRuntimeContext } from "../../../src/types.ts";
import { loadForgeConfig, resolveBinding } from "../../../src/config/forge-config.ts";

export interface LifecycleCommandResolution {
  command: string | null;
  bindingKey?: string;
}

const BINDING_REF = /^ref\((bindings\.commands\.[A-Za-z0-9_-]+)\)$/;

/** Resolve one lifecycle command template; missing/null/unreadable bindings fail closed as null. */
export function resolveLifecycleCommand(
  workspaceRoot: string,
  context: ForgeRuntimeContext,
  template: string,
  placeholders?: Record<string, string>,
): LifecycleCommandResolution {
  const trimmed = template.trim();
  const ref = BINDING_REF.exec(trimmed);
  if (ref === null) return { command: template };
  const fullKey = ref[1]!;
  const bindingKey = fullKey.slice("bindings.".length);
  try {
    const config = loadForgeConfig(workspaceRoot, context.forgeRoot);
    const resolved = resolveBinding(config, bindingKey, placeholders);
    // A binding whose value is itself ref(...) is not an executable command.
    // In particular, profile-derived semantic defaults can copy the artifact's
    // own exact reference into forge.yaml; treating that string as resolved
    // would shell out to a literal `ref` executable instead of reporting the
    // missing product binding. Indirection is not part of the binding contract,
    // so every ref-shaped value fails closed as unresolved.
    if (typeof resolved === "string" && resolved.length > 0 && !/^ref\(/.test(resolved.trim())) {
      return { command: resolved };
    }
    return { command: null, bindingKey };
  } catch {
    return { command: null, bindingKey };
  }
}

export function lifecycleBindingRefusal(
  command: "forge.build" | "forge.validate" | "forge.dev",
  subject: string,
  bindingKey: string,
): { summary: string; nextSteps: Array<{ action: string; kind: "required" }> } {
  return {
    summary: `${command}: ${subject} requires unresolved binding ${bindingKey}`,
    nextSteps: [{ action: `Set bindings.${bindingKey} in the target product forge.yaml`, kind: "required" }],
  };
}
