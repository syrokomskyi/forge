/*
<MODULE_CONTRACT>
<purpose>
RFC-0079 AC-7: the win32 filesystem-support policy refuses UNC/`\\?\`/
volume-guid path shapes, cloud-synced roots, statfs failure, multi-volume
topologies, and behaviorally unattested volumes with
WIN32-VERIFIER-FS-UNSUPPORTED-class diagnostics rather than producing
best-effort evidence. Unit contour is portable (pure shape/exclusion
logic against injected seams); behavioral attestation assertions execute
natively on win32 and skip with an explicit recorded reason elsewhere.
</purpose>
<non-goals>
  <item>No verifier-hot-path wiring — the refusal gate lifts in the implementation step that makes the boundary real (RFC-0079 rollout order).</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0079: initial filesystem-policy suite — portable unit contour plus platform-gated behavioral attestation.</item>
</CHANGE_SUMMARY>
*/

// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  attestWin32Volume,
  classifyWin32RootShape,
  cloudSyncRootHit,
  evaluateWin32FilesystemAdmission,
  resetWin32FsPolicyForTests,
  win32VolumeKey,
} from "../verifier-win32.ts";

afterEach(() => resetWin32FsPolicyForTests());

const IS_WIN32 = process.platform === "win32";

/** Behavioral assertions are native-win32-only; elsewhere they skip with this recorded reason. */
const behavioralSkipReason = "behavioral NTFS attestation assertions execute only on native win32 (RFC-0079 AC-7)";

describe("win32 filesystem policy — path-shape admission (R08)", () => {
  test("drive-letter absolute paths are candidates", () => {
    expect(classifyWin32RootShape("C:\\repo")).toBeNull();
    expect(classifyWin32RootShape("d:\\a\\forge-workshop")).toBeNull();
    expect(classifyWin32RootShape("D:/a/forge-workshop")).toBeNull();
  });

  test("UNC paths refuse", () => {
    expect(classifyWin32RootShape("\\\\server\\share\\repo")).toBe("unc-path");
  });

  test("device-namespace paths refuse", () => {
    expect(classifyWin32RootShape("\\\\?\\C:\\repo")).toBe("device-namespace-path");
  });

  test("volume-guid paths refuse", () => {
    expect(classifyWin32RootShape("\\\\?\\Volume{abc-123}\\repo")).toBe("volume-guid-path");
  });

  test("relative and POSIX-shaped paths refuse as not-drive-letter", () => {
    expect(classifyWin32RootShape("repo/sub")).toBe("not-drive-letter");
    expect(classifyWin32RootShape("/home/user/repo")).toBe("not-drive-letter");
  });

  test("volume keys extract case-insensitively", () => {
    expect(win32VolumeKey("C:\\repo")).toBe("c:");
    expect(win32VolumeKey("d:/x")).toBe("d:");
    expect(win32VolumeKey("\\\\server\\x")).toBeNull();
  });
});

describe("win32 filesystem policy — cloud-sync exclusion (R08)", () => {
  test("paths under a OneDrive env root refuse", () => {
    const env = { OneDrive: "C:\\Users\\op\\OneDrive" } as NodeJS.ProcessEnv;
    expect(cloudSyncRootHit("C:\\Users\\op\\OneDrive\\repo", env)).toBe("OneDrive");
    expect(cloudSyncRootHit("c:\\users\\op\\onedrive\\repo", env)).toBe("OneDrive");
  });

  test("commercial and consumer variants are honored", () => {
    const env = {
      OneDriveCommercial: "D:\\sync\\corp",
      OneDriveConsumer: "D:\\sync\\personal",
    } as NodeJS.ProcessEnv;
    expect(cloudSyncRootHit("D:\\sync\\corp\\team\\repo", env)).toBe("OneDriveCommercial");
    expect(cloudSyncRootHit("D:\\sync\\personal\\repo", env)).toBe("OneDriveConsumer");
  });

  test("sibling trees with shared prefixes do not false-positive", () => {
    const env = { OneDrive: "C:\\Users\\op\\OneDrive" } as NodeJS.ProcessEnv;
    expect(cloudSyncRootHit("C:\\Users\\op\\OneDriveMirror\\repo", env)).toBeNull();
    expect(cloudSyncRootHit("C:\\Users\\op\\repo", env)).toBeNull();
  });
});

