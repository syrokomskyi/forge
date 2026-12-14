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
});
