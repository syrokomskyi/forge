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
      await expect(ctx.workspace.readFileBytesNoFollow!("../work-escape/secret")).rejects.toThrow();
    }
  });

  it("absolute in-root paths validate the correct ancestors (OBS-B-34)", async () => {
    const base = mkdtempSync(join(tmpdir(), "sdk-abs-"));
    const root = join(base, "ws");
    const outside = join(base, "outside");
    mkdirSync(join(root, "real"), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret.txt"), "outside bytes");
    /* plant: root/planted is a symlink to the outside directory */
    symlinkSync(outside, join(root, "planted"));
    const ctx = mkCtx(root);
    /* absolute in-root input through a symlinked ancestor must refuse — the
       raw-input split bug validated ancestors of a nonexistent relative path
       instead. */
    await expect(
      ctx.workspace.readFileBytesNoFollow!(join(root, "planted", "secret.txt")),
    ).rejects.toThrow();
    if (typeof ctx.workspace.writeFileBytesExclusive === "function") {
      await expect(
        ctx.workspace.writeFileBytesExclusive!(join(root, "planted", "escape.bin"), new Uint8Array([1])),
      ).rejects.toThrow();
    }
  });

  it("separator-mixed relative paths validate every ancestor (OBS-B-31 win32 shape)", async () => {
    const base = mkdtempSync(join(tmpdir(), "sdk-mixsep-"));
    const root = join(base, "ws");
    const outside = join(base, "outside");
    mkdirSync(join(root, "a"), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret.txt"), "outside bytes");
    symlinkSync(outside, join(root, "a", "b"));
    const ctx = mkCtx(root);
    /* even if the caller mixes separators, the symlinked ancestor is caught */
    await expect(ctx.workspace.readFileBytesNoFollow!("a/b/secret.txt")).rejects.toThrow();
    await expect(ctx.workspace.readFileBytesNoFollow!("a\\b\\secret.txt")).rejects.toThrow();
  });

  it("readdirBounded refuses non-finite or non-integer caps before opening (OBS-B-44)", async () => {
    const base = mkdtempSync(join(tmpdir(), "sdk-bounded-"));
    const root = join(base, "ws");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "f.txt"), "x");
    const ctx = mkCtx(root);
    for (const bad of [NaN, Infinity, -Infinity, -1, 1.5]) {
      await expect(ctx.workspace.readdirBounded!("", bad)).rejects.toThrow();
    }
    /* valid caps still enumerate honestly */
    const ok = await ctx.workspace.readdirBounded!("", 10);
    expect(ok.entries.some((e) => e.name === "f.txt")).toBe(true);
    expect(ok.truncated).toBe(false);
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
    await ctx.workspace.writeFileBytesExclusive!("fresh/nested/new.bin", new Uint8Array([1, 2, 3]));
    expect(await ctx.workspace.readFileBytes("fresh/nested/new.bin")).toEqual(new Uint8Array([1, 2, 3]));
    /* pre-existing regular file refuses — no silent overwrite */
    await expect(ctx.workspace.writeFileBytesExclusive!("exists.bin", new Uint8Array([9]))).rejects.toThrow();
    /* symlinked destination refuses — no write-through */
    await expect(ctx.workspace.writeFileBytesExclusive!("link.bin", new Uint8Array([9]))).rejects.toThrow();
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
      await expect(ctx.workspace.readFileBytesNoFollow!("src/deep/f.ts")).rejects.toThrow();
    }
  });
});

describe("process spawn allowlist platform normalization (OBS-C-22)", () => {
  const manifest = {
    id: "test-plugin",
    capabilities: { processSpawn: ["node"] },
  } as unknown as PluginManifest;

  const mkCtx = (root: string) =>
    createPluginContext(manifest, {
      workspaceRoot: root,
      gitExec: async () => { throw new Error("no git"); },
      envGet: () => undefined,
      spawn: async () => { throw new Error("no spawn"); },
    } as never);

  it("windows-style node.exe path passes a [node] grant; unlisted binaries are denied", async () => {
    const root = mkdtempSync(join(tmpdir(), "sdk-spawn-"));
    const ctx = mkCtx(root);
    /* a windows process.execPath shape — backslashes + node.exe basename —
       must NOT hit the allowlist deny; execution itself may fail on this
       host (no such binary), which surfaces as a non-zero exit result,
       never as the allowlist error. */
    const winPath = "C:\\Program Files\\nodejs\\node.exe";
    const res = await ctx.process.spawn(winPath, ["--version"], { timeoutMs: 5000 });
    expect(res.stderr ?? "").not.toContain("not in manifest allowlist");
    /* positive control: an unlisted binary IS denied by the allowlist */
    await expect(ctx.process.spawn("/usr/bin/curl", ["--version"], { timeoutMs: 5000 })).rejects.toThrow(/not in manifest allowlist/);
    /* posix in-list basename still passes the allowlist */
    const posix = await ctx.process.spawn("/usr/bin/node", ["--version"], { timeoutMs: 5000 });
    expect(posix.stderr ?? "").not.toContain("not in manifest allowlist");
  });
});

describe("primaryState/workspace/cacheClone port surface parity (OBS-C-25)", () => {
  it("all three ports expose the same hardened method surface", async () => {
    const root = mkdtempSync(join(tmpdir(), "sdk-parity-"));
    const manifest = {
      id: "test-plugin",
      capabilities: { filesystem: "readwrite", primaryState: "readwrite" },
    } as unknown as PluginManifest;
    const ctx = createPluginContext(manifest, {
      workspaceRoot: root,
      gitExec: async () => { throw new Error("no git"); },
      envGet: () => undefined,
      spawn: async () => { throw new Error("no spawn"); },
    } as never);
    /* the hardened surface must be present as functions on every port —
       an absent readdirBounded on primaryState was OBS-C-25 */
    for (const method of ["readdirBounded", "lstat", "readFileBytesNoFollow", "writeFileBytesExclusive"] as const) {
      expect(typeof (ctx.workspace as unknown as Record<string, unknown>)[method], `workspace.${method}`).toBe("function");
      expect(typeof (ctx.primaryState as unknown as Record<string, unknown>)[method], `primaryState.${method}`).toBe("function");
      expect(typeof (ctx.cacheClone as unknown as Record<string, unknown>)[method], `cacheClone.${method}`).toBe("function");
    }
    /* and the primaryState delegate must fail closed — never silently pass
       through — when no git state resolves in this fixture workspace */
    await expect(ctx.primaryState.readdirBounded!("x", 1)).rejects.toThrow();
  });
});

/* OBS-B-64 round-14: a pre-planted FIFO at a nofollow-read path must refuse
   fail-closed, never block forever in open — pre-open regular-file check. */
describe("nofollow read refuses non-regular files (OBS-B-64)", () => {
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

  it("a FIFO at the target path rejects instead of hanging in open", async () => {
    if (process.platform === "win32") return;
    const base = mkdtempSync(join(tmpdir(), "sdk-fifo-"));
    const root = join(base, "work");
    mkdirSync(root, { recursive: true });
    const { execFileSync } = await import("node:child_process");
    execFileSync("mkfifo", [join(root, "planted.fifo")]);
    const ctx = mkCtx(root);
    /* without the pre-open check this call blocks forever — vitest's test
       timeout would catch the regression; with the fix it rejects fast. */
    await expect(ctx.workspace.readFileBytesNoFollow!("planted.fifo")).rejects.toThrow();
  });
});
