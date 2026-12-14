/*
<MODULE_CONTRACT>
<purpose>RFC-0074 AC-8: black-box platform-aware verify-scoped coverage. On win32 the selection evidence must report posix-marked files as excluded instead of silently running or dropping them.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0074: initial verify-scoped win32 exclusion reporting coverage.</item>
</CHANGE_SUMMARY>
*/

// @vitest-environment node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const script = path.join(repoRoot, "scripts/verify-scoped.mjs");
const posixTest = "packages/forge/os/flow/tests/flow-open.posix.test.ts";

function runVerifyScoped(platform: string) {
  return spawnSync(process.execPath, [script, "--select-only", posixTest], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, FORGE_VERIFY_SCOPED_PLATFORM: platform },
  });
}

describe("verify-scoped platform reporting (RFC-0074 AC-8)", () => {
  test("win32 reports the selected posix file as excluded", () => {
    const result = runVerifyScoped("win32");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Platform win32: 0 portable test file(s), 1 posix-only excluded (*.posix.test.ts)");
    expect(result.stdout).toContain(`excluded: ${posixTest}`);
    expect(result.stdout).toContain(`Selected 1 test file(s):`);
  });

  test("linux keeps the posix file runnable and does not emit the win32 exclusion report", () => {
    const result = runVerifyScoped("linux");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain("posix-only excluded");
    expect(result.stdout).toContain(`  - ${posixTest}`);
  });


  test("an explicitly requested missing test file fails instead of becoming a silent no-op", () => {
    const missing = "packages/forge/src/tests/definitely-missing-scoped-test.test.ts";
    const result = spawnSync(process.execPath, [script, "--select-only", missing], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, FORGE_VERIFY_SCOPED_PLATFORM: "linux" },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Explicitly requested test file(s) do not exist");
    expect(result.stderr).toContain(missing);
  });


  test("actual execution reaches vitest through the Node entry rather than an npx shim", () => {
    const portable = "packages/forge/src/tests/windows-authoring-workflow.test.ts";
    const result = spawnSync(process.execPath, [script, portable], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { ...process.env, FORGE_VERIFY_SCOPED_PLATFORM: process.platform },
      timeout: 120_000,
    });
    expect(result.status, `${result.stdout}
${result.stderr}`).toBe(0);
    expect(result.stdout).toContain("1 passed");
  }, 130_000);
});
