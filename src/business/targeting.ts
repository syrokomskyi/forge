/*
<MODULE_CONTRACT>
<purpose>RFC-0043 product targeting — resolve --product against the business roster and produce typed targeting diagnostics before command execution.</purpose>
<non-goals>
  <item>No command execution policy beyond targeting resolution.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Diagnostic } from "../types.ts";
import { BusinessManifestError, loadBusinessRoster, resolveProductPath } from "./manifest.ts";
import { businessDiscoverySync } from "./runtime.ts";
import type { BusinessManifest, BusinessRosterEntry } from "./types.ts";
import { loadBusinessManifest } from "./manifest.ts";

export interface ProductTargetResolution {
  businessRoot: string | null;
  business: BusinessManifest | null;
  product: BusinessRosterEntry | null;
  productRoot: string | null;
  diagnostics: Diagnostic[];
}

function diagnostic(ruleId: string, message: string, fixHint: string): Diagnostic {
  return { ruleId, severity: "error", message, fixHint };
}

export async function resolveProductTarget(
  workspaceRoot: string,
  productFlag: unknown,
  options?: { forgeRoot?: string },
): Promise<ProductTargetResolution> {
  const empty = { businessRoot: null, business: null, product: null, productRoot: null, diagnostics: [] };
  const discovery = businessDiscoverySync(workspaceRoot);
  const businessRoot = discovery.root;
  // Uncertainty refuses with or without a proven enclosing root: a malformed
  // intermediate declaration means product roster resolution and target-path
  // classification stand on unproven ground, so no targeting proceeds.
  if (discovery.uncertain) {
    return {
      ...empty,
      diagnostics: [
        diagnostic(
          "BIZ-TARGET-07",
          "business discovery is uncertain here — malformed declaration evidence means the workspace may lie inside business territory, so targeting refuses rather than treating it as standalone",
          "repair the malformed business declaration surface so discovery can prove the topology, then re-run the command",
        ),
      ],
    };
  }
  if (businessRoot === null) {
    return empty;
  }
  const business = await loadBusinessManifest(businessRoot);
  if (!business) return empty;

  if (options?.forgeRoot) {
    try {
      const runtimePackage = JSON.parse(await readFile(path.join(options.forgeRoot, "package.json"), "utf8")) as {
        version?: unknown;
      };
      const runtimeMajor = typeof runtimePackage.version === "string" ? runtimePackage.version.split(".")[0] : null;
      const businessMajor = business.forgeVersion.split(".")[0];
      if (runtimeMajor !== null && runtimeMajor !== businessMajor) {
        return {
          ...empty,
          businessRoot,
          business,
          diagnostics: [
            diagnostic(
              "BIZ-TARGET-04",
              `business control plane requires Forge major ${businessMajor}, but the runtime is ${String(runtimePackage.version)}`,
              "upgrade the business control plane or run the npm-released Forge major declared in forge.yaml",
            ),
          ],
        };
      }
    } catch {
      // Development harnesses may omit a runtime package version; absence is not proof of incompatibility.
    }
  }

  if (typeof productFlag !== "string" || productFlag === "") {
    return {
      ...empty,
      businessRoot,
      business,
      diagnostics: [
        diagnostic(
          "BIZ-TARGET-01",
          "product-scoped command requires --product <id> at the business control plane",
          "pass --product <id> naming an active product in system/products.yaml",
        ),
      ],
    };
  }

  try {
    const roster = await loadBusinessRoster(businessRoot);
    const product = roster.products.find((entry) => entry.id === productFlag) ?? null;
    if (!product || product.status !== "active") {
      return {
        businessRoot,
        business,
        product: null,
        productRoot: null,
        diagnostics: [
          diagnostic(
            "BIZ-TARGET-02",
            `unknown or inactive product '${productFlag}'`,
            "choose an active product id from system/products.yaml",
          ),
        ],
      };
    }
    return {
      businessRoot,
      business,
      product,
      productRoot: await resolveProductPath(businessRoot, product.id),
      diagnostics: [],
    };
  } catch (error) {
    if (error instanceof BusinessManifestError) {
      return {
        businessRoot,
        business,
        product: null,
        productRoot: null,
        diagnostics: [diagnostic("BIZ-TARGET-03", error.message, "repair forge.yaml or system/products.yaml")],
      };
    }
    throw error;
  }
}
