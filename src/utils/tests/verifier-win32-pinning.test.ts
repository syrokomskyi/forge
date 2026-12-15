/*
<MODULE_CONTRACT>
<purpose>
RFC-0079 AC-1: the win32 pinning implementation behind the existing
verifier seams — R02 byte-content re-proof at judgment instants
(capture-time member content hashes, re-proof comparison, fail-closed
on missing/unreadable/mismatched members), and the fingerprint's
additive win32ContentHashes contract. Portable seam-level evidence:
the hash layer is platform-independent pure fs logic driven through
fabricated fingerprints; native behavioral coverage (rename lock,
watch fidelity, fd inheritance) lands in the adversarial suite.
</purpose>
<non-goals>
  <item>No live git evidence consults — the end-to-end consult path is covered after the refusal lift (RFC-0079 rollout step 6).</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0079: initial pinning suite — R02 content re-proof layer.</item>
</CHANGE_SUMMARY>
portability-justification: this file is the explicit RFC-0079 win32 pinning contract — its subject IS the verdict boundary's win32 redesign, and the evidence-boundary import is the type-only fingerprint shape the hash layer consumes. It must remain in the portable subset so both platforms execute it.
*/

// @vitest-environment node
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  evidenceSpawnState,
  setVerifierPlatformForTests,
  type EvidenceFingerprint,
} from "../verifier-git.ts";
import {
  captureWin32MemberContentHashes,
  closeWin32RenameLocks,
  holdWin32RenameLocks,
  reproveWin32ContentLayer,
  win32HeldFileProven,
  win32MemberFilePaths,
  win32RenameLockFiles,
  win32WatchEventTypeIsMutationEvidence,
} from "../verifier-win32.ts";

const dirs: string[] = [];
afterEach(() => {
  setVerifierPlatformForTests(undefined);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixtureRoot(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "win32-pin-"));
  dirs.push(dir);
  return dir;
}

function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Minimal fingerprint fabrication — only the member trees the hash layer reads. */
function fabricateFingerprint(root: string): EvidenceFingerprint {
  const objectsDir = path.join(root, "objects");
  const refsDir = path.join(root, "refs");
  mkdirSync(path.join(objectsDir, "ab"), { recursive: true });
  mkdirSync(refsDir, { recursive: true });
  const objRel = "ab/cdef";
  const objBytes = Buffer.from("object-bytes");
  writeFileSync(path.join(objectsDir, "ab", "cdef"), objBytes);
  const refBytes = Buffer.from("0123456789abcdef0123456789abcdef01234567\n");
  writeFileSync(path.join(refsDir, "head"), refBytes);
  const fp = {
    dotGit: { kind: "absent" },
    gitDir: null,
    gitDirStat: null,
    commonDir: null,
    workTree: null,
    indirection: [],
    configPath: null,
    configBytes: null,
    shapeFiles: [],
    objectsDir,
    objectFiles: new Map([[objRel, { ino: 1, ctimeMs: 1, size: objBytes.length }]]),
    worktreesDir: null,
    worktreeMetadir: null,
    worktreeFiles: new Map(),
    modulesDir: null,
    modulesFiles: new Map(),
    refsDir,
    refsFiles: new Map([["head", { ino: 2, ctimeMs: 1, size: refBytes.length }]]),
    wtRefsDir: null,
    wtRefsFiles: new Map(),
    rootFiles: new Map(),
    rootDirs: new Set(),
    nestedFiles: new Map(),
    packedRefsPath: null,
    packedRefsBytes: null,
    indexPath: null,
    indexBytes: null,
    sharedIndexBytes: new Map(),
    consultBytes: new Map(),
    topology: "standard",
  } as unknown as EvidenceFingerprint;
  return fp;
}

describe("win32 pinning — R02 capture-time content hashes", () => {
  test("capture hashes every regular member file across trees", () => {
    const root = fixtureRoot();
    const fp = fabricateFingerprint(root);
    const hashes = captureWin32MemberContentHashes(fp);
    const objAbs = path.join(fp.objectsDir!, "ab", "cdef");
    const refAbs = path.join(fp.refsDir!, "head");
    expect(hashes.get(objAbs)).toBe(sha256Hex(Buffer.from("object-bytes")));
    expect(hashes.get(refAbs)).toBe(
      sha256Hex(Buffer.from("0123456789abcdef0123456789abcdef01234567\n")),
    );
    expect(hashes.size).toBe(2);
  });

  test("symlink and non-regular members are excluded from hashing", () => {
    const root = fixtureRoot();
    const fp = fabricateFingerprint(root);
    fp.refsFiles = new Map([
      ...fp.refsFiles,
      ["linked", { ino: 3, ctimeMs: 1, size: 4, link: "head" }],
      ["fifoish", { ino: 4, ctimeMs: 1, size: 0, kind: "fifo" as const }],
    ]);
    const paths = win32MemberFilePaths(fp);
    expect(paths.some((p) => p.endsWith("linked"))).toBe(false);
    expect(paths.some((p) => p.endsWith("fifoish"))).toBe(false);
  });
});

