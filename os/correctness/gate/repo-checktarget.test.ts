/*
<MODULE_CONTRACT>
<purpose>RFC-0094 review findings 11..13 regression pins: checkTarget
canonicalizes ONLY interior empty and "." segments — OS-faithful in every
filesystem — and preserves every other spelling byte-exactly so that
non-canonical paths keep failing git resolution (fail closed) and distinct
POSIX files never collapse into one oracle dedupe key.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0094: checkTarget canonicalization contract pins</item>
</CHANGE_SUMMARY>
*/
// test-adjacency: central — pure-function contract of the oracle ingestion point

import { describe, expect, it } from "vitest";

import { checkTarget } from "./repo.ts";

describe("checkTarget canonicalization contract (RFC-0094 review round 2)", () => {
  it("collapses interior empty segments — a//b is the same OS file as a/b", () => {
    expect(checkTarget("test:a//b.ts")).toBe("a/b.ts");
    expect(checkTarget("test:a///b.ts")).toBe("a/b.ts");
    expect(checkTarget("test:a//b//c.ts")).toBe("a/b/c.ts");
  });

  it("collapses interior dot segments — a/./b is the same OS file as a/b", () => {
    expect(checkTarget("test:a/./b.ts")).toBe("a/b.ts");
    expect(checkTarget("test:a/././b.ts")).toBe("a/b.ts");
  });

  it("preserves leading empty segments — absolute spellings stay byte-exact and fail closed", () => {
    expect(checkTarget("test:/a/b.ts")).toBe("/a/b.ts");
    expect(checkTarget("test://a/b.ts")).toBe("//a/b.ts");
  });

  it("preserves trailing empty and terminal-dot segments — POSIX requires a directory there", () => {
    expect(checkTarget("test:a/b.ts/")).toBe("a/b.ts/");
    expect(checkTarget("test:a/b.ts/.")).toBe("a/b.ts/.");
    expect(checkTarget("test:a/b.ts//")).toBe("a/b.ts//");
  });

  it("preserves every .. component byte-exactly — lexical resolution is not OS-faithful through symlinks", () => {
    expect(checkTarget("test:a/../b.ts")).toBe("a/../b.ts");
    expect(checkTarget("test:../b.ts")).toBe("../b.ts");
  });

  it("preserves the pre-change leading-./ form after the single strip — git cwd-relative resolution is unchanged (finding-13)", () => {
    expect(checkTarget("test:././test/../test/dispatch.oracle.ts")).toBe("./test/../test/dispatch.oracle.ts");
  });

  it("preserves literal backslashes byte-exactly — a distinct POSIX file never collapses into the canonical spelling (finding-11)", () => {
    expect(checkTarget("test:test\\dispatch.oracle.ts")).toBe("test\\dispatch.oracle.ts");
    expect(checkTarget("test:a\\b/c.ts")).toBe("a\\b/c.ts");
  });

  it("preserves significant interior whitespace byte-exactly", () => {
    expect(checkTarget("test:a b/c.ts")).toBe("a b/c.ts");
    expect(checkTarget("test:a/ b.ts")).toBe("a/ b.ts");
  });

  it("collapses leading dot segments when no .. is present — ./x and x share one dedupe key (finding-15)", () => {
    expect(checkTarget("test:././a/b.ts")).toBe("a/b.ts");
    expect(checkTarget("test:./././a/b.ts")).toBe("a/b.ts");
    expect(checkTarget("test:a/./b/./c.ts")).toBe("a/b/c.ts");
  });

  it("preserves leading dots byte-exactly when a .. component is present — git cwd-relative semantics unchanged", () => {
    expect(checkTarget("test:./a/../b.ts")).toBe("a/../b.ts");
    expect(checkTarget("test:././a/../b.ts")).toBe("./a/../b.ts");
  });

  it("keeps canonical spellings identical — no double encoding", () => {
    expect(checkTarget("test:a/b.ts")).toBe("a/b.ts");
    expect(checkTarget("test:./a/b.ts")).toBe("a/b.ts");
  });
});
