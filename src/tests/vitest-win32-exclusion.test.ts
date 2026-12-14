/*
<MODULE_CONTRACT>
<purpose>RFC-0074 AC-3: vitest win32 exclusion behavior for exactly the file-named posix-only test glob, with POSIX configuration unchanged.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0074: initial win32 vitest exclusion coverage.</item>
</CHANGE_SUMMARY>
*/

// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

import { vitestTestExclude } from "../../vitest.config.ts";

describe("vitest win32 posix exclusion (RFC-0074 AC-3)", () => {
  test("win32 excludes exactly the posix test glob once", () => {
    const exclude = vitestTestExclude("win32");
    expect(exclude.filter((entry) => entry === "**/*.posix.test.ts")).toEqual(["**/*.posix.test.ts"]);
  });

  test("linux and darwin do not exclude the posix test glob", () => {
    expect(vitestTestExclude("linux")).not.toContain("**/*.posix.test.ts");
    expect(vitestTestExclude("darwin")).not.toContain("**/*.posix.test.ts");
  });

  test("the committed config carries the exact glob", () => {
    const configPath = fileURLToPath(new URL("../../vitest.config.ts", import.meta.url));
    expect(readFileSync(configPath, "utf8")).toContain("**/*.posix.test.ts");
  });
});