describe("win32 pinning — R02 re-proof at judgment instants", () => {
  test("unchanged bytes re-prove true", () => {
    const root = fixtureRoot();
    const fp = fabricateFingerprint(root);
    fp.win32ContentHashes = captureWin32MemberContentHashes(fp);
    expect(reproveWin32ContentLayer(fp)).toBe(true);
  });

  test("a same-size content rewrite reads as drift — the sub-quantum hole is closed", () => {
    const root = fixtureRoot();
    const fp = fabricateFingerprint(root);
    fp.win32ContentHashes = captureWin32MemberContentHashes(fp);
    // Same-length replacement: stat tuples (ino/ctimeMs/size) are
    // untouched within the quantum — only the byte layer can see this.
    const refAbs = path.join(fp.refsDir!, "head");
    writeFileSync(refAbs, Buffer.from("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n"));
    expect(reproveWin32ContentLayer(fp)).toBe(false);
  });

  test("a vanished member fails closed", () => {
    const root = fixtureRoot();
    const fp = fabricateFingerprint(root);
    fp.win32ContentHashes = captureWin32MemberContentHashes(fp);
    rmSync(path.join(fp.objectsDir!, "ab", "cdef"));
    expect(reproveWin32ContentLayer(fp)).toBe(false);
  });

  test("a member without a capture hash fails closed — never silently skipped", () => {
    const root = fixtureRoot();
    const fp = fabricateFingerprint(root);
    fp.win32ContentHashes = new Map();
    expect(reproveWin32ContentLayer(fp)).toBe(false);
  });

  test("absent hash map fails closed — POSIX shape never reaches the win32 layer", () => {
    const root = fixtureRoot();
    const fp = fabricateFingerprint(root);
    expect(reproveWin32ContentLayer(fp)).toBe(false);
  });
});

describe("win32 pinning — R04 path-form held state", () => {
  const mintPathFormFile = (): { file: string; bytes: Buffer; ino: bigint } => {
    const root = fixtureRoot();
    const file = path.join(root, "held-index");
    const bytes = Buffer.from("claims-index-bytes");
    writeFileSync(file, bytes);
    chmodSync(file, 0o400);
    return { file, bytes, ino: statSync(file, { bigint: true }).ino };
  };

  test("file index + byte content + size form the win32 re-proof triple", () => {
    const { file, bytes, ino } = mintPathFormFile();
    expect(win32HeldFileProven(file, bytes, ino)).toBe(true);
    expect(win32HeldFileProven(file, bytes, undefined)).toBe(false);
    expect(win32HeldFileProven(file, bytes, ino + 1n)).toBe(false);
    expect(win32HeldFileProven(file, Buffer.concat([bytes, Buffer.from("x")]), ino)).toBe(false);
  });

  test("a byte rewrite flips the path-form held file unproven", () => {
    const { file, bytes, ino } = mintPathFormFile();
    chmodSync(file, 0o600);
    writeFileSync(file, Buffer.from("forged-index-bytes!"));
    chmodSync(file, 0o400);
    expect(win32HeldFileProven(file, bytes, ino)).toBe(false);
  });

  test("win32 path-form claims spawns forbid optional index writes", () => {
    const { file, bytes, ino } = mintPathFormFile();
    setVerifierPlatformForTests("win32");
    const state = evidenceSpawnState(
      {
        configArgs: [],
        envPins: [],
        hookArgs: [],
        refusedKeys: [],
        shapeViolations: [],
        warnedShape: [],
        index: { path: file, bytes, ino },
      },
      true,
      false,
    );
    expect(state.unproven).toBe(false);
    expect(state.env["GIT_INDEX_FILE"]).toBe(file);
    expect(state.env["GIT_OPTIONAL_LOCKS"]).toBe("0");
  });

  test("POSIX path-form claims spawns keep the reference env byte-identical", () => {
    const { file, bytes, ino } = mintPathFormFile();
    setVerifierPlatformForTests("linux");
    const state = evidenceSpawnState(
      {
        configArgs: [],
        envPins: [],
        hookArgs: [],
        refusedKeys: [],
        shapeViolations: [],
        warnedShape: [],
        index: { path: file, bytes, ino },
      },
      true,
      false,
    );
    expect(state.unproven).toBe(false);
    expect(state.env["GIT_INDEX_FILE"]).toBe(file);
    expect(state.env["GIT_OPTIONAL_LOCKS"]).toBeUndefined();
  });
});

