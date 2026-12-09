/*
<MODULE_CONTRACT>
<purpose>RFC-0043 synchronous control-plane dispatch enforcement — decide whether a CLI invocation is inside business authority territory and refuse commands whose declared topology is unsafe or unreviewed there.</purpose>
<non-goals>
  <item>No product target resolution — require-product commands own --product semantics after dispatch admits them.</item>
  <item>No operator approval policy — topology admission is separate from mutation review.</item>
</non-goals>
</MODULE_CONTRACT>
*/

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import type { ForgeCommandDefinition } from "../types.ts";
import { physicalPath, businessDiscoverySync } from "./runtime.ts";
import { resolveCommandTopology } from "./command-topology.ts";

export interface ControlPlaneDispatchDecision {
  enforced: boolean;
  admitted: boolean;
  ruleId?: "BIZ-DISPATCH-01" | "BIZ-DISPATCH-02" | "BIZ-DISPATCH-03";
  message?: string;
  fixHint?: string;
}

function isInside(parent: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Return true when cwd belongs to a managed product checkout or one of its
 * governed `<id>@…` session worktrees. Session worktrees are siblings of the
 * primary product materialization, not children of its roster path.
 */
function insideManagedProductTerritory(businessRoot: string, cwdInput: string): boolean {
  // discovery roots are physical — classify against the physical cwd too,
  // or a symlinked alias of a product path misclassifies containment.
  const cwd = physicalPath(cwdInput);
  const forgeYaml = path.join(businessRoot, "forge.yaml");
  try {
    const doc = parseYaml(readFileSync(forgeYaml, "utf8")) as { business?: { roster?: unknown } } | null;
    const rosterRel = typeof doc?.business?.roster === "string" ? doc.business.roster : "system/products.yaml";
    const rosterPath = path.join(businessRoot, rosterRel);
    if (!existsSync(rosterPath)) return false;
    const roster = parseYaml(readFileSync(rosterPath, "utf8")) as {
      products?: Array<{ id?: unknown; path?: unknown; status?: unknown }>;
    } | null;
    for (const product of roster?.products ?? []) {
      if (product.status === "extracted" || typeof product.id !== "string" || typeof product.path !== "string") continue;
      // Roster paths are evidence, not instructions: an entry resolving to
      // the business root itself (".") or outside the products/ territory
      // would classify central ground as product territory and switch off
      // enforcement where it matters most. Malformed entries prove nothing
      // and never classify.
      const productRoot = path.resolve(businessRoot, product.path);
      const productsDir = path.resolve(businessRoot, "products");
      if (!isInside(productsDir, productRoot)) continue;
      if (isInside(productRoot, cwd)) return true;
      const rel = path.relative(path.resolve(businessRoot, "products"), path.resolve(cwd));
      const first = rel.split(path.sep)[0] ?? "";
      if (!rel.startsWith("..") && first.startsWith(`${product.id}@`)) return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Control-plane enforcement applies in the authority root and in root-owned
 * territory outside managed products. It deliberately does not apply inside
 * managed product checkouts or their session worktrees.
 */
export function controlPlaneEnforcementActive(cwd: string): boolean {
  // Fail-closed admission: uncertainty means the workspace may lie inside
  // business territory behind a malformed declaration — enforcement must
  // apply rather than admit unreviewed topology. A genuinely standalone
  // workspace carries no business-shaped evidence and stays unenforced.
  const discovery = businessDiscoverySync(cwd);
  // Any uncertainty — with or without a proven enclosing root — activates
  // enforcement: the managed-product classification itself is built on the
  // same workspace evidence that failed validation, so it cannot be trusted
  // to admit unreviewed or denied topology.
  if (discovery.uncertain) return true;
  if (discovery.root === null) return false;
  return !insideManagedProductTerritory(discovery.root, cwd);
}

/** Fail-closed topology admission for a command about to execute in business authority territory. */
export function admitControlPlaneCommand(
  command: ForgeCommandDefinition,
  flags: Record<string, unknown>,
  cwd: string,
): ControlPlaneDispatchDecision {
  if (!controlPlaneEnforcementActive(cwd)) return { enforced: false, admitted: true };
  const topology = resolveCommandTopology(command.name, command.topology);
  if (topology.controlPlane === "allow") return { enforced: true, admitted: true };
  if (topology.controlPlane === "require-product") {
    if (typeof flags["product"] === "string" && flags["product"].length > 0) {
      return { enforced: true, admitted: true };
    }
    return {
      enforced: true,
      admitted: false,
      ruleId: "BIZ-DISPATCH-01",
      message: `${command.name} requires --product <id> in business control-plane territory`,
      fixHint: topology.reason ?? "pass --product <id> naming an active product in system/products.yaml",
    };
  }
  if (topology.controlPlane === "deny") {
    return {
      enforced: true,
      admitted: false,
      ruleId: "BIZ-DISPATCH-02",
      message: `${command.name} is refused in business control-plane territory`,
      fixHint: topology.reason ?? "run the command inside the owning product workspace or repair its business topology first",
    };
  }
  return {
    enforced: true,
    admitted: false,
    ruleId: "BIZ-DISPATCH-03",
    message: `${command.name} has no reviewed business control-plane topology`,
    fixHint: topology.reason ?? "declare and review the command topology before running it at the authority root",
  };
}
