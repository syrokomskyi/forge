/*
<MODULE_CONTRACT>
<purpose>RFC-0073 AC-9: env.probe capability-level behavior and env.setup consent/dry-run mechanics.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial env probe/setup tests.</item>
</CHANGE_SUMMARY>
*/

// @vitest-environment node
import { describe, expect, test } from "vitest";

import { planEnvSetup, probeEnvironment, type EnvProbeReport } from "../../../src/platform/env.ts";

function runner(results: Record<string, { exitCode: number | null; stdout?: string; stderr?: string }>) {
  return async (command: string, args: string[]) => {
    const key = [command, ...args].join(" ");
    const exact = results[key];
    if (exact) return { exitCode: exact.exitCode, stdout: exact.stdout ?? "", stderr: exact.stderr ?? "" };
    if (args[0] === "--version") return { exitCode: 1, stdout: "", stderr: `${command}: not found` };
    if (command === "git" && args[0] === "config") return { exitCode: 1, stdout: "", stderr: "" };
    return { exitCode: 1, stdout: "", stderr: `unexpected ${key}` };
  };
}

const presentVersions = {
  "git --version": { exitCode: 0, stdout: "git version 2.47.1\n" },
  "node --version": { exitCode: 0, stdout: "v24.0.0\n" },
  "pnpm --version": { exitCode: 0, stdout: "10.0.0\n" },
};

describe("env.probe (RFC-0073 AC-9)", () => {
  test("missing required capability is named with level and remediation and makes ok false", async () => {
    const report = await probeEnvironment({
      platform: "win32",
      runner: runner({ ...presentVersions, "git --version": { exitCode: 1, stderr: "git: not found" } }),
      sh: { env: { PATH: "" }, exists: () => false },
    });
    expect(report.ok).toBe(false);
    const git = report.capabilities.find((c) => c.id === "git");
    expect(git).toMatchObject({ requirement: "required", status: "missing", remediationId: "winget:Git.Git" });
    const sh = report.capabilities.find((c) => c.id === "sh");
    expect(sh).toMatchObject({ requirement: "required", status: "missing", remediationId: "winget:Git.Git" });
    expect(sh?.detail).toContain("WIN32-SH-UNRESOLVED");
  });

  test("missing recommended and optional capabilities are reported but do not affect ok", async () => {
    const report = await probeEnvironment({
      platform: "linux",
      runner: runner({ ...presentVersions, "git config --get core.autocrlf": { exitCode: 0, stdout: "false\n" } }),
    });
    expect(report.ok).toBe(true);
    expect(report.capabilities.find((c) => c.id === "jq")).toMatchObject({ requirement: "optional", status: "missing" });
    expect(report.capabilities.find((c) => c.id === "winget")).toMatchObject({ requirement: "optional", status: "missing" });
  });

  test("win32 longpaths misconfiguration is required and maps to a gitconfig remediation", async () => {
    const report = await probeEnvironment({
      platform: "win32",
      runner: runner(presentVersions),
      sh: { env: { PATH: "C:\\Tools" }, exists: (candidate) => candidate === "C:\\Tools\\sh.exe" },
    });
    expect(report.ok).toBe(false);
    expect(report.capabilities.find((c) => c.id === "core.longpaths")).toMatchObject({
      requirement: "required",
      status: "misconfigured",
      remediationId: "gitconfig:core.longpaths",
    });
  });

  test("linux remediations are manual rather than Windows-only winget commands", async () => {
    const report = await probeEnvironment({
      platform: "linux",
      runner: runner({ ...presentVersions, "git --version": { exitCode: 1, stderr: "git: not found" }, "git config --get core.autocrlf": { exitCode: 0, stdout: "false\n" } }),
    });
    expect(report.capabilities.find((c) => c.id === "git")).toMatchObject({ remediationId: "manual:git" });
    const items = planEnvSetup(report);
    expect(items.find((i) => i.id === "manual:git")).toMatchObject({ status: "manual", argv: [] });
    expect(items.some((i) => i.id.startsWith("winget:"))).toBe(false);
  });

  test("win32 effective long-path probe is a separate required capability", async () => {
    const report = await probeEnvironment({
      platform: "win32",
      runner: runner({ ...presentVersions, "git config --get core.longpaths": { exitCode: 0, stdout: "true\n" } }),
      sh: { env: { PATH: "C:\\Tools" }, exists: (candidate) => candidate === "C:\\Tools\\sh.exe" },
      longPathProbe: async () => ({ status: "misconfigured", detail: "probe failed" }),
    });
    expect(report.ok).toBe(false);
    expect(report.capabilities.find((c) => c.id === "windows.long-paths")).toMatchObject({
      requirement: "required",
      status: "misconfigured",
      detail: "probe failed",
      remediationId: "manual:windows-longpaths",
    });
  });
});

describe("env.setup planning", () => {
  test("plans required/recommended remediations but never optional convenience tools", () => {
    const report: EnvProbeReport = {
      schema: "forge/env-probe@1",
      platform: "win32",
      ok: false,
      capabilities: [
        { id: "core.longpaths", requirement: "required", status: "misconfigured", detail: "unset", remediationId: "gitconfig:core.longpaths" },
        { id: "pnpm", requirement: "recommended", status: "missing", detail: "missing", remediationId: "corepack:pnpm" },
        { id: "jq", requirement: "optional", status: "missing", detail: "missing", remediationId: "winget:jqlang.jq" },
      ],
    };
    const items = planEnvSetup(report);
    expect(items.map((i) => i.id)).toEqual(["gitconfig:core.longpaths", "corepack:pnpm"]);
    expect(items[0]).toMatchObject({ command: "git config --global core.longpaths true", requiresAdmin: false, status: "pending" });
  });
});
