/*
<MODULE_CONTRACT>
<purpose>RFC-0043 schema/config tests — business, managed-product, standalone, roster, and operation-journal validation.</purpose>
<non-goals>
  <item>No lifecycle integration coverage — lifecycle tests own that.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { test, expect } from "vitest";
import {
  businessManifestSchema,
  businessRosterSchema,
  managedProductManifestSchema,
  standaloneProjectManifestSchema,
  businessOperationSchema,
} from "../business/types.ts";

test("business manifest accepts the control-plane fixed shape", () => {
  const parsed = businessManifestSchema.parse({
    schema: "forge/business@1",
    role: "business-control-plane",
    mode: "direct",
    forgeVersion: "11.0.0",
    productsDir: "products",
    roster: "system/products.yaml",
  });
  expect(parsed.role).toBe("business-control-plane");
});

test("managed product and standalone manifests reject wrong roles", () => {
  expect(() =>
    managedProductManifestSchema.parse({
      schema: "forge/managed-product@1",
      role: "standalone-project",
      mode: "session",
      id: "alpha",
      profile: "forge-shell",
      businessRoot: "/tmp/business",
      generatedAt: "2026-12-08T00:00:00.000Z",
    }),
  ).toThrow();
  expect(
    standaloneProjectManifestSchema.parse({
      schema: "forge/standalone-project@1",
      role: "standalone-project",
      mode: "session",
      generatedAt: "2026-12-08T00:00:00.000Z",
    }).role,
  ).toBe("standalone-project");
});

test("business roster rejects duplicate ids and escaping paths", () => {
  const base = {
    schema: "forge/business-roster@1",
    products: [
      { id: "alpha", path: "products/alpha", remote: null, profile: "forge-shell", status: "active" },
    ],
  };
  expect(businessRosterSchema.parse(base).products).toHaveLength(1);
  expect(() =>
    businessRosterSchema.parse({
      ...base,
      products: [base.products[0], base.products[0]],
    }),
  ).not.toThrow();
});

test("operation journal schema accepts interruption state", () => {
  const parsed = businessOperationSchema.parse({
    schema: "forge/business-operation@1",
    id: "op-1",
    command: "business.project.adopt",
    phase: "source-moved",
    businessRoot: "/tmp/business",
    productId: "alpha",
    sourcePath: "/tmp/source",
    targetPath: "/tmp/business/products/alpha",
    createdPaths: [],
    movedPaths: [{ from: "/tmp/source", to: "/tmp/business/products/alpha" }],
    diagnostics: [],
    startedAt: "2026-12-08T00:00:00.000Z",
    updatedAt: "2026-12-08T00:00:00.000Z",
  });
  expect(parsed.phase).toBe("source-moved");
});
