/*
<MODULE_CONTRACT>
<purpose>RFC-1616 flux ride-out — the caller-side absorption the verifier-git
surface note prescribes for single-read channels. forge's own operational
writes (integration-lock heartbeats, consult-lock bookkeeping) live inside
the watched `<gitdir>/forge/` surface by design (CX-r26-B), so bookkeeping
flux must not degrade single reads permanently: transient churn is retried
within the bounded budget, sustained churn and persistent hostile content
still refuse, and completed spawns never re-read (CX-r32-A: a single read's
retried answer is just "current state" — attestations may not ride out and
are not covered here).</purpose>
<non-goals>
  <item>Do not re-prove the window/pin machinery — the trust-boundary CX suites own it.</item>
  <item>Do not touch the workspace repository — every test builds its own repo under the OS temp dir.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1616: flux ride-out tests for the gitEvidence and createOriginGit single-read channels</item>
</CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { gitEvidence } from "../../os/flow/git.ts";
import { createOriginGit } from "../../os/rfc/verification-origin.ts";

const tmpdirs: string[] = [];
afterEach(() => {
  while (tmpdirs.length > 0) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

const git = (root: string, args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();

const mkRepo = () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "flux-rideout-"));
  tmpdirs.push(root);
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git(root, ["config", "user.email", "t@t"]);
  git(root, ["config", "user.name", "t"]);
  writeFileSync(path.join(root, "f.txt"), "v1\n");
  git(root, ["add", "f.txt"]);
  git(root, ["commit", "-qm", "c1"]);
  return root;
};

/**
 * Churn `.git/forge/` with noise writes — the shape forge's own lock
 * bookkeeping produces. `ms` bounds the churn; the loop yields so the
 * measured consult can interleave.
 */
const churnForgeNoise = async (root: string, ms: number): Promise<void> => {
  const dir = path.join(root, ".git", "forge");
  await mkdir(dir, { recursive: true });
  const end = Date.now() + ms;
  let n = 0;
  while (Date.now() < end) {
    const tmp = path.join(dir, `noise.lock.heartbeat.${n}.tmp`);
    await writeFile(tmp, `${n}`);
    await writeFile(path.join(dir, `noise.lock.heartbeat.${n}`), `${n}`);
    n++;
    await new Promise((r) => setTimeout(r, 15));
  }
};

describe("gitEvidence flux ride-out (RFC-1616)", () => {
  it("transient forge/ bookkeeping churn degrades no read — the consult answers honestly", async () => {
    const root = mkRepo();
    const head = git(root, ["rev-parse", "HEAD"]);
    const churn = churnForgeNoise(root, 900);
    const r = await gitEvidence(root, ["rev-parse", "HEAD"]);
    await churn;
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe(head);
  }, 20_000);

  it("sustained churn still refuses once the flux budget is spent — never a forged answer", async () => {
    const root = mkRepo();
    // 6s of churn outlasts the 2s budget several times over; the consult
    // must degrade instead of answering off an unproven surface.
    const churn = churnForgeNoise(root, 6_000);
    const started = Date.now();
    const r = await gitEvidence(root, ["rev-parse", "HEAD"]);
    const elapsed = Date.now() - started;
    await churn;
    expect(r.exitCode).toBe(-1);
    expect(elapsed).toBeGreaterThanOrEqual(1_800);
    expect(elapsed).toBeLessThan(6_000);
  }, 20_000);

  it("preflight-class refusals retry: hostile config content re-judges for the whole budget", async () => {
    const root = mkRepo();
    // diff.external is a REFUSE-class key — its judgment completes, so
    // the ride-out must NOT retry it: the refusal returns fast.
    git(root, ["config", "diff.external", "/bin/echo"]);
    const started = Date.now();
    const r = await gitEvidence(root, ["rev-parse", "HEAD"]);
    const elapsed = Date.now() - started;
    expect(r.exitCode).toBe(-1);
    expect(r.stderr).toContain("EVIDENCE-REFUSED");
    expect(elapsed).toBeLessThan(1_500);
  }, 20_000);

  it("argv outside the allowlist never enters the ride-out", async () => {
    const root = mkRepo();
    const started = Date.now();
    const r = await gitEvidence(root, ["config", "--list"]);
    const elapsed = Date.now() - started;
    expect(r.exitCode).toBe(-1);
    expect(r.stderr).toContain("allowlist");
    expect(elapsed).toBeLessThan(1_000);
  }, 20_000);

  it("a quiet consult answers fast — no ride-out latency on the happy path", async () => {
    const root = mkRepo();
    const head = git(root, ["rev-parse", "HEAD"]);
    const started = Date.now();
    const r = await gitEvidence(root, ["rev-parse", "HEAD"]);
    const elapsed = Date.now() - started;
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe(head);
    expect(elapsed).toBeLessThan(1_500);
  }, 20_000);
});

describe("createOriginGit flux ride-out (RFC-1616)", () => {
  it("transient forge/ bookkeeping churn degrades no origin read", async () => {
    const root = mkRepo();
    const head = git(root, ["rev-parse", "HEAD"]);
    const origin = createOriginGit(root);
    const churn = churnForgeNoise(root, 900);
    const r = await origin.run(["rev-parse", "HEAD"]);
    await churn;
    expect(r?.trim()).toBe(head);
  }, 20_000);

  it("sustained churn still degrades to null after the budget", async () => {
    const root = mkRepo();
    const origin = createOriginGit(root);
    const churn = churnForgeNoise(root, 6_000);
    const started = Date.now();
    const r = await origin.run(["rev-parse", "HEAD"]);
    const elapsed = Date.now() - started;
    await churn;
    expect(r).toBeNull();
    expect(elapsed).toBeGreaterThanOrEqual(1_800);
    expect(elapsed).toBeLessThan(6_000);
  }, 20_000);

  it("an honest empty answer never retries — missing object returns fast", async () => {
    const root = mkRepo();
    const origin = createOriginGit(root);
    const missing = "0".repeat(40);
    const started = Date.now();
    const r = await origin.run(["show", "-s", "--format=%s", missing]);
    const elapsed = Date.now() - started;
    expect(r).toBeNull();
    expect(elapsed).toBeLessThan(1_500);
  }, 20_000);

  it("batch reads ride out transient churn and answer honestly", async () => {
    const root = mkRepo();
    const head = git(root, ["rev-parse", "HEAD"]);
    const origin = createOriginGit(root);
    const churn = churnForgeNoise(root, 900);
    const res = await origin.showManyBytes!([`${head}^{tree}`]);
    await churn;
    expect(res).not.toBeNull();
    expect(res?.[0]).not.toBeNull();
  }, 20_000);
});
