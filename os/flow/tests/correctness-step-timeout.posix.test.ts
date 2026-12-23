/*
<MODULE_CONTRACT>
<purpose>RFC-0093 AC-2..AC-4: runCorrectnessStep refusal classes — a gate
child killed for time refuses FLOW-INT-18 as failureClass timeout with
budget/elapsed/load and the oracle in flight, never as "could not start"; an
externally signal-killed gate names failureClass killed; a genuine spawn
failure keeps the "could not start" class.</purpose>
<non-goals>
  <item>Not a contract source of truth — os/flow/correctness-step.ts owns behaviour.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0093: initial suite — AC-2/AC-3/AC-4 refusal-class probes.</item>
</CHANGE_SUMMARY>
*/

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { runCorrectnessStep } from "../correctness-step.ts";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const dir = async (): Promise<string> => {
  const d = mkdtempSync(join(tmpdir(), "corr-step-timeout-"));
  dirs.push(d);
  return d;
};

/** A worktree git repo whose HEAD:forge.yaml carries the given correctness section lines. */
const worktreeWithCorrectness = async (correctnessLines: string): Promise<string> => {
  const wt = await dir();
  execFileSync("git", ["init", "-q", "-b", "develop"], { cwd: wt });
  execFileSync("git", ["config", "user.email", "t@t.t"], { cwd: wt });
  execFileSync("git", ["config", "user.name", "t"], { cwd: wt });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: wt });
  const yaml = `schema: forge/workspace@1\nproject:\n  name: probe\ncorrectness:\n${correctnessLines}`;
  execFileSync("git", ["add", "-A"], { cwd: wt });
  await writeFile(join(wt, "forge.yaml"), yaml);
  execFileSync("git", ["add", "forge.yaml"], { cwd: wt });
  execFileSync("git", ["commit", "-qm", "init"], { cwd: wt });
  return wt;
};

const authorityAt = async (body: string): Promise<{ primary: string; cli: string }> => {
  const primary = await dir();
  const cli = join(primary, "authority-cli.js");
  await mkdir(primary, { recursive: true });
  await writeFile(cli, body);
  return { primary, cli };
};

describe("runCorrectnessStep refusal classes (RFC-0093)", () => {
  it(
    "AC-2: a gate child killed for time refuses failureClass timeout with budget, elapsed, load and the oracle in flight",
    async () => {
      const { primary, cli } = await authorityAt(
        'process.stderr.write(\'forge.correctness.progress {"index":1,"count":1,"check":"test:slow.oracle.ts"}\\n\');\nsetInterval(()=>{},1000);\n',
      );
      const worktree = await worktreeWithCorrectness("  gateTimeoutMs: 60000\n");
      const result = await runCorrectnessStep(ambientIo, {
        primary,
        worktree,
        base: "develop",
        authorityCliPath: cli,
      });
      expect(result.status).toBe("not-run");
      const message = result.refusal?.message ?? "";
      expect(message).toContain("failureClass timeout");
      expect(message).toContain("budgetMs 60000");
      expect(message).toContain("elapsedMs");
      expect(message).toContain("loadAverage1m");
      expect(message).toContain("oracle in flight: test:slow.oracle.ts (1/1)");
      expect(message).not.toContain("could not start");
    },
    90_000,
  );

  it("AC-4: a gate child dying by a signal the step did not send refuses failureClass killed", async () => {
    const { primary, cli } = await authorityAt(
      "setTimeout(() => process.kill(process.pid, 'SIGKILL'), 1500);\nsetInterval(()=>{},1000);\n",
    );
    const worktree = await worktreeWithCorrectness("  gateTimeoutMs: 60000\n");
    const result = await runCorrectnessStep(ambientIo, {
      primary,
      worktree,
      base: "develop",
      authorityCliPath: cli,
    });
    expect(result.status).toBe("not-run");
    const message = result.refusal?.message ?? "";
    expect(message).toContain("failureClass killed");
    expect(message).toContain("SIGKILL");
    expect(message).toContain("elapsedMs");
    expect(message).not.toContain("could not start");
    expect(result.refusal?.fixHint ?? "").not.toContain("repair the primary install");
  }, 30_000);

  it("AC-3: a genuine spawn failure keeps the could-not-start class and the repair hint", async () => {
    const primary = await dir();
    const bin = join(primary, "node_modules", ".bin");
    await mkdir(bin, { recursive: true });
    // Exists but not executable — the spawn itself fails (EACCES), exitCode -1 without a signal.
    await writeFile(join(bin, "forge"), "#!/bin/sh\nexit 0\n");
    const worktree = await worktreeWithCorrectness("");
    const result = await runCorrectnessStep(ambientIo, {
      primary,
      worktree,
      base: "develop",
    });
    expect(result.status).toBe("not-run");
    const message = result.refusal?.message ?? "";
    expect(message).toContain("could not start");
    expect(result.refusal?.fixHint ?? "").toContain("repair the primary install");
  }, 30_000);
});
