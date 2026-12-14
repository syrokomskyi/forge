import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { worktreeFreeze } from "../worktree-freeze.ts";

it("binds file bytes and ignored evidence while excluding only declared cache trees", async () => {
  const root = await mkdtemp(join(tmpdir(), "forge-freeze-"));
  try {
    execFileSync("git", ["init", "-q", root]);
    await mkdir(join(root, ".mission"));
    await mkdir(join(root, ".mission", "dist"));
    await writeFile(join(root, ".mission", "dist", "evidence"), "first");
    await mkdir(join(root, "node_modules"));
    await mkdir(join(root, ".turbo"));
    await mkdir(join(root, "dist"));
    await writeFile(join(root, "dist", "output"), "first build");
    await writeFile(join(root, ".turbo", "tracked"), "first");
    execFileSync("git", ["-C", root, "add", "-f", ".turbo/tracked"]);
    await writeFile(join(root, "source"), "source");
    await writeFile(join(root, ".mission", "evidence"), "first");
    await writeFile(join(root, "node_modules", "cache"), "one");
    await symlink("source", join(root, "link"));
    const first = await worktreeFreeze(root);
    await writeFile(join(root, "node_modules", "cache"), "two");
    await writeFile(join(root, "dist", "output"), "second build");
    expect(await worktreeFreeze(root)).toBe(first);
    await writeFile(join(root, ".turbo", "tracked"), "other");
    expect(await worktreeFreeze(root)).not.toBe(first);
    await writeFile(join(root, ".turbo", "tracked"), "first");
    await writeFile(join(root, ".mission", "evidence"), "other");
    expect(await worktreeFreeze(root)).not.toBe(first);
    const nestedBefore = await worktreeFreeze(root);
    await writeFile(join(root, ".mission", "dist", "evidence"), "changed");
    expect(await worktreeFreeze(root)).not.toBe(nestedBefore);
    const second = await worktreeFreeze(root);
    await writeFile(join(root, "source"), "change");
    expect(await worktreeFreeze(root)).not.toBe(second);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


it("refuses an indirect parent of a tracked cache file", async () => {
  const root = await mkdtemp(join(tmpdir(), "forge-freeze-parent-"));
  const outside = await mkdtemp(join(tmpdir(), "forge-freeze-outside-"));
  try {
    execFileSync("git", ["init", "-q", root]);
    await mkdir(join(root, "dist"));
    await writeFile(join(root, "dist", "tracked"), "inside");
    execFileSync("git", ["-C", root, "add", "-f", "dist/tracked"]);
    await rm(join(root, "dist"), { recursive: true });
    await writeFile(join(outside, "tracked"), "outside");
    await symlink(outside, join(root, "dist"));
    await expect(worktreeFreeze(root)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
