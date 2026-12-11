import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createPluginContext } from "../sdk/context.ts";
import type { PluginManifest } from "../sdk/types.ts";

/* OBS-B-29: workspace-port containment is a path-boundary property — a
   sibling directory carrying the root path as a STRING prefix must not be
   readable through the port, and ancestor-symlink swaps must refuse. */
describe("workspace port containment and nofollow reads (OBS-B-29, OBS-B-25)", () => {
  const manifest = {
    id: "test-plugin",
    capabilities: { filesystem: "readwrite" },
  } as unknown as PluginManifest;

  const mkCtx = (root: string) =>
    createPluginContext(manifest, {
      workspaceRoot: root,
      gitExec: async () => { throw new Error("no git"); },
      envGet: () => undefined,
      spawn: async () => { throw new Error("no spawn"); },
    } as never);

  it("sibling-prefix traversal is refused (../root-escape does not pass containment)", async () => {
    const base = mkdtempSync(join(tmpdir(), "sdk-contain-"));
    const root = join(base, "work");
    const sibling = join(base, "work-escape");
    mkdirSync(root, { recursive: true });
    mkdirSync(sibling, { recursive: true });
    writeFileSync(join(sibling, "secret"), "outside bytes");
    writeFileSync(join(root, "honest.txt"), "inside bytes");
    const ctx = mkCtx(root);
    /* honest in-root read works */
    expect(await ctx.workspace.readFile("honest.txt")).toBe("inside bytes");
    /* the sibling-prefix escape must throw, never read through */
    await expect(ctx.workspace.readFile("../work-escape/secret")).rejects.toThrow();
    await expect(ctx.workspace.readFileBytes("../work-escape/secret")).rejects.toThrow();
    if (typeof ctx.workspace.readFileBytesNoFollow === "function") {
      await expect(ctx.workspace.readFileBytesNoFollow("../work-escape/secret")).rejects.toThrow();
    }
  });

  it("writeFileBytesExclusive refuses pre-existing and symlinked destinations (OBS-B-27)", async () => {
    const base = mkdtempSync(join(tmpdir(), "sdk-excl-"));
    const root = join(base, "ws");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "exists.bin"), "already here");
    symlinkSync("exists.bin", join(root, "link.bin"));
    const ctx = mkCtx(root);
    if (typeof ctx.workspace.writeFileBytesExclusive !== "function") return;
    /* fresh destinations create fine */
    await ctx.workspace.writeFileBytesExclusive("fresh/nested/new.bin", new Uint8Array([1, 2, 3]));
    expect(await ctx.workspace.readFileBytes("fresh/nested/new.bin")).toEqual(new Uint8Array([1, 2, 3]));
    /* pre-existing regular file refuses — no silent overwrite */
    await expect(ctx.workspace.writeFileBytesExclusive("exists.bin", new Uint8Array([9]))).rejects.toThrow();
    /* symlinked destination refuses — no write-through */
    await expect(ctx.workspace.writeFileBytesExclusive("link.bin", new Uint8Array([9]))).rejects.toThrow();
    /* and the pre-existing content is untouched */
    expect(await ctx.workspace.readFile("exists.bin")).toBe("already here");
  });

  it("ancestor symlinked to an outside directory refuses the nofollow read", async () => {
    const base = mkdtempSync(join(tmpdir(), "sdk-nofollow-"));
    const root = join(base, "ws");
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(base, "outside"), { recursive: true });
    writeFileSync(join(base, "outside", "f.ts"), "EXTERNAL");
    symlinkSync(join(base, "outside"), join(root, "src", "deep"), "dir");
    const ctx = mkCtx(root);
    if (typeof ctx.workspace.readFileBytesNoFollow === "function") {
      await expect(ctx.workspace.readFileBytesNoFollow("src/deep/f.ts")).rejects.toThrow();
    }
  });
});
