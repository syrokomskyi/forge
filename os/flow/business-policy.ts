/*
<MODULE_CONTRACT>
<purpose>RFC-0043 root-owned push policy resolution — inside a business topology, push/attestation trust anchors come from the business control-plane forge.yaml rather than product-controlled committed configuration.</purpose>
<non-goals>
  <item>No digest or push verdict logic — callers own evidence semantics.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { businessDiscoverySync } from "../../src/business/runtime.ts";

export interface RootOwnedPushConfig {
  businessRoot: string;
  push: {
    expectedRemote?: string;
    requireVerifierReview?: boolean;
    verifierReviewedThrough?: string;
  };
}

/**
 * Read push policy from the enclosing business control plane. Returns null
 * when this repository is not inside an RFC-0043 business topology. Inside
 * one, an unreadable root forge.yaml throws: product configuration is never
 * a fallback authority-bearing substitute.
 */
export async function readRootOwnedPushConfig(repoRoot: string): Promise<RootOwnedPushConfig | null> {
  const discovery = businessDiscoverySync(repoRoot);
  if (discovery.uncertain) {
    throw new Error(
      "business-territory discovery is uncertain — push policy cannot be proven absent, so pushing is refused rather than treated as policy-free",
    );
  }
  const businessRoot = discovery.root;
  if (!businessRoot) return null;
  const filePath = join(businessRoot, "forge.yaml");
  if (!existsSync(filePath)) throw new Error(`business control-plane forge.yaml is missing: ${filePath}`);
  const doc = parseYaml(await readFile(filePath, "utf8")) as { push?: Record<string, unknown> } | null;
  const raw = doc?.push ?? {};
  return {
    businessRoot,
    push: {
      ...(typeof raw["expectedRemote"] === "string" && raw["expectedRemote"] !== "" ? { expectedRemote: raw["expectedRemote"] } : {}),
      ...(typeof raw["requireVerifierReview"] === "boolean" ? { requireVerifierReview: raw["requireVerifierReview"] } : {}),
      ...(typeof raw["verifierReviewedThrough"] === "string" && raw["verifierReviewedThrough"] !== "" ? { verifierReviewedThrough: raw["verifierReviewedThrough"] } : {}),
    },
  };
}
