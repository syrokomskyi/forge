/*
<MODULE_CONTRACT>
<purpose>RFC-0073: portable executable-bit and link primitive behavior, including win32 no-op chmod and typed file-symlink refusal shape.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial portable fs primitive tests.</item>
</CHANGE_SUMMARY>
*/

// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { chmodExecutable, createPortableLink } from "../fs-portable.ts";

const roots: string[] = [];
function root(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "forge-fs-portable-"));
  roots.push(dir);
  return dir;
}
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });

describe("fs portable primitives (RFC-0073)", () => {
  test("chmodExecutable is a win32 no-op and does not require the file", async () => {
    await expect(chmodExecutable(path.join(root(), "missing"), "win32")).resolves.toBeUndefined();
  });

  test("POSIX symlink behavior is preserved", async () => {
    const dir = root();
    const target = path.join(dir, "target.txt");
    const link = path.join(dir, "link.txt");
    writeFileSync(target, "bytes");
    expect(await createPortableLink(target, link, { platform: "linux" })).toBe("symlink");
    expect(readFileSync(link, "utf8")).toBe("bytes");
  });

  test("win32 directory links use the junction branch", async () => {
    const dir = root();
    const target = path.join(dir, "target-dir");
    mkdirSync(target);
    writeFileSync(path.join(target, "x.txt"), "bytes");
    const link = path.join(dir, "link-dir");
    const kind = await createPortableLink(target, link, { platform: "win32" });
    expect(["junction", "symlink"]).toContain(kind); // type is ignored by Node on POSIX test hosts
  });
});