describe("win32 pinning — R05 watch-event classification", () => {
  test("change events are read-noise ambiguous and never mutation evidence on win32", () => {
    // libuv 1.52 subscribes to FILE_NOTIFY_CHANGE_LAST_ACCESS on win32:
    // a judged child's plain read can emit `change`, so treating that type
    // as drift makes the verifier condemn its own consult. Content drift
    // that persists belongs to the R02 byte re-proof; a timed flip before
    // the child read is the operator-accepted R06 residual.
    expect(win32WatchEventTypeIsMutationEvidence("change")).toBe(false);
  });

  test("rename events remain mutation evidence; unknown types fail closed", () => {
    expect(win32WatchEventTypeIsMutationEvidence("rename")).toBe(true);
    expect(win32WatchEventTypeIsMutationEvidence("unknown-future-type")).toBe(true);
  });
});

describe("win32 pinning — R03 structural rename lock", () => {
  test("the lock set covers gitdir, common, linked-worktree, and claims trees", () => {
    const root = fixtureRoot();
    const fp = fabricateFingerprint(root);
    // Standard layout: gitdir inside the worktree — HEAD covers both.
    const gitDir = path.join(root, "wt", ".git");
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(path.join(gitDir, "HEAD"), "ref: refs/heads/main\n");
    fp.gitDir = gitDir;
    fp.commonDir = gitDir;
    fp.workTree = path.join(root, "wt");
    const files = win32RenameLockFiles(fp);
    expect(files).toContain(path.join(gitDir, "HEAD"));
    // `.git` is a dir here — not a file, so no duplicate leaf.
    expect(files.filter((f) => f.endsWith(".git"))).toEqual([]);
  });

  test("linked worktree: the .git gitfile is the worktree-tree leaf", () => {
    const root = fixtureRoot();
    const fp = fabricateFingerprint(root);
    const wt = path.join(root, "linked");
    const common = path.join(root, "common");
    mkdirSync(wt, { recursive: true });
    mkdirSync(common, { recursive: true });
    writeFileSync(path.join(wt, ".git"), "gitdir: ../common/worktrees/linked\n");
    writeFileSync(path.join(common, "HEAD"), "ref: refs/heads/main\n");
    fp.gitDir = path.join(common, "worktrees", "linked");
    fp.commonDir = common;
    fp.workTree = wt;
    const files = win32RenameLockFiles(fp);
    expect(files).toContain(path.join(wt, ".git"));
    expect(files).toContain(path.join(common, "HEAD"));
  });

  test("held locks are real open handles and close cleanly", () => {
    const root = fixtureRoot();
    const fp = fabricateFingerprint(root);
    const gitDir = path.join(root, "wt", ".git");
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(path.join(gitDir, "HEAD"), "ref: refs/heads/main\n");
    fp.gitDir = gitDir;
    fp.commonDir = gitDir;
    fp.workTree = path.join(root, "wt");
    const fds = holdWin32RenameLocks(win32RenameLockFiles(fp));
    expect(fds.length).toBeGreaterThan(0);
    closeWin32RenameLocks(fds);
    // Behavioral anchor: on win32 renaming an ancestor of a held file
    // fails EPERM; on POSIX it succeeds — the inversion probe-04 fixed.
    // The assertion runs wherever the suite runs and simply records the
    // host truth; the certification run binds the win32 arm natively.
    const fds2 = holdWin32RenameLocks(win32RenameLockFiles(fp));
    try {
      let renamed = false;
      try {
        mkdirSync(path.join(root, "moved-target"), { recursive: true });
        rmSync(path.join(root, "moved-target"), { recursive: true, force: true });
        require("node:fs").renameSync(path.join(root, "wt"), path.join(root, "wt-aside"));
        renamed = true;
        require("node:fs").renameSync(path.join(root, "wt-aside"), path.join(root, "wt"));
      } catch {
        renamed = false;
      }
      expect(renamed).toBe(process.platform !== "win32");
    } finally {
      closeWin32RenameLocks(fds2);
    }
  });

  test("missing HEAD degrades to the re-proof layer — no crash, no fabrication", () => {
    const root = fixtureRoot();
    const fp = fabricateFingerprint(root);
    fp.gitDir = path.join(root, "nonexistent");
    fp.commonDir = null;
    fp.workTree = null;
    fp.objectsDir = null;
    fp.objectFiles = new Map();
    const files = win32RenameLockFiles(fp);
    expect(files).toEqual([]);
    expect(holdWin32RenameLocks(files)).toEqual([]);
  });
});
