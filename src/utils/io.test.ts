import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";

import { ambientIo } from "./io.ts";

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
});
