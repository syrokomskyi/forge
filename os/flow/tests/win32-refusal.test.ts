/*
<MODULE_CONTRACT>
<purpose>RFC-0073/RFC-0079: proves verifier-backed git evidence entry points refuse through the typed win32 boundary — WIN32-VERIFIER-FS-UNSUPPORTED for roots outside the certified filesystem contour, WIN32-VERIFIER-POSIX-ONLY for still-uncertified verdict surfaces — rather than degrade silently.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial win32 verifier-refusal coverage.</item>
  <item>RFC-0079: evidence-verifier surfaces re-keyed to the admission-gated WIN32-VERIFIER-FS-UNSUPPORTED contour.</item>
</CHANGE_SUMMARY>
portability-justification: this file is the explicit win32 typed-refusal contract and must remain in the portable Windows subset.
*/

// @vitest-environment node
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { afterEach, describe, expect, test } from "vitest";

import {
  execEvidenceGit,
  setVerifierPlatformForTests,
  verifierGit,
  verifierScratchGit,
} from "../../../src/utils/verifier-git.ts";
import { runCorrectnessGateCommand } from "../../correctness/handlers/gate.ts";
import { ambientIo } from "../../../src/utils/io.ts";
import { executeInstall, planInstall } from "../handlers/flow-install.ts";
import { isFlowAdopted } from "../index.ts";
import { gitEvidence, requireGit } from "../git.ts";
import { runRfcCreate } from "../../rfc/handlers/list-create.ts";
import type { ForgeRuntimeContext } from "../../../src/types.ts";

afterEach(() => setVerifierPlatformForTests(undefined));

describe("win32 verifier refusal (RFC-0073)", () => {
  test("verifierGit refuses before touching repository evidence", async () => {
    setVerifierPlatformForTests("win32");
    const result = await verifierGit("/definitely/not/a/repo", ["status", "--porcelain"]);
    expect(result.exitCode).toBe(-1);
    expect(result.stdout).toBe("");
    const parsed = JSON.parse(result.stderr) as { error: Record<string, unknown> };
    // RFC-0079: the seam-mocked win32 environment carries POSIX-shaped
    // paths, which are outside the certified drive-letter contour — the
    // consult refuses through the filesystem-admission boundary. On a
    // real admitted NTFS root the same call now proceeds through the
    // redesigned trust-boundary internals instead of refusing outright.
    expect(parsed.error).toMatchObject({
      id: "WIN32-VERIFIER-FS-UNSUPPORTED",
      surface: "evidence-verifier",
      blocking: true,
    });
    expect(String(parsed.error["reason"])).toContain("not-drive-letter");
    expect(String(parsed.error["remediation"])).toContain("RFC-0079");
  });

  test("verifierScratchGit uses the same typed refusal", async () => {
    setVerifierPlatformForTests("win32");
    const result = await verifierScratchGit("/definitely/not/a/repo", ["status", "--porcelain"]);
    expect(result.exitCode).toBe(-1);
    expect(result.stderr).toContain("WIN32-VERIFIER-FS-UNSUPPORTED");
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

  test("gitEvidence refuses at the admission boundary before the preflight machinery on win32", async () => {
    setVerifierPlatformForTests("win32");
    const result = await gitEvidence("/definitely/not/a/repo", ["status", "--porcelain"]);
    expect(result.exitCode).toBe(-1);
    // The filesystem-admission diagnosis must reach the operator — never
    // a laundered generic preflight failure that hides the real cause.
    expect(result.stderr).toContain("WIN32-VERIFIER-FS-UNSUPPORTED");
    expect(result.stderr).not.toContain("repository surface mutated");
    expect(result.stderr).not.toContain("could not be enumerated");
  });

  test("the raw trusted evidence export refuses on win32 as well", async () => {
    setVerifierPlatformForTests("win32");
    const result = await execEvidenceGit("/definitely/not/a/repo", ["status", "--porcelain"]);
    expect(result.exitCode).toBe(-1);
    const parsed = JSON.parse(result.stderr) as { error: Record<string, unknown> };
    expect(parsed.error).toMatchObject({
      id: "WIN32-VERIFIER-FS-UNSUPPORTED",
      surface: "evidence-verifier",
      blocking: true,
    });
  });


  test("git binary capability detection remains available on win32", async () => {
    setVerifierPlatformForTests("win32");
    await expect(requireGit({} as never)).resolves.toBeUndefined();
  });

  test("document lifecycle id allocation uses advisory topology on win32", async () => {
    const root = await mkdtemp(join(tmpdir(), "forge-win32-rfc-create-"));
    try {
      execFileSync("git", ["init", "-b", "develop"], { cwd: root, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: root });
      await mkdir(join(root, "docs", "rfcs"), { recursive: true });
      await writeFile(
        join(root, "docs", "rfcs", "rfc-0000-template.md"),
        `---
id: RFC-0000
title: "Template"
kind: command
scope: workspace
createdAt: YYYY-MM-DD
updatedAt: YYYY-MM-DD
satisfies: []
---

# RFC-0000: Template
`,
        "utf8",
      );
      execFileSync("git", ["add", "-A"], { cwd: root, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "seed"], { cwd: root, stdio: "ignore" });

      setVerifierPlatformForTests("win32");
      const result = await runRfcCreate(
        { flags: { title: "Native Windows RFC", kind: "command", scope: "workspace" } } as never,
        {
          workspaceRoot: root,
          dryRun: false,
          outputFormat: "json",
          logger: { section() {}, info() {}, warn() {}, error() {}, success() {} },
        } as ForgeRuntimeContext,
      );
      expect((result.data as { id?: string } | undefined)?.id).toBe("RFC-0001");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("repository adoption planning uses advisory lifecycle evidence on win32", async () => {
    const root = await mkdtemp(join(tmpdir(), "forge-win32-flow-install-"));
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: root, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: root });
      await writeFile(join(root, "forge.yaml"), "schema: forge/config@1\n", "utf8");
      await writeFile(join(root, "package.json"), '{"name":"fixture","version":"0.1.0"}\n', "utf8");
      execFileSync("git", ["add", "-A"], { cwd: root, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "seed"], { cwd: root, stdio: "ignore" });
      execFileSync("git", ["branch", "develop"], { cwd: root, stdio: "ignore" });

      setVerifierPlatformForTests("win32");
      await expect(isFlowAdopted(root, ambientIo, { mode: "bestEffort" })).resolves.toBe(false);
      const plan = await planInstall(root, ambientIo);
      expect(plan.refusal).toBeNull();
      expect(plan.steps.some((step) => step.step === "develop")).toBe(true);
      await executeInstall(plan, ambientIo);
      expect(plan.steps.filter((step) => step.status === "failed")).toEqual([]);
      const report = plan.steps.find((step) => step.step === "report");
      expect(report?.status).toBe("skipped");
      expect(report?.detail).toContain("win32");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("the POSIX path is not refusal-shaped", async () => {
    setVerifierPlatformForTests("linux");
    const result = await verifierGit("/definitely/not/a/repo", ["status", "--porcelain"]);
    expect(result.stderr).not.toContain("WIN32-VERIFIER-POSIX-ONLY");
  });
});
