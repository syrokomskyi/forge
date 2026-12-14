import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";

import { ambientIo, assertWriteFileExclusive } from "./io.ts";
import type { WorkspaceIO } from "../types.ts";

describe("ambientIo.writeFileExclusive", () => {
  it("publishes complete bytes once and refuses overwrite without losing the first file", async () => {
    const root = await mkdtemp(join(tmpdir(), "forge-io-exclusive-"));
    const file = join(root, "payload.txt");
    await ambientIo.writeFileExclusive(file, "first\n");
    await expect(ambientIo.writeFileExclusive(file, "second\n")).rejects.toThrow("refuses to overwrite");
    await expect(readFile(file, "utf8")).resolves.toBe("first\n");
    expect((await readdir(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);

    // A pre-existing foreign file is never replaced, even when it was not
    // created by this primitive.
    const foreign = join(root, "foreign.txt");
    await writeFile(foreign, "foreign\n");
    await expect(ambientIo.writeFileExclusive(foreign, "ours\n")).rejects.toThrow("refuses to overwrite");
    await expect(readFile(foreign, "utf8")).resolves.toBe("foreign\n");
  });

  it("does not report a non-directory parent as an exclusive-create collision", async () => {
    const root = await mkdtemp(join(tmpdir(), "forge-io-parent-file-"));
    const parent = join(root, "not-a-directory");
    await writeFile(parent, "file\n");
    let error: Error | null = null;
    try {
      await ambientIo.writeFileExclusive(join(parent, "payload.txt"), "payload\n");
    } catch (e) {
      error = e as Error;
    }
    expect(error).toBeInstanceOf(Error);
    expect(error!.message).toContain("parent directory is unavailable");
    expect(error!.message).not.toContain("refuses to overwrite");
    expect(error!.message).not.toContain("temporary path collision");
  });

  it("creates a valid file whose destination basename nearly fills the component limit", async () => {
    const root = await mkdtemp(join(tmpdir(), "forge-io-long-name-"));
    const file = join(root, "x".repeat(220));
    await ambientIo.writeFileExclusive(file, "long-name\n");
    await expect(readFile(file, "utf8")).resolves.toBe("long-name\n");
  });

  it("rejects legacy kernel adapters before a governed create can begin", () => {
    const legacyAdapter = { ...ambientIo, writeFileExclusive: undefined } as unknown as WorkspaceIO;
    expect(() => assertWriteFileExclusive(legacyAdapter, "rfc.create")).toThrow(
      /WorkspaceIO\.writeFileExclusive \(RFC-0028\).*upgrade the kernel host adapter/,
    );
    expect(() => assertWriteFileExclusive(ambientIo, "rfc.create")).not.toThrow();
  });
});
