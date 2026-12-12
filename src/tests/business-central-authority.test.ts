/*
<MODULE_CONTRACT>
<purpose>RFC-0043 centralized-authority tests — hooks, correctness gates, and generated-owner invocations execute through the business root rather than product-controlled runtime artifacts.</purpose>
<non-goals>
  <item>No full flow integration simulation — focused seam tests only.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, appendFile, chmod, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runFlowScript } from "../../os/flow/scripts.ts";
import { runCorrectnessStep } from "../../os/flow/correctness-step.ts";
import { standaloneInvoke } from "../../os/flow/standalone-invoke.ts";
import { readRootOwnedPushConfig } from "../../os/flow/business-policy.ts";
import { writeMinimalBusiness } from "./helpers/business-test.ts";
import { ambientIo } from "../utils/io.ts";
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

test("correctness gate binary resolves from the business root rather than the product", async () => {
  const rootBin = path.join(businessRoot, "node_modules", ".bin");
  await mkdir(rootBin, { recursive: true });
  const forgeBin = path.join(rootBin, "forge");
  await writeFile(forgeBin, '#!/bin/sh\necho \'{"status":"pass","bundlePath":"bundle.json"}\'\n', "utf8");
  await chmod(forgeBin, 0o755);

  const result = await runCorrectnessStep(io, {
    primary: productRoot,
    worktree: productRoot,
    base: "develop",
  });
  expect(result.status).toBe("pass");
});

test("standalone generated-owner invocation uses the root-owned Forge binary in a business", async () => {
  const businessBinary = path.join(businessRoot, "node_modules", ".bin", "forge");
  await mkdir(path.dirname(businessBinary), { recursive: true });
  await writeFile(businessBinary, "#!/bin/sh\n", "utf8");
  const calls: Array<{ command: string; args: string[]; cwd?: string }> = [];
  const fakeIo = {
    exec: async (command: string, args: string[], opts?: { cwd?: string }) => {
      calls.push({ command, args, cwd: opts?.cwd });
      return { exitCode: 0, stdout: "ok", stderr: "" };
    },
  } as unknown as WorkspaceIO;

  const invoke = standaloneInvoke(fakeIo, productRoot, ["agents.generate"]);
  const result = await invoke("agents.generate", {});
  expect(result.ok).toBe(true);
  expect(calls[0]?.command).toBe(businessBinary);
  expect(calls[0]?.args[0]).toBe("agents.generate");
  expect(calls[0]?.cwd).toBe(productRoot);
});

test("two managed session checkouts invoke the root runtime with their own cwd and no local shim", async () => {
  const binary = path.join(businessRoot, "node_modules/.bin/forge");
  await mkdir(path.dirname(binary), {recursive: true});
  await writeFile(binary, '#!/bin/sh\nprintf "%s" "$PWD"\n', {mode: 0o755});
  const config = await readFile(path.join(productRoot, "forge.yaml"), "utf8");
  const sessions = ["alpha@session-one", "alpha@session-two"].map((name) => path.join(businessRoot, "products", name));
  for (const session of sessions) {
    await mkdir(session, {recursive: true});
    await writeFile(path.join(session, "forge.yaml"), config);
    expect(await io.exists(path.join(session, "node_modules/.bin/forge"))).toBe(false);
  }
  for (const session of sessions) {
    const result = await standaloneInvoke(ambientIo, session, ["agents.generate"])("agents.generate", {});
    expect(result.ok).toBe(true);
    expect(result.summary).toBe(session);
  }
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
