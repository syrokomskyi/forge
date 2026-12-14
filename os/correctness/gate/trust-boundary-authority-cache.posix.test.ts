/*
<MODULE_CONTRACT>
<purpose>RFC-0076 trust-boundary carve-out tests: the machine-local authority cache is opaque to git evidence because reproducible pnpm workspaces necessarily contain symlinked dependency dirs, while every non-cache `.git` nested surface and a substituted cache root remain fail-closed evidence.</purpose>
<non-goals>
  <item>No cache construction coverage — os/flow base-authority tests own it.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0076: authority-cache nested-evidence exclusion and control tests</item>
</CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { gitEvidence } from "../../flow/git.ts";

const tmpdirs: string[] = [];
afterEach(() => {
  while (tmpdirs.length > 0) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

function mkRepo(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "authority-cache-boundary-"));
  tmpdirs.push(root);
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  execFileSync("git", ["-C", root, "config", "user.email", "t@t"]);
  execFileSync("git", ["-C", root, "config", "user.name", "t"]);
  writeFileSync(path.join(root, "f.txt"), "v1\n");
  execFileSync("git", ["-C", root, "add", "f.txt"]);
  execFileSync("git", ["-C", root, "commit", "-qm", "c1"]);
  return root;
}

async function revParseHead(root: string) {
  return gitEvidence(root, ["rev-parse", "HEAD"]);
}

describe("trust boundary: authority-cache payload opacity", () => {
  it("does not reject symlinked pnpm dependency dirs inside the real authority cache", async () => {
    const root = mkRepo();
    const cache = path.join(root, ".git", "forge", "authority", "a".repeat(64));
    const target = path.join(cache, "store", "pkg");
    mkdirSync(target, { recursive: true });
    mkdirSync(path.join(cache, "node_modules"), { recursive: true });
    symlinkSync(path.relative(path.join(cache, "node_modules"), target), path.join(cache, "node_modules", "pkg"), "dir");

    const result = await revParseHead(root);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout.trim()).toMatch(/^[0-9a-f]{40}$/);
  });

  it("keeps symlinked dirs elsewhere under .git/forge fail-closed", async () => {
    const root = mkRepo();
    const base = path.join(root, ".git", "forge", "other");
    const target = path.join(base, "target");
    mkdirSync(target, { recursive: true });
    symlinkSync(path.relative(base, target), path.join(base, "linked"), "dir");

    const result = await revParseHead(root);
    expect(result.exitCode).toBe(-1);
    expect(result.stderr).toContain("EVIDENCE-REFUSED");
  });

  it("keeps evidence arming bounded when the cache contains more directories than the watch bound", async () => {
    const root = mkRepo();
    const cache = path.join(root, ".git", "forge", "authority", "b".repeat(64));
    mkdirSync(cache, { recursive: true });
    // EVIDENCE_WATCH_DIR_BOUND is 4096. A real pnpm workspace crosses it
    // easily; opaque pruning must happen before recursive watch collection,
    // not only after the fingerprint enumeration.
    for (let i = 0; i < 4200; i++) mkdirSync(path.join(cache, `d${i}`));

    const result = await revParseHead(root);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout.trim()).toMatch(/^[0-9a-f]{40}$/);
  });

  it("does not hide a symlink substituted for the authority-cache root itself", async () => {
    const root = mkRepo();
    const foreign = path.join(root, ".git", "foreign-cache-target");
    mkdirSync(foreign, { recursive: true });
    mkdirSync(path.join(root, ".git", "forge"), { recursive: true });
    symlinkSync(path.relative(path.join(root, ".git", "forge"), foreign), path.join(root, ".git", "forge", "authority"), "dir");

    const result = await revParseHead(root);
    expect(result.exitCode).toBe(-1);
    expect(result.stderr).toContain("EVIDENCE-REFUSED");
  });
});
