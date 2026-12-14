/*
<MODULE_CONTRACT>
<purpose>RFC-0043/RFC-0074 centralized-authority portable tests — hook bytes and push trust policy resolve through the business root rather than product-controlled runtime artifacts.</purpose>
<non-goals>
  <item>No full flow integration simulation — focused seam tests only.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runFlowScript } from "../../os/flow/scripts.ts";
import { readRootOwnedPushConfig } from "../../os/flow/business-policy.ts";
import { writeMinimalBusiness } from "./helpers/business-test.ts";
import type { WorkspaceIO } from "../types.ts";

let tempDir: string;
let businessRoot: string;
let productRoot: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "business-authority-test-"));
  businessRoot = path.join(tempDir, "business");
  await mkdir(businessRoot, { recursive: true });
  await writeMinimalBusiness(businessRoot, [{ id: "alpha" }]);
  productRoot = path.join(businessRoot, "products", "alpha");
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

const io = {
  exists: async (p: string) => (await import("node:fs/promises")).access(p).then(() => true, () => false),
} as unknown as WorkspaceIO;

test("flow hook bytes come from the business root even when a product hook would fail", async () => {
  await mkdir(path.join(businessRoot, "hooks"), { recursive: true });
  await writeFile(
    path.join(businessRoot, "hooks", "integration-gate.sh"),
    'echo "authority:$FORGE_AUTHORITY_ROOT"\nexit 0\n',
    "utf8",
  );
  await mkdir(path.join(productRoot, "hooks"), { recursive: true });
  await writeFile(path.join(productRoot, "hooks", "integration-gate.sh"), "exit 42\n", "utf8");

  const result = await runFlowScript(io, "integration-gate", {
    primary: productRoot,
    cwd: productRoot,
    env: {},
  });
  expect(result.status).toBe("done");
  expect(result.stdout).toContain(`authority:${businessRoot}`);
});

test("push trust anchors resolve from root-owned policy rather than product configuration", async () => {
  await appendFile(
    path.join(businessRoot, "forge.yaml"),
    "push:\n  expectedRemote: \"git@example.test:warpgogol/alpha.git\"\n  requireVerifierReview: true\n",
    "utf8",
  );
  const policy = await readRootOwnedPushConfig(productRoot);
  expect(policy?.businessRoot).toBe(businessRoot);
  expect(policy?.push.expectedRemote).toBe("git@example.test:warpgogol/alpha.git");
  expect(policy?.push.requireVerifierReview).toBe(true);

  const standalone = path.join(tempDir, "standalone");
  await mkdir(standalone, { recursive: true });
  expect(await readRootOwnedPushConfig(standalone)).toBeNull();
});
