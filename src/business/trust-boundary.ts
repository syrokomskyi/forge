/*
<MODULE_CONTRACT>
<purpose>RFC-0043 trust-boundary helpers — classify product-controlled input as data/evidence and prevent it from becoming authority-bearing configuration for approve/integrate/sign/push decisions.</purpose>
<non-goals>
  <item>No sandbox implementation — subprocess isolation belongs to the execution adapter.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import path from "node:path";
import { existsSync } from "node:fs";

export type ProductControlledInputKind =
  | "manifest-data"
  | "validation-evidence"
  | "hook"
  | "local-forge-binary"
  | "plugin-override"
  | "shell-string";

export interface TrustBoundaryDecision {
  kind: ProductControlledInputKind;
  authorityBearing: boolean;
  executable: boolean;
  reason: string;
}

export function classifyProductControlledInput(kind: ProductControlledInputKind): TrustBoundaryDecision {
  switch (kind) {
    case "manifest-data":
      return {
        kind,
        authorityBearing: false,
        executable: false,
        reason: "product manifests are routing/metadata data only",
      };
    case "validation-evidence":
      return {
        kind,
        authorityBearing: false,
        executable: true,
        reason: "product validation may execute as untrusted evidence but never approval",
      };
    case "hook":
    case "local-forge-binary":
    case "plugin-override":
    case "shell-string":
      return {
        kind,
        authorityBearing: false,
        executable: false,
        reason: `${kind} is product-controlled executable input and is not authority-bearing`,
      };
  }
}

export function isPathInside(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function productLocalForgeBinary(productRoot: string): string | null {
  const candidates = [
    path.join(productRoot, "node_modules", ".bin", "forge"),
    path.join(productRoot, "node_modules", "@warpgogol", "forge", "bin", "cli.js"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

export function assertNoProductAuthorityOverride(productRoot: string): void {
  const local = productLocalForgeBinary(productRoot);
  if (local !== null) {
    throw new Error(`product-local Forge binary is not authority-bearing: ${local}`);
  }
}
