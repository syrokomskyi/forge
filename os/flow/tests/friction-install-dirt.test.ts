import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { ambientIo } from "../../../src/utils/io.ts";
import { statusDirty } from "../git.ts";

it("distinguishes install cache churn from an authored file", async () => {
  const root = await mkdtemp(join(tmpdir(), "forge-install-dirt-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  try {
    git("init", "-q", "-b", "develop");
    git("config", "user.name", "fixture"); git("config", "user.email", "fixture@example.invalid");
    await writeFile(join(root, ".gitignore"), ".turbo/\nnode_modules/\n");
    await writeFile(join(root, "source.ts"), "export const value = 1;\n");
    git("add", "."); git("commit", "-qm", "fixture");
    for (let i = 0; i < 213; i++) {
      const dir = join(root, `pkg-${i}`, ".turbo");
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "cache"), "install output");
    }
    expect((await statusDirty(root, ambientIo)).entries).toEqual([]);
    await writeFile(join(root, "source.ts"), "export const value = 2;\n");
    expect((await statusDirty(root, ambientIo)).entries).toContain(" M source.ts");
  } finally { await rm(root, { recursive: true, force: true }); }
});
