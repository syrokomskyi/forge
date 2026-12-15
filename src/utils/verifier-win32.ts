/*
<MODULE_CONTRACT>
<purpose>
RFC-0079: win32 filesystem-support policy enforcement for the evidence
verifier — the R08 binding of the operator-approved
forge/verifier-windows-threat-model@1 matrix. Every verdict-bearing win32
consult must pass three enforcement layers before any evidence is
trusted: path-shape admission (drive-letter absolute after realpath),
exclusion refusal (UNC/`\\?\`/volume-guid shapes, cloud-synced roots,
statfs failure), and behavioral volume attestation (a micro-probe
confirming NTFS file-index identity stability and the ancestor-rename
lock on the target volume). Unknown or unattested volumes fail closed —
the absence of detection confidence is a refusal, never a silent
certification.
</purpose>
<non-goals>
  <item>No POSIX behavior — this module is inert off win32; callers dispatch on verifierPlatform().</item>
  <item>No verdict logic, correctness rules, or integration policy — trust-boundary internals only.</item>
  <item>No positive filesystem-type identification — libuv exposes f_type = 0 on win32 always, so attestation is behavioral, never nominal.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0079: initial R08 enforcement contour — path-shape admission, exclusion refusal, behavioral volume attestation.</item>
</CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Root kinds the policy distinguishes in refusal diagnostics — the
 * verdict-bearing surfaces a consult pins (R08: every one of them must
 * pass admission, not just the repo root).
 */
export type Win32VerifierRootKind =
  | "repo-root"
  | "gitdir"
  | "worktree"
  | "objects-dir"
  | "verifier-scratch";

export interface Win32FsRefusalDetail {
  /** Machine-readable cause within the WIN32-VERIFIER-FS-UNSUPPORTED id. */
  cause:
    | "unc-path"
    | "device-namespace-path"
    | "volume-guid-path"
    | "not-drive-letter"
    | "cloud-synced-root"
    | "statfs-failed"
    | "multi-volume-topology"
    | "attestation-failed"
    | "attestation-inconclusive";
  rootKind: Win32VerifierRootKind;
  root: string;
  detail: string;
}

export type Win32FsAdmission =
  | { admitted: true; volume: string; attested: boolean }
  | { admitted: false; refusal: Win32FsRefusalDetail };

