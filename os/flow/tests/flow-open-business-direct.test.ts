/*
<MODULE_CONTRACT>
<purpose>RFC-0043 flow targeting tests — business control-plane direct-mode refusal and centrally targeted managed-product session opening.</purpose>
<non-goals>
  <item>No general flow.open behavior coverage — existing flow tests own that.</item>
</non-goals>
</MODULE_CONTRACT>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runFlowOpen } from "../handlers/flow-open.ts";
import { runFlowStatus } from "../handlers/flow-status.ts";
import { runFlowDiscard } from "../handlers/flow-discard.ts";
import {
  gitFixture,
  initGitRepo,
  makeBusinessContext,
  writeMinimalBusiness,
} from "../../../src/tests/helpers/business-test.ts";

let tempDir: string;
let businessRoot: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "flow-business-test-"));
  businessRoot = path.join(tempDir, "business");
  await mkdir(businessRoot, { recursive: true });
  await writeMinimalBusiness(businessRoot, [{ id: "alpha" }]);
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

test("flow.open refuses the business control plane because direct mode has no autosessions", async () => {
  const result = await runFlowOpen(
    { argv: [], flags: { kind: "session", slug: "direct-refusal" } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode).toBe(1);
  expect(result.data?.diagnostics[0]?.ruleId).toBe("BIZ-DIRECT-01");
  expect(result.data?.opened).toBe(false);
});

test("flow.open --product targets the managed product repository", async () => {
  const productRoot = path.join(businessRoot, "products", "alpha");
  await initGitRepo(productRoot);
  await gitFixture(productRoot, ["checkout", "-b", "develop"]);
  const result = await runFlowOpen(
    { argv: [], flags: { kind: "session", slug: "central-session", product: "alpha", "dry-run": true } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode, JSON.stringify(result.data?.diagnostics)).toBe(0);
  expect(result.data?.branch).toMatch(/^auto\/session-\d{6}-\d{2}-central-session$/);
  expect(result.data?.worktree).toContain("alpha@auto-session-");
});

test("flow.status refuses the direct business root without --product", async () => {
  await initGitRepo(businessRoot);
  const result = await runFlowStatus(
    { argv: [], flags: {} },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode).toBe(1);
  expect(result.data?.diagnostics[0]?.ruleId).toBe("BIZ-DIRECT-01");
});

test("flow.status --product reports the managed product primary, not the control plane", async () => {
  await initGitRepo(businessRoot);
  const productRoot = path.join(businessRoot, "products", "alpha");
  await initGitRepo(productRoot);
  await gitFixture(productRoot, ["checkout", "-b", "develop"]);

  const result = await runFlowStatus(
    { argv: [], flags: { product: "alpha" } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode, JSON.stringify(result.data?.diagnostics)).toBe(0);
  expect(result.data?.primary.path).toBe(productRoot);
});

test("flow.discard refuses the direct business root without --product before branch validation", async () => {
  await initGitRepo(businessRoot);
  const result = await runFlowDiscard(
    { argv: [], flags: { reason: "operator cancelled" } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode).toBe(1);
  expect(result.data?.diagnostics[0]?.ruleId).toBe("BIZ-DIRECT-01");
});
