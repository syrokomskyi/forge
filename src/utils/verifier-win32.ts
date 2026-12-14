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

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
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