const DRIVE_LETTER_RE = /^[A-Za-z]:[\\/]/;
const UNC_RE = /^\\\\(?![?])/u;
const DEVICE_NS_RE = /^\\\\[?][\\]/u;
const VOLUME_GUID_RE = /^\\\\[?][\\]Volume\{/iu;

/** Environment variables naming cloud-sync roots the process itself can observe. */
const CLOUD_SYNC_ENV_KEYS = ["OneDrive", "OneDriveCommercial", "OneDriveConsumer"] as const;

function normalizeForCompare(p: string): string {
  // NTFS is case-insensitive-preserving; admission comparisons must not be
  // fooled by case or separator spelling differences.
  return p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

function isUnder(child: string, parent: string): boolean {
  const c = normalizeForCompare(child);
  const p = normalizeForCompare(parent);
  return c === p || c.startsWith(`${p}\\`);
}

/** Drive-letter volume key (`c:`) for a drive-letter absolute path. */
export function win32VolumeKey(p: string): string | null {
  return DRIVE_LETTER_RE.test(p) ? p.slice(0, 2).toLowerCase() : null;
}

/**
 * Pure path-shape classification — the first enforcement layer. A root is
 * a candidate only when its realpath-resolved form is drive-letter
 * absolute; UNC, `\\?\` device-namespace, and volume-guid shapes refuse
 * regardless of what they resolve to, because the threat-model bindings
 * were measured only on plain drive-letter NTFS surfaces (R08, probe-07).
 */
export function classifyWin32RootShape(root: string): Win32FsRefusalDetail["cause"] | null {
  if (VOLUME_GUID_RE.test(root)) return "volume-guid-path";
  if (DEVICE_NS_RE.test(root)) return "device-namespace-path";
  if (UNC_RE.test(root)) return "unc-path";
  if (!DRIVE_LETTER_RE.test(root)) return "not-drive-letter";
  return null;
}

/**
 * Cloud-sync exclusion — OneDrive-class reparse virtualization makes byte
 * content unstable under re-proof (placeholder hydration), and no probe
 * evidence exists for those roots: they refuse by default. Detection is
 * what the process can observe from its own environment — the sync client
 * exports its root in well-known variables.
 */
export function cloudSyncRootHit(
  root: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  for (const key of CLOUD_SYNC_ENV_KEYS) {
    const syncRoot = env[key];
    if (typeof syncRoot === "string" && syncRoot.length > 2 && isUnder(root, syncRoot)) {
      return key;
    }
  }
  return null;
}

export interface Win32VolumeAttestation {
  volume: string;
  /** NTFS file-index identity stable across a rename (R01 behavioral fact). */
  fileIndexStableAcrossRename: boolean;
  /** Ancestor-directory rename refused while a descendant handle is open (R03). */
  ancestorRenameLockedWhileOpen: boolean;
  /** Inconclusive means the probe could not run — treated as unknown, fail closed. */
  inconclusive: string[];
}

/**
 * Behavioral volume attestation — the positive detection confidence pure
 * Node can actually produce (R08). libuv's win32 statfs always reports
 * f_type = 0, so no filesystem-name test exists; what the verifier needs
 * is not the name but the SEMANTICS the threat-model bindings rest on,
 * and those are directly observable: (a) a file's stat index survives a
 * rename — the R01 identity layer; (b) renaming an ancestor directory
 * fails while a descendant handle is open — the R03 structural rename
 * lock. A volume that fails or answers inconclusively is unknown, and
 * unknown volumes fail closed. The probe writes only inside the caller-
 * supplied scratch directory (the verifier-sanctioned `.git/forge/` area
 * or the verifier-private root), never into consumer content.
 */
export function attestWin32Volume(volume: string, scratchDir: string): Win32VolumeAttestation {
  const inconclusive: string[] = [];
  const result: Win32VolumeAttestation = {
    volume,
    fileIndexStableAcrossRename: false,
    ancestorRenameLockedWhileOpen: false,
    inconclusive,
  };
  let probeDir: string | undefined;
  try {
    probeDir = path.join(scratchDir, `fsatt-${process.pid}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(probeDir, { recursive: true });
    const leaf = path.join(probeDir, "leaf.bin");
    const fd = openSync(leaf, "wx");
    try {
      writeSync(fd, Buffer.from("attestation"));
      // (a) file-index stability across rename — stat BEFORE closing so
      // the open handle cannot confound the identity observation.
      const before = statSync(leaf, { bigint: true });
      const renamed = path.join(probeDir, "leaf-renamed.bin");
      renameSync(leaf, renamed);
      const after = statSync(renamed, { bigint: true });
      result.fileIndexStableAcrossRename = before.ino === after.ino && before.ino !== 0n;
      renameSync(renamed, leaf);
      // (b) ancestor-rename lock — moving the probe dir aside must fail
      // while this leaf handle is open (probe-04: EPERM on the baseline).
      const movedAside = `${probeDir}-moved`;
      let renamedWhileOpen = false;
      try {
        renameSync(probeDir, movedAside);
        renamedWhileOpen = true;
        // Restore immediately if the platform misbehaves — the attest
        // result is already false by fact of the rename succeeding.
        renameSync(movedAside, probeDir);
      } catch {
        renamedWhileOpen = false;
      }
      result.ancestorRenameLockedWhileOpen = !renamedWhileOpen;
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    inconclusive.push(String((error as NodeJS.ErrnoException)?.code ?? error));
  } finally {
    if (probeDir !== undefined) {
      try {
        rmSync(probeDir, { recursive: true, force: true });
      } catch {
        /* scratch litter — best effort */
      }
      try {
        rmSync(`${probeDir}-moved`, { recursive: true, force: true });
      } catch {
        /* never moved */
      }
    }
  }
  return result;
}

/**
 * Attestation cache — volume semantics do not change within a process
 * lifetime, and the per-consult R02/R03 proofs remain the correctness
 * layer regardless, so re-probing per consult would be pure cost.
 */
const attestationCache = new Map<string, Win32VolumeAttestation>();

/** Test-only reset — attestation cache must not leak across seam scenarios. */
export function resetWin32FsPolicyForTests(): void {
  attestationCache.clear();
}

export interface Win32AdmissionInput {
  rootKind: Win32VerifierRootKind;
  root: string;
}

/**
 * Evaluate the full R08 enforcement contour over the verdict-bearing
 * roots of one consult. `scratchDirFor(volume)` supplies the verifier-
 * sanctioned scratch location on the attested volume (`.git/forge/` or
 * the verifier-private root); the probe never writes outside it. Single-
 * volume topology is required: the bindings were measured on one volume,
 * and cross-volume hardlink/rename semantics are unprobed — multi-volume
 * consults refuse conservatively until separate evidence exists.
 */
export function evaluateWin32FilesystemAdmission(
  roots: readonly Win32AdmissionInput[],
  opts: {
    scratchDirFor: (volume: string) => string | null;
    env?: NodeJS.ProcessEnv;
    realpath?: (p: string) => string;
    /** Injection seam for the portable unit contour — production uses statfsSync. */
    statfs?: (p: string) => unknown;
  },
): Win32FsAdmission {
  const env = opts.env ?? process.env;
  const realpath = opts.realpath ?? ((p: string) => realpathSync(p));
  const statfs = opts.statfs ?? ((p: string) => statfsSync(p));
  const volumes = new Map<string, { rootKind: Win32VerifierRootKind; root: string; resolved: string }>();
  for (const input of roots) {
    let resolved: string;
    try {
      resolved = realpath(input.root);
    } catch {
      resolved = path.resolve(input.root);
    }
    const shapeCause = classifyWin32RootShape(resolved) ?? classifyWin32RootShape(input.root);
    if (shapeCause !== null) {
      return {
        admitted: false,
        refusal: {
          cause: shapeCause,
          rootKind: input.rootKind,
          root: input.root,
          detail: `path shape is outside the certified local fixed NTFS drive-letter contour`,
        },
      };
    }
    const syncHit = cloudSyncRootHit(resolved, env);
    if (syncHit !== null) {
      return {
        admitted: false,
        refusal: {
          cause: "cloud-synced-root",
          rootKind: input.rootKind,
          root: input.root,
          detail: `root lies inside the cloud-synced tree named by ${syncHit} — placeholder hydration makes byte content unstable under re-proof`,
        },
      };
    }
    try {
      statfs(resolved);
    } catch {
      return {
        admitted: false,
        refusal: {
          cause: "statfs-failed",
          rootKind: input.rootKind,
          root: input.root,
          detail: "statfs liveness probe failed — the volume is unobservable",
        },
      };
    }
    const volume = win32VolumeKey(resolved)!;
    if (!volumes.has(volume)) volumes.set(volume, { ...input, resolved });
  }
  if (volumes.size > 1) {
    const first = roots[0]!;
    return {
      admitted: false,
      refusal: {
        cause: "multi-volume-topology",
        rootKind: first.rootKind,
        root: first.root,
        detail: `roots span ${volumes.size} distinct volumes — cross-volume verifier topologies are unprobed and refuse conservatively`,
      },
    };
  }
  const only = [...volumes.values()][0]!;
  const volume = win32VolumeKey(only.resolved)!;
  let attestation = attestationCache.get(volume);
  if (attestation === undefined) {
    const scratch = opts.scratchDirFor(volume);
    if (scratch === null || !existsSync(scratch)) {
      attestation = {
        volume,
        fileIndexStableAcrossRename: false,
        ancestorRenameLockedWhileOpen: false,
        inconclusive: ["no verifier-sanctioned scratch dir on the volume"],
      };
    } else {
      attestation = attestWin32Volume(volume, scratch);
    }
    attestationCache.set(volume, attestation);
  }
  if (attestation.inconclusive.length > 0) {
    return {
      admitted: false,
      refusal: {
        cause: "attestation-inconclusive",
        rootKind: only.rootKind,
        root: only.root,
        detail: `behavioral volume attestation inconclusive (${attestation.inconclusive.join("; ")}) — unknown volumes fail closed`,
      },
    };
  }
  if (!attestation.fileIndexStableAcrossRename || !attestation.ancestorRenameLockedWhileOpen) {
    return {
      admitted: false,
      refusal: {
        cause: "attestation-failed",
        rootKind: only.rootKind,
        root: only.root,
        detail:
          `behavioral volume attestation failed (fileIndexStableAcrossRename=${attestation.fileIndexStableAcrossRename}, ` +
          `ancestorRenameLockedWhileOpen=${attestation.ancestorRenameLockedWhileOpen}) — the volume lacks the NTFS semantics the trust boundary rests on`,
      },
    };
  }
  return { admitted: true, volume, attested: true };
}

/**
 * The verifier-private scratch root win32 attestation may use when no
 * `.git/forge/` location is available — os.tmpdir() on the same volume,
 * which the certification baseline guarantees for drive-letter checkouts.
 */
export function win32DefaultScratchForVolume(volume: string): string | null {
  const tmp = os.tmpdir();
  return win32VolumeKey(tmp) === volume ? tmp : null;
}

// ---------------------------------------------------------------------------
// R02 — byte-content re-proof at judgment instants
// ---------------------------------------------------------------------------

/**
 * Fingerprint shape this module consumes — type-only import, erased at
 * runtime, so there is no module cycle with verifier-git.ts (which imports
 * these helpers at runtime behind win32 dispatch).
 */
import type { EvidenceFingerprint, EvidenceSurfaceFile } from "./verifier-git.ts";

function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Absolute paths of every regular-file member the fingerprint pins,
 * across every member-set tree. Symlink leaves are excluded — the target
 * string rides the stat tuple already, and the target's own content is
 * pinned by its own member entry when it lives inside the tree. Non-
 * regular nodes are excluded — they are refusal-class shape violations
 * in their own right. Keys of the rel-keyed trees are joined against
 * their tree root; rootFiles/nestedFiles are absolute already.
 */
export function win32MemberFilePaths(fp: EvidenceFingerprint): string[] {
  const out: string[] = [];
  const relTree = (
    root: string | null,
    files: ReadonlyMap<string, EvidenceSurfaceFile>,
  ): void => {
    if (root === null) return;
    for (const [rel, st] of files) {
      if (st.link !== undefined || st.kind !== undefined) continue;
      out.push(path.join(root, rel));
    }
  };
  relTree(fp.objectsDir, fp.objectFiles);
  relTree(fp.worktreesDir, fp.worktreeFiles);
  relTree(fp.modulesDir, fp.modulesFiles);
  relTree(fp.refsDir, fp.refsFiles);
  relTree(fp.wtRefsDir, fp.wtRefsFiles);
  for (const [abs, st] of fp.rootFiles) {
    if (st.link !== undefined || st.kind !== undefined) continue;
    out.push(abs);
  }
  for (const [abs, st] of fp.nestedFiles) {
    if (st.link !== undefined || st.kind !== undefined) continue;
    out.push(abs);
  }
  return out;
}

/**
 * Capture-instant content hashes for every regular member file (R02).
 * Windows has no kernel change-time and the ~15.6ms timestamp quantum
 * blinds stat tuples to sub-quantum rewrites, so drift detection re-
 * anchors on byte content: the capture hashes every pinned member file
 * and the re-proof re-hashes. Byte equality implies the capture-instant
 * validation still holds — loose objects stay name-bound, packs stay
 * idx-consistent, refs stay the judged values — because validation ran
 * on exactly these bytes at capture. A file that cannot be read at
 * capture is omitted here and then fails closed at the first re-proof
 * (a pinned member without a capture hash is unverifiable by design).
 */
export function captureWin32MemberContentHashes(
  fp: EvidenceFingerprint,
): ReadonlyMap<string, string> {
  const hashes = new Map<string, string>();
  for (const abs of win32MemberFilePaths(fp)) {
    try {
      hashes.set(abs, sha256Hex(readFileSync(abs)));
    } catch {
      /* unreadable at capture — absent hash fails closed at re-proof */
    }
  }
  return hashes;
}

/**
 * Re-proof half of R02: every capture-hashed member file must still hash
 * to its capture-instant content. A member file the fingerprint pins but
 * the capture could not hash fails closed here — the surface is
 * unverifiable, never silently skipped. Cost is the evidence-mandated
 * re-read the threat model bounds through R09/R10; the POSIX path never
 * runs this (its ctime tuple is kernel-unforgeable there).
 */
export function reproveWin32ContentLayer(fp: EvidenceFingerprint): boolean {
  const hashes = fp.win32ContentHashes;
  if (hashes === undefined) return false;
  for (const abs of win32MemberFilePaths(fp)) {
    const want = hashes.get(abs);
    if (want === undefined) return false;
    let bytes: Buffer;
    try {
      bytes = readFileSync(abs);
    } catch {
      return false;
    }
    if (sha256Hex(bytes) !== want) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// R03 — structural rename lock
// ---------------------------------------------------------------------------

/**
 * Compute the file set whose open handles structurally prevent the
 * CX-r38-W2 rename-exchange class on win32 (probe-04: renaming any
 * ancestor directory of an open file fails EPERM). One held leaf inside
 * a tree locks every ancestor up the chain, so coverage is by descent:
 *
 * - `<gitDir>/HEAD` locks the gitdir tree AND — in standard layouts
 *   where the gitdir lives inside the worktree — the worktree root too.
 * - `<commonDir>/HEAD` covers the linked-worktree common tree.
 * - A worktree `.git` GITFILE is itself a leaf inside the worktree
 *   tree — the only guaranteed leaf there in linked layouts.
 * - The verifier-private claims/overlay files lock their own trees.
 *
 * Roots without any guaranteed leaf (an empty custom objects dir)
 * degrade to the member-set + ino re-proof layer, which already reads
 * a replant as drift — the lock is the structural first line, never
 * the only one. Files that vanish between computation and open are
 * skipped by the caller; a missing HEAD means the repo shape is
 * already failing elsewhere.
 */
export function win32RenameLockFiles(fp: EvidenceFingerprint, claimsIndexPath?: string): string[] {
  const files: string[] = [];
  const pushIfFile = (abs: string): void => {
    try {
      if (statSync(abs).isFile()) files.push(abs);
    } catch {
      /* absent — coverage degrades to the re-proof layer */
    }
  };
  if (fp.gitDir !== null) pushIfFile(path.join(fp.gitDir, "HEAD"));
  if (fp.commonDir !== null && fp.commonDir !== fp.gitDir) {
    pushIfFile(path.join(fp.commonDir, "HEAD"));
  }
  if (fp.workTree !== null) {
    const wtGit = path.join(fp.workTree, ".git");
    // Linked worktree: `.git` is a FILE inside the worktree tree — the
    // guaranteed leaf locking the worktree root. Standard repos carry
    // the gitdir inside the worktree, already locked through HEAD.
    pushIfFile(wtGit);
  }
  if (fp.objectsDir !== null) {
    const insideHeld =
      (fp.gitDir !== null && (fp.objectsDir === fp.gitDir || fp.objectsDir.startsWith(fp.gitDir + path.sep))) ||
      (fp.commonDir !== null && (fp.objectsDir === fp.commonDir || fp.objectsDir.startsWith(fp.commonDir + path.sep)));
    if (!insideHeld) {
      // Exotic split object store: hold any one pinned member file —
      // an empty store has no leaf, and its replant reads as member-set
      // drift at the re-proof instead.
      const first = fp.objectFiles.keys().next().value;
      if (first !== undefined) pushIfFile(path.join(fp.objectsDir, first));
    }
  }
  if (claimsIndexPath !== undefined) pushIfFile(claimsIndexPath);
  return [...new Set(files)];
}

/**
 * Hold the rename-lock file set open. Returns the fds to close at
 * settle — a file that cannot be opened is skipped (its coverage layer
 * is the re-proof, and an unopenable pinned file reads as drift there
 * anyway), never a silent refusal of the whole consult: the lock is
 * defense-in-depth over the mandatory byte/identity re-proof, exactly
 * as the threat model's R03 note fixes.
 */
export function holdWin32RenameLocks(files: readonly string[]): number[] {
  const fds: number[] = [];
  for (const f of files) {
    try {
      fds.push(openSync(f, "r"));
    } catch {
      /* skipped — re-proof covers the drift class */
    }
  }
  return fds;
}

/** Close the held rename-lock fds at settle — best effort. */
export function closeWin32RenameLocks(fds: readonly number[]): void {
  for (const fd of fds) {
    try {
      closeSync(fd);
    } catch {
      /* already closed */
    }
  }
}

// ---------------------------------------------------------------------------
// R04 — path-form held-file re-proof
// ---------------------------------------------------------------------------

/**
 * Re-prove a win32 path-form held file at one judgment instant. The
 * no-`/dev/fd` contour leaves verifier-owned claims/overlay files
 * addressable, so the pin is the triple R04 fixes: file index, byte
 * content, and size. Mode is checked as a fail-closed signal even though
 * win32 chmod is not a write barrier; byte equality is the actual proof.
 * A missing file-index pin is unproven rather than grandfathered — the
 * win32 mint records it at creation.
 */
export function win32HeldFileProven(
  filePath: string,
  bytes: Buffer,
  ino: bigint | undefined,
): boolean {
  if (ino === undefined) return false;
  try {
    const st = statSync(filePath, { bigint: true });
    return (
      st.ino === ino &&
      st.size === BigInt(bytes.length) &&
      (st.mode & 0o222n) === 0n &&
      readFileSync(filePath).equals(bytes)
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// R05 — watch-event classification
// ---------------------------------------------------------------------------

/**
 * Whether a win32 `fs.watch` event type is mutation evidence the judged
 * window may record. libuv 1.52 subscribes ReadDirectoryChangesW to
 * FILE_NOTIFY_CHANGE_LAST_ACCESS, so a judged child's plain read can
 * surface as `change`; win32 timestamps are also replayable, so that
 * event type cannot separate read noise from a write. R02's endpoint
 * byte/member re-proof owns content drift that persists to a judgment
 * instant, and R06 is the operator-labeled residual for a timed flip
 * before the child's read. Dirent operations stay evidence: reads do
 * not create, delete, or rename names, so `rename` events remain the
 * transient-plant channel R05 can honestly keep.
 */
export function win32WatchEventTypeIsMutationEvidence(eventType: string): boolean {
  return eventType !== "change";
}

// ---------------------------------------------------------------------------
// R05/R06 — machine-readable weaker-evidence labels + admission refusal
// ---------------------------------------------------------------------------

import { platformRefusal, type PlatformRefusal } from "../platform/platform.ts";

/**
 * The operator-accepted residual labels every win32 verdict-bearing
 * evidence result carries (RFC-0079 FI-4). `attack`/`reason`/
 * `verdictImpact` are verbatim threat-model excerpts — the certified
 * deployment contract is machine-checkable against them, and changing
 * the threat model without re-review breaks the certification
 * comparison by design.
 */
export const WIN32_PLATFORM_RESIDUALS = Object.freeze([
  Object.freeze({
    id: "R05-watch-semantics",
    attack:
      "a same-uid process performs rapid plant+unlink cycles inside the spawn window — a transient payload the judged child reads but which is gone by the post-spawn re-proof. On win32 the watch record is lossy under exactly this churn, so neither event capture nor endpoint re-proof can prove the plant existed or did not exist.",
    reason:
      "the platform watch channel coalesces burst events by design and pure Node exposes no higher-fidelity kernel channel; endpoint-only re-proof is blind to mid-window transients in principle.",
    verdictImpact:
      "mid-window transient-plant detection is degraded on win32 versus Linux-inotify: single operations are recorded, burst churn is not.",
    decision: "accept-labeled-weaker-evidence",
    decisionSource: "docs/rfcs/verification/rfc-0075-threat-model-review.yaml",
  }),
  Object.freeze({
    id: "R06-write-barrier-procfs",
    attack:
      "a same-uid process opens a verifier-consulted object-store file or index with write sharing (permitted by default since libuv shares everything, probe-01 secondOpenWrite true) and rewrites bytes mid-window, or memory-maps it and flips content without any timestamp-observable trace (R02).",
    reason:
      "Windows exposes neither a change-time channel nor a pure-Node handle/mapping audit; the sharing model deliberately permits the write. The platform cannot prevent the write and the verifier cannot observe it.",
    verdictImpact:
      "content re-proof at judgment instants (R02 redesign) bounds the window to the consult lifetime but cannot close it: a flip timed between the last re-proof and the child's own read is undetectable in principle.",
    decision: "accept-labeled-weaker-evidence",
    decisionSource: "docs/rfcs/verification/rfc-0075-threat-model-review.yaml",
  }),
]);

export type Win32PlatformResidual = (typeof WIN32_PLATFORM_RESIDUALS)[number];

/** The WIN32-VERIFIER-FS-UNSUPPORTED refusal for a failed admission. */
export function win32FsUnsupportedRefusal(
  admission: Win32FsAdmission,
): PlatformRefusal {
  const r = admission.admitted === false ? admission.refusal : null;
  return platformRefusal({
    id: "WIN32-VERIFIER-FS-UNSUPPORTED",
    surface: "evidence-verifier",
    reason:
      r === null
        ? "the filesystem attestation is inconclusive — the volume's verifier-required behavior could not be proven"
        : `${r.cause} on ${r.rootKind} ${r.root}: ${r.detail}`,
    remediation:
      "Run on a local fixed NTFS volume at a drive-letter path outside cloud-synced trees; UNC, volume-guid, \\?\-prefixed, ReFS/Dev Drive, and multi-volume topologies are outside the certified contour (RFC-0079).",
  });
}
