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
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import type { EvidenceFingerprint } from "../verifier-git.ts";
import {
  captureWin32MemberContentHashes,
  reproveWin32ContentLayer,
  win32MemberFilePaths,
} from "../verifier-win32.ts";

const dirs: string[] = [];
afterEach(() => {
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
