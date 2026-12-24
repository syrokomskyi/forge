/*
<MODULE_CONTRACT>
<purpose>RFC-0043 root-owned push policy resolution — inside a business topology, push/attestation trust anchors come from the business control-plane forge.yaml rather than product-controlled committed configuration.</purpose>
<non-goals>
  <item>No digest or push verdict logic — callers own evidence semantics.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
  <item>multi-product push-anchor fleet defect: root-owned roster remote wins for the matching managed product; one root-wide expectedRemote cannot anchor a multi-product fleet.</item>
</CHANGE_SUMMARY>
*/

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { loadBusinessRoster, resolveInside } from "../../src/business/manifest.ts";
import { businessDiscoverySync, physicalPath } from "../../src/business/runtime.ts";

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
  const rootExpectedRemote =
    typeof raw["expectedRemote"] === "string" && raw["expectedRemote"] !== ""
      ? raw["expectedRemote"]
      : undefined;

  // A fleet cannot have one root-wide product remote: the roster is the
  // root-owned per-product authority and already declares each product's
  // canonical remote. Match by the exact repository root rather than by the
  // product-controlled managed manifest id; a session must not be able to
  // borrow another product's anchor by editing its own declaration.
  let rosterExpectedRemote: string | undefined;
  try {
    const roster = await loadBusinessRoster(businessRoot);
    const physicalRepoRoot = physicalPath(repoRoot);
    for (const product of roster.products) {
      const declaredRoot = resolveInside(businessRoot, product.path);
      if (physicalPath(declaredRoot) !== physicalRepoRoot) continue;
      if (typeof product.remote === "string" && product.remote !== "") {
        rosterExpectedRemote = product.remote;
      }
      break;
    }
  } catch (error) {
    throw new Error(
      `business roster is unreadable — per-product push remote cannot be proven: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return {
    businessRoot,
    push: {
      ...(rosterExpectedRemote !== undefined
        ? { expectedRemote: rosterExpectedRemote }
        : rootExpectedRemote !== undefined
          ? { expectedRemote: rootExpectedRemote }
          : {}),
      ...(typeof raw["requireVerifierReview"] === "boolean" ? { requireVerifierReview: raw["requireVerifierReview"] } : {}),
      ...(typeof raw["verifierReviewedThrough"] === "string" && raw["verifierReviewedThrough"] !== "" ? { verifierReviewedThrough: raw["verifierReviewedThrough"] } : {}),
    },
  };
}
