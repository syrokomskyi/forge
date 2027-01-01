/*
<MODULE_CONTRACT>
<purpose>RFC-0043 flow targeting tests — business control-plane direct-mode refusal and centrally targeted managed-product session opening.</purpose>
<non-goals>
  <item>No general flow.open behavior coverage — existing flow tests own that.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { access, mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runFlowOpen } from "../handlers/flow-open.ts";
import { runFlowStatus } from "../handlers/flow-status.ts";
import { runFlowDiscard } from "../handlers/flow-discard.ts";
import { runFlowCheck } from "../handlers/flow-check.ts";
import { runFlowVersion } from "../handlers/flow-version.ts";
import { runFlowPeers } from "../handlers/flow-peers.ts";
import { runFlowSweptList, runFlowSweptGc } from "../handlers/flow-swept.ts";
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
  const branchesBefore = await gitFixture(productRoot, ["branch", "--list"]);
  const worktreesBefore = await gitFixture(productRoot, ["worktree", "list", "--porcelain"]);
  const result = await runFlowOpen(
    { argv: [], flags: { kind: "session", slug: "central-session", product: "alpha", "dry-run": true } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode, JSON.stringify(result.data?.diagnostics)).toBe(0);
  expect(result.data?.branch).toMatch(/^auto\/session-\d{6}-\d{2}-central-session$/);
  expect(result.data?.worktree).toContain("alpha@auto-session-");
  expect(result.data?.opened).toBe(false);
  expect(result.summary).toContain("preview: would open");
  expect(result.nextSteps?.[0]?.action).toContain("without --dry-run");
  expect(await gitFixture(productRoot, ["branch", "--list"])).toBe(branchesBefore);
  expect(await gitFixture(productRoot, ["worktree", "list", "--porcelain"])).toBe(worktreesBefore);
  await expect(access(result.data!.worktree!)).rejects.toThrow();
  const applied = await runFlowOpen(
    { argv: [], flags: { kind: "session", slug: "central-session", product: "alpha" } },
    makeBusinessContext(businessRoot),
  );
  expect(applied.exitCode).toBe(0);
  expect(applied.data?.opened).toBe(true);
  expect(applied.data?.branch).toBe(result.data?.branch);
  expect(applied.summary).toContain("opened");
  await expect(access(applied.data!.worktree!)).resolves.toBeUndefined();
});

test("managed session without setup reports skipped and has no local Forge shim", async () => {
  const productRoot = path.join(businessRoot, "products", "alpha");
  await initGitRepo(productRoot);
  await gitFixture(productRoot, ["checkout", "-b", "develop"]);
  const result = await runFlowOpen(
    { argv: [], flags: { kind: "session", slug: "setup-truth", product: "alpha" } },
    makeBusinessContext(businessRoot),
  );
  expect(result.exitCode, JSON.stringify(result.data?.diagnostics)).toBe(0);
  expect(result.data?.setup?.status).toBe("skipped");
  expect(result.summary).toContain("setup skipped");
  await expect(access(path.join(result.data!.worktree!, "node_modules", ".bin", "forge"))).rejects.toThrow();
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


test("read-only flow inquiry commands refuse the direct business root without --product", async () => {
  await initGitRepo(businessRoot);
  const context = makeBusinessContext(businessRoot);

  const check = await runFlowCheck({ argv: [], flags: {} }, context);
  expect(check.exitCode).toBe(1);
  expect(check.data?.diagnostics[0]?.ruleId).toBe("BIZ-DIRECT-01");

  const version = await runFlowVersion({ argv: [], flags: {} }, context);
  expect(version.exitCode).toBe(1);
  expect(version.data?.diagnostics[0]?.ruleId).toBe("BIZ-DIRECT-01");

  const peers = await runFlowPeers({ argv: [], flags: {} }, context);
  expect(peers.exitCode).toBe(1);
  expect(peers.data?.diagnostics?.[0]?.ruleId).toBe("BIZ-DIRECT-01");

  const swept = await runFlowSweptList({ argv: [], flags: {} }, context);
  expect(swept.exitCode).toBe(1);
  expect(swept.data?.diagnostics[0]?.ruleId).toBe("BIZ-DIRECT-01");
});

test("flow.check --product uses central guard semantics for a managed product", async () => {
  await initGitRepo(businessRoot);
  const productRoot = path.join(businessRoot, "products", "alpha");
  await initGitRepo(productRoot);
  await gitFixture(productRoot, ["checkout", "-b", "develop"]);

  const result = await runFlowCheck(
    { argv: [], flags: { product: "alpha" } },
    makeBusinessContext(businessRoot),
  );
  expect(result.data?.guardMode).toBe("business-central");
  expect(result.data?.guardInstalled).toBe(true);
  expect(result.data?.diagnostics.some((d) => d.ruleId === "FLOW-03")).toBe(false);
});

test("flow.version and flow.peers accept explicit managed product targets", async () => {
  await initGitRepo(businessRoot);
  const productRoot = path.join(businessRoot, "products", "alpha");
  await initGitRepo(productRoot);
  await gitFixture(productRoot, ["checkout", "-b", "develop"]);

  const context = makeBusinessContext(businessRoot);
  const version = await runFlowVersion({ argv: [], flags: { product: "alpha" } }, context);
  expect(version.data?.diagnostics.some((d) => d.ruleId.startsWith("BIZ-"))).toBe(false);
  expect(version.data?.lines.some((line) => line.id === "repo")).toBe(true);

  const peers = await runFlowPeers({ argv: [], flags: { product: "alpha" } }, context);
  expect(peers.exitCode).toBe(0);
  expect(peers.data?.schema).toBe("forge/peers@2");
});

test("flow.peers reports registry branches from the targeted product common git dir", async () => {
  await initGitRepo(businessRoot);
  const productRoot = path.join(businessRoot, "products", "alpha");
  await initGitRepo(productRoot);
  await gitFixture(productRoot, ["checkout", "-b", "develop"]);
  const context = makeBusinessContext(businessRoot);

  const opened = await runFlowOpen(
    { argv: [], flags: { kind: "session", slug: "peers-proof", product: "alpha" } },
    context,
  );
  expect(opened.exitCode, JSON.stringify(opened.data?.diagnostics)).toBe(0);

  const peers = await runFlowPeers({ argv: [], flags: { product: "alpha" } }, context);
  expect(peers.exitCode).toBe(0);
  expect(peers.data?.flowSessions.map((session) => session.branch)).toContain(opened.data?.branch);
});

test("flow.swept list and gc inspect the targeted product repository", async () => {
  await initGitRepo(businessRoot);
  const productRoot = path.join(businessRoot, "products", "alpha");
  await initGitRepo(productRoot);
  await gitFixture(productRoot, ["checkout", "-b", "develop"]);
  await gitFixture(productRoot, ["update-ref", "refs/forge/swept/alpha-session/20260101T000000Z", "HEAD"]);

  const context = makeBusinessContext(businessRoot);
  const listed = await runFlowSweptList({ argv: [], flags: { product: "alpha" } }, context);
  expect(listed.exitCode).toBe(0);
  expect(listed.data?.refs.map((r) => r.worktree)).toEqual(["alpha-session"]);

  const planned = await runFlowSweptGc(
    { argv: [], flags: { product: "alpha", "keep-days": "1" } },
    context,
  );
  expect(planned.exitCode).toBe(0);
  expect(planned.data?.applied).toBe(false);
  expect(planned.data?.kept).toEqual(["refs/forge/swept/alpha-session/20260101T000000Z"]);
});

test("flow.open refuses uncertain discovery fail-closed instead of treating the workspace as standalone (round-4)", async () => {
  // A workspace whose only forge.yaml evidence is non-mapping: topology
  // unproven — never a standalone open.
  const ws = path.join(tempDir, "broken");
  await mkdir(ws, { recursive: true });
  await initGitRepo(ws);
  await writeFile(path.join(ws, "forge.yaml"), "- a\n- sequence\n", "utf8");
  const result = await runFlowOpen(
    { argv: [], flags: { kind: "session", slug: "uncertain-refusal" } },
    makeBusinessContext(ws),
  );
  expect(result.exitCode).toBe(1);
  expect(result.data?.diagnostics[0]?.ruleId).toBe("BIZ-TARGET-07");
  expect(result.data?.opened).toBe(false);
});
