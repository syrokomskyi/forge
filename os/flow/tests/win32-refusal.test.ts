/*
<MODULE_CONTRACT>
<purpose>RFC-0073: proves verifier-backed git evidence entry points refuse through the typed WIN32-VERIFIER-POSIX-ONLY boundary on win32 rather than degrade silently.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial win32 verifier-refusal coverage.</item>
</CHANGE_SUMMARY>
portability-justification: this file is the explicit win32 typed-refusal contract and must remain in the portable Windows subset.
*/

// @vitest-environment node
import { afterEach, describe, expect, test } from "vitest";

import {
  execEvidenceGit,
  setVerifierPlatformForTests,
  verifierGit,
  verifierScratchGit,
} from "../../../src/utils/verifier-git.ts";
import { runCorrectnessGateCommand } from "../../correctness/handlers/gate.ts";
import { gitEvidence } from "../git.ts";

afterEach(() => setVerifierPlatformForTests(undefined));

describe("win32 verifier refusal (RFC-0073)", () => {
  test("verifierGit refuses before touching repository evidence", async () => {
    setVerifierPlatformForTests("win32");
    const result = await verifierGit("/definitely/not/a/repo", ["status", "--porcelain"]);
    expect(result.exitCode).toBe(-1);
    expect(result.stdout).toBe("");
    const parsed = JSON.parse(result.stderr) as { error: Record<string, unknown> };
    expect(parsed.error).toMatchObject({
      id: "WIN32-VERIFIER-POSIX-ONLY",
      surface: "evidence-verifier",
      blocking: true,
    });
    expect(String(parsed.error["remediation"])).toContain("WSL");
    expect(String(parsed.error["remediation"])).toContain("RFC-0075");
  });

  test("verifierScratchGit uses the same typed refusal", async () => {
    setVerifierPlatformForTests("win32");
    const result = await verifierScratchGit("/definitely/not/a/repo", ["status", "--porcelain"]);
    expect(result.exitCode).toBe(-1);
    expect(result.stderr).toContain("WIN32-VERIFIER-POSIX-ONLY");
  });

  test("correctness.gate refuses at the command entry point on win32", async () => {
    const original = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      const result = await runCorrectnessGateCommand(
        { argv: [], flags: { base: "0".repeat(40) } },
        {
          workspaceRoot: "/definitely/not/a/repo",
          dryRun: false,
          outputFormat: "json",
          logger: { section() {}, info() {}, warn() {}, error() {}, success() {} },
        },
      );
      expect(result.exitCode).toBe(1);
      expect(result.summary).toContain("WIN32-VERIFIER-POSIX-ONLY");
      expect(result.summary).toContain("correctness.gate");
      expect(result.data).toMatchObject({
        error: {
          id: "WIN32-VERIFIER-POSIX-ONLY",
          surface: "correctness.gate",
          blocking: true,
        },
      });
    } finally {
      Object.defineProperty(process, "platform", original);
    }
  });

  test("gitEvidence refuses before entering POSIX preflight machinery on win32", async () => {
    setVerifierPlatformForTests("win32");
    const result = await gitEvidence("/definitely/not/a/repo", ["status", "--porcelain"]);
    expect(result.exitCode).toBe(-1);
    expect(result.stderr).toContain("WIN32-VERIFIER-POSIX-ONLY");
    expect(result.stderr).not.toContain("repository surface mutated");
  });

  test("the raw trusted evidence export refuses on win32 as well", async () => {
    setVerifierPlatformForTests("win32");
    const result = await execEvidenceGit("/definitely/not/a/repo", ["status", "--porcelain"]);
    expect(result.exitCode).toBe(-1);
    const parsed = JSON.parse(result.stderr) as { error: Record<string, unknown> };
    expect(parsed.error).toMatchObject({
      id: "WIN32-VERIFIER-POSIX-ONLY",
      surface: "evidence-verifier",
      blocking: true,
    });
  });

  test("the POSIX path is not refusal-shaped", async () => {
    setVerifierPlatformForTests("linux");
    const result = await verifierGit("/definitely/not/a/repo", ["status", "--porcelain"]);
    expect(result.stderr).not.toContain("WIN32-VERIFIER-POSIX-ONLY");
  });
});
