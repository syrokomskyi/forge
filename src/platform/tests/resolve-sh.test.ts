/*
<MODULE_CONTRACT>
<purpose>RFC-0073: tests the Git-for-Windows sh resolution chain and typed unresolved-sh refusal without depending on the host platform.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial sh-resolution coverage.</item>
</CHANGE_SUMMARY>
*/

// @vitest-environment node
import { describe, expect, test } from "vitest";

import { resolveSh } from "../resolve-sh.ts";

const existsOnly = (paths: string[]) => (candidate: string) => paths.includes(candidate);

describe("resolveSh (RFC-0073)", () => {
  test("POSIX keeps the bare sh fast path", () => {
    expect(resolveSh({ platform: "linux", env: {}, exists: () => false })).toEqual({
      resolved: "sh",
      source: "path",
      refusal: null,
    });
  });

  test("win32 prefers sh on PATH", () => {
    const sh = "C:\\tools\\sh.exe";
    const res = resolveSh({
      platform: "win32",
      env: { PATH: "C:\\tools", PATHEXT: ".EXE" },
      exists: existsOnly([sh]),
    });
    expect(res.resolved).toBe(sh);
    expect(res.source).toBe("path");
  });

  test("win32 derives usr/bin/sh.exe from git.exe location", () => {
    const git = "C:\\Program Files\\Git\\cmd\\git.exe";
    const sh = "C:\\Program Files\\Git\\usr\\bin\\sh.exe";
    const res = resolveSh({
      platform: "win32",
      env: { PATH: "C:\\Program Files\\Git\\cmd", PATHEXT: ".EXE" },
      exists: existsOnly([git, sh]),
    });
    expect(res.resolved).toBe(sh);
    expect(res.source).toBe("git-derived");
  });

  test("win32 uses the well-known Git-for-Windows root after PATH and derivation fail", () => {
    const sh = "C:\\Program Files\\Git\\usr\\bin\\sh.exe";
    const res = resolveSh({
      platform: "win32",
      env: { PATH: "", ProgramFiles: "C:\\Program Files", PATHEXT: ".EXE" },
      exists: existsOnly([sh]),
    });
    expect(res.resolved).toBe(sh);
    expect(res.source).toBe("well-known");
  });

  test("unresolvable win32 sh produces the typed blocking refusal", () => {
    const res = resolveSh({ platform: "win32", env: { PATH: "", PATHEXT: ".EXE" }, exists: () => false });
    expect(res.resolved).toBeNull();
    expect(res.refusal).toMatchObject({
      id: "WIN32-SH-UNRESOLVED",
      surface: "sh",
      blocking: true,
    });
    expect(res.refusal?.remediation).toContain("Git for Windows");
  });
});