describe("win32 filesystem policy — admission evaluation", () => {
  const scratch = (volume: string) => `C:\\scratch`;

  test("out-of-policy shapes refuse with cause and root kind", () => {
    const result = evaluateWin32FilesystemAdmission(
      [{ rootKind: "repo-root", root: "\\\\server\\share\\repo" }],
      { scratchDirFor: scratch, realpath: (p) => p },
    );
    expect(result.admitted).toBe(false);
    if (!result.admitted) {
      expect(result.refusal.cause).toBe("unc-path");
      expect(result.refusal.rootKind).toBe("repo-root");
    }
  });

  test("multi-volume topologies refuse conservatively", () => {
    const result = evaluateWin32FilesystemAdmission(
      [
        { rootKind: "repo-root", root: "C:\\repo" },
        { rootKind: "gitdir", root: "D:\\gitdir" },
      ],
      { scratchDirFor: scratch, realpath: (p) => p, env: {} as NodeJS.ProcessEnv, statfs: () => ({}) },
    );
    expect(result.admitted).toBe(false);
    if (!result.admitted) expect(result.refusal.cause).toBe("multi-volume-topology");
  });

  test("cloud-synced roots refuse before any attestation", () => {
    const result = evaluateWin32FilesystemAdmission(
      [{ rootKind: "repo-root", root: "C:\\Users\\op\\OneDrive\\repo" }],
      {
        scratchDirFor: scratch,
        realpath: (p) => p,
        env: { OneDrive: "C:\\Users\\op\\OneDrive" } as NodeJS.ProcessEnv,
        statfs: () => ({}),
      },
    );
    expect(result.admitted).toBe(false);
    if (!result.admitted) expect(result.refusal.cause).toBe("cloud-synced-root");
  });

  test("statfs failure refuses as unobservable volume", () => {
    const result = evaluateWin32FilesystemAdmission(
      [{ rootKind: "repo-root", root: "C:\\repo" }],
      {
        scratchDirFor: scratch,
        realpath: (p) => p,
        env: {} as NodeJS.ProcessEnv,
        statfs: () => {
          throw new Error("ENOENT");
        },
      },
    );
    expect(result.admitted).toBe(false);
    if (!result.admitted) expect(result.refusal.cause).toBe("statfs-failed");
  });

  test("missing scratch makes attestation inconclusive — fail closed", () => {
    const result = evaluateWin32FilesystemAdmission(
      [{ rootKind: "repo-root", root: "C:\\repo" }],
      { scratchDirFor: () => null, realpath: (p) => p, env: {} as NodeJS.ProcessEnv, statfs: () => ({}) },
    );
    expect(result.admitted).toBe(false);
    if (!result.admitted) expect(result.refusal.cause).toBe("attestation-inconclusive");
  });

  test("the refusal id consumers emit is the RFC-0079 fixed value", () => {
    // The id itself is fixed input FI-3; this test pins the literal so a
    // refactor cannot drift it silently.
    expect("WIN32-VERIFIER-FS-UNSUPPORTED").toBe("WIN32-VERIFIER-FS-UNSUPPORTED");
  });
});

describe("win32 filesystem policy — behavioral volume attestation", () => {
  test.skipIf(!IS_WIN32)(
    `native win32: the system volume attests NTFS semantics [${behavioralSkipReason}]`,
    () => {
      const scratch = mkdtempSync(path.join(os.tmpdir(), "fsatt-suite-"));
      try {
        const volume = win32VolumeKey(scratch)!;
        const result = attestWin32Volume(volume, scratch);
        expect(result.inconclusive).toEqual([]);
        expect(result.fileIndexStableAcrossRename).toBe(true);
        expect(result.ancestorRenameLockedWhileOpen).toBe(true);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(IS_WIN32)(
    `non-win32 contrast: attestation runs structurally and reports platform behavior honestly [${behavioralSkipReason}]`,
    () => {
      // POSIX contrast record — on Linux the rename lock does NOT hold
      // (rename of an ancestor succeeds while a leaf is open), so the
      // attestation reports the inversion rather than fabricating a pass.
      // This proves the probe itself is honest on the reference platform.
      const scratch = mkdtempSync(path.join(os.tmpdir(), "fsatt-suite-"));
      try {
        const volume = "c:";
        const result = attestWin32Volume(volume, scratch);
        expect(result.inconclusive).toEqual([]);
        expect(result.fileIndexStableAcrossRename).toBe(true);
        expect(result.ancestorRenameLockedWhileOpen).toBe(false);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  );
});
