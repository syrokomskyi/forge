/*
<MODULE_CONTRACT>
<purpose>RFC-0043 product targeting — resolve --product against the business roster and produce typed targeting diagnostics before command execution.</purpose>
<non-goals>
  <item>No command execution policy beyond targeting resolution.</item>
</non-goals>
</MODULE_CONTRACT>
*/

import type { Diagnostic } from "../types.ts";
import { BusinessManifestError, findBusinessRoot, loadBusinessRoster, resolveProductPath } from "./manifest.ts";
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
): Promise<ProductTargetResolution> {
  const empty = { businessRoot: null, business: null, product: null, productRoot: null, diagnostics: [] };
  const businessRoot = await findBusinessRoot(workspaceRoot);
  if (businessRoot === null) return empty;
  const business = await loadBusinessManifest(businessRoot);
  if (!business) return empty;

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
