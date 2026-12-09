/*
<MODULE_CONTRACT>
<purpose>RFC-0043 synchronous business-authority resolution for flow/runtime seams that cannot await manifest IO. The authority root is the nearest enclosing forge/business@1 control plane; managed products never become their own authority root.</purpose>
<non-goals>
  <item>No lifecycle mutation and no roster targeting — async manifest.ts owns validated IO.</item>
</non-goals>
</MODULE_CONTRACT>
*/

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";

/**
 * Best-effort synchronous business-root discovery for execution seams.
 * Validation remains fail-closed in async manifest loaders; this helper only
 * decides whether an already schema-shaped control-plane declaration exists.
 */
export interface BusinessDiscovery {
  root: string | null;
  /** True when a forge.yaml on the walk could not be parsed — discovery
   * cannot prove whether the path lies inside business territory, so
   * containment decisions must treat it as inside (fail closed). */
  uncertain: boolean;
}

/** Tri-state discovery: the root when proven, plus an uncertainty marker for unparseable intermediate declarations. */
export function businessDiscoverySync(start: string): BusinessDiscovery {
  let dir = path.resolve(start);
  let uncertain = false;
  for (;;) {
    const forgeYaml = path.join(dir, "forge.yaml");
    if (existsSync(forgeYaml)) {
      try {
        const parsed = parseYaml(readFileSync(forgeYaml, "utf8")) as Record<string, unknown> | null;
        const business = parsed?.["business"];
        if (
          typeof business === "object" &&
          business !== null &&
          (business as Record<string, unknown>)["schema"] === "forge/business@1" &&
          (business as Record<string, unknown>)["role"] === "business-control-plane"
        ) {
          return { root: dir, uncertain };
        }
      } catch {
        // A malformed forge.yaml proves nothing in either direction — keep
        // walking so an enclosing valid control plane still surfaces, but
        // mark the discovery uncertain so containment refuses fail-closed
        // instead of treating the path as proven outside territory.
        uncertain = true;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return { root: null, uncertain };
    dir = parent;
  }
}

export function findBusinessRootSync(start: string): string | null {
  return businessDiscoverySync(start).root;
}

/** The authority-bearing root for a repository path: enclosing business root when present, otherwise the repository itself. */
export function authorityRootForSync(start: string): string {
  return findBusinessRootSync(start) ?? path.resolve(start);
}

/** The root-owned npm Forge binary for a managed-product path, or null when the business runtime is absent. */
export function authoritativeForgeBinaryForSync(start: string): string | null {
  const businessRoot = findBusinessRootSync(start);
  if (businessRoot === null) return null;
  const bin = path.join(businessRoot, "node_modules", ".bin", "forge");
  return existsSync(bin) ? bin : null;
}
