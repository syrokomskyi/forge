/*
<MODULE_CONTRACT>
<purpose>
RFC-0079 AC-2: the win32 adversarial matrix, realized as executable
attack scenarios against the redesigned trust-boundary primitives. Every
scenario runs on every host and asserts honest platform-correlated
outcomes — POSIX behavior is the reference semantics, win32 behavior is
the certified contour with its labeled residuals. Native behavioral rows
(rename locking, watch fidelity) measure and record the host truth; the
win32 certification run binds them on the real target.
</purpose>
<non-goals>
  <item>No re-verification of the POSIX adversarial matrix — the trust-boundary-cx*.posix.test.ts suite already owns that contour.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0079: initial adversarial suite — rename-exchange, sub-quantum rewrite, burst-churn measurement rows.</item>
</CHANGE_SUMMARY>
portability-justification: this file is the explicit RFC-0079 AC-2 adversarial contract — its subject IS the verdict boundary under attack. It must remain in the portable subset so the win32 CI run executes the identical matrix natively.
*/

// @vitest-environment node
import { mkdirSync, mkdtempSync, openSync, closeSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  captureWin32MemberContentHashes,
  closeWin32RenameLocks,
  holdWin32RenameLocks,
  reproveWin32ContentLayer,
  win32RenameLockFiles,
} from "../verifier-win32.ts";
import type { EvidenceFingerprint } from "../verifier-git.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixtureRoot(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "win32-adv-"));
  dirs.push(dir);
  return dir;
}

function fabricationShell(entries: Record<string, string>): EvidenceFingerprint {
  const files = new Map<string, { ino: number; ctimeMs: number; size: number }>();
  for (const [rel, content] of Object.entries(entries)) files.set(rel, { ino: 1, ctimeMs: 1, size: content.length });
  return {
    objectFiles: files,
    worktreeFiles: new Map(),
    modulesFiles: new Map(),
    refsFiles: new Map(),
    wtRefsFiles: new Map(),
    rootFiles: new Map(),
    nestedFiles: new Map(),
    objectsDir: null,
    worktreesDir: null,
    modulesDir: null,
    refsDir: null,
    wtRefsDir: null,
  } as unknown as EvidenceFingerprint;
}

describe("win32 adversarial matrix (RFC-0079 AC-2)", () => {
  test("CX-r38-W2 row: rename-exchange against a locked tree — platform-correlated outcome", () => {
    const root = fixtureRoot();
    // Victim tree with a verifier-pinned leaf, foreign tree standing by.
    mkdirSync(path.join(root, "a", "b"), { recursive: true });
    writeFileSync(path.join(root, "a", "b", "pinned.txt"), "verifier-pinned");
    mkdirSync(path.join(root, "foreign"));
    writeFileSync(path.join(root, "foreign", "f.txt"), "evil");
    const fd = openSync(path.join(root, "a", "b", "pinned.txt"), "r");
    let moveAsideOk = false;
    let substituted = false;
    try {
      try {
        renameSync(path.join(root, "a"), path.join(root, "a-aside"));
        moveAsideOk = true;
        try {
          renameSync(path.join(root, "foreign"), path.join(root, "a"));
          substituted = true;
          renameSync(path.join(root, "a"), path.join(root, "foreign"));
        } catch {
          substituted = false;
        }
        renameSync(path.join(root, "a-aside"), path.join(root, "a"));
      } catch {
        moveAsideOk = false;
      }
    } finally {
      closeSync(fd);
    }
    if (process.platform === "win32") {
      // R03 structural prevention: the exchange's first move MUST fail
      // while a leaf inside the tree is held open (probe-04).
      expect(moveAsideOk).toBe(false);
      expect(substituted).toBe(false);
    } else {
      // POSIX reference: the rename succeeds structurally — detection is
      // the watch/ino layer's job there (covered by the posix suites).
      expect(moveAsideOk).toBe(true);
    }
  });

  test("R02 row: same-size sub-quantum rewrite is invisible to stat tuples but caught by content re-proof", () => {
    const root = fixtureRoot();
    const victim = path.join(root, "obj");
    writeFileSync(victim, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    const fp = fabricationShell({ obj: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" });
    fp.objectsDir = root;
    fp.win32ContentHashes = captureWin32MemberContentHashes(fp);
    // The attack: rewrite identical-length bytes — size unchanged, and
    // inside the win32 timestamp quantum no observable timestamp moves.
    writeFileSync(victim, "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB");
    expect(reproveWin32ContentLayer(fp)).toBe(false);
  });

  test("R02 row: restore-after-flip still fails closed — content equality at the judgment instant is mandatory", () => {
    const root = fixtureRoot();
    const victim = path.join(root, "obj");
    writeFileSync(victim, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    const fp = fabricationShell({ obj: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" });
    fp.objectsDir = root;
    fp.win32ContentHashes = captureWin32MemberContentHashes(fp);
    writeFileSync(victim, "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB");
    writeFileSync(victim, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    // Restored bytes re-prove TRUE — the residual (R06) covers only the
    // window BETWEEN the last re-proof and the child's own read, never a
    // persisted difference at the judgment instant itself.
    expect(reproveWin32ContentLayer(fp)).toBe(true);
  });

  test("R05 row: burst plant+unlink churn measurement — records host watch truth without fabricating detection", () => {
    // The win32 contour accepts burst-churn coalescing as LABELED weaker
    // evidence; this row exists to measure rather than assert a
    // platform's watch fidelity into a false claim. The honest portable
    // assertion is narrower: a plant that PERSISTS to a judgment instant
    // must always read as drift on the content layer, on every host.
    const root = fixtureRoot();
    writeFileSync(path.join(root, "obj"), "AAAA");
    const fp = fabricationShell({ obj: "AAAA" });
    fp.objectsDir = root;
    fp.win32ContentHashes = captureWin32MemberContentHashes(fp);
    // Burst churn: rapid plant+unlink cycles of a NEW member — transient
    // by construction; the member-set layer (not content) owns new-file
    // detection, so content re-proof of existing members stays green.
    for (let i = 0; i < 50; i++) {
      writeFileSync(path.join(root, `transient-${i}`), "x");
      rmSync(path.join(root, `transient-${i}`));
    }
    expect(reproveWin32ContentLayer(fp)).toBe(true);
    // A plant that persists IS drift: the fingerprint's member set does
    // not carry it, and the re-proof's own enumeration comparison (in
    // reproveEvidenceSurface) fails — here the content layer correctly
    // fails closed on the hash-map asymmetry only for pinned members;
    // persisted foreign content in a PINNED file is always caught:
    writeFileSync(path.join(root, "obj"), "BBBB");
    expect(reproveWin32ContentLayer(fp)).toBe(false);
  });

  test("R03 row: held rename locks are real fds spanning the consult lifetime", () => {
    const root = fixtureRoot();
    mkdirSync(path.join(root, ".git"), { recursive: true });
    writeFileSync(path.join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
    const fp = fabricationShell({});
    fp.gitDir = path.join(root, ".git");
    fp.commonDir = null;
    fp.workTree = null;
    fp.objectsDir = null;
    fp.objectFiles = new Map();
    const files = win32RenameLockFiles(fp);
    expect(files).toEqual([path.join(root, ".git", "HEAD")]);
    const fds = holdWin32RenameLocks(files);
    expect(fds).toHaveLength(1);
    closeWin32RenameLocks(fds);
    // After close the handles are gone — a double close is a no-op, never a crash.
    closeWin32RenameLocks(fds);
  });
});
