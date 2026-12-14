import { describe, expect, it } from "vitest";

import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createPluginContext } from "../src/sdk/context.js";
import { verifyManifest } from "../src/sdk/loader.js";

describe("forgeState capability declaration", () => {
  const base = {
    schema: "forge:plugin-manifest/v1",
    id: "test-plugin",
    version: "0.1.0",
    forgeRange: ">=10.2.0",
  };

  it("accepts forgeState: read (regression: capability-unknown rejection)", () => {
    const m = verifyManifest(
      { ...base, capabilities: { filesystem: "read", forgeState: "read" } },
      "/tmp/whatever",
    );
    expect(m.capabilities?.forgeState).toBe("read");
  });

  it("still rejects genuinely unknown capabilities", () => {
    expect(() =>
      verifyManifest({ ...base, capabilities: { teleport: true } }, "/tmp/whatever"),
    ).toThrow(/unknown capability/);
  });
});

describe("runtimeClosure capability declaration", () => {
  const base = {
    schema: "forge:plugin-manifest/v1",
    id: "test-plugin",
    version: "0.1.0",
    forgeRange: ">=10.2.0",
  };

  it("accepts runtimeClosure: read and rejects write-shaped values fail-closed", () => {
    const m = verifyManifest({ ...base, capabilities: { runtimeClosure: "read" } }, "/tmp/whatever");
    expect(m.capabilities?.runtimeClosure).toBe("read");
    expect(() =>
      verifyManifest({ ...base, capabilities: { runtimeClosure: "readwrite" } }, "/tmp/whatever"),
    ).toThrow(/runtimeClosure must be none\|read/);
  });

  it("normalizes an unverified write-shaped grant down to none at the port boundary", async () => {
    const root = mkdtempSync(join(tmpdir(), "runtime-closure-port-"));
    const closure = join(root, "node_modules");
    mkdirSync(closure, { recursive: true });
    writeFileSync(join(closure, "asset.txt"), "bytes", "utf8");
    const ctx = createPluginContext(
      { ...base, capabilities: { runtimeClosure: "readwrite" } } as never,
      { workspaceRoot: root, runtimeClosureRoot: closure },
    );
    await expect(ctx.runtimeClosure!.writeFile("asset.txt", "tampered")).rejects.toThrow(
      /capability violation/,
    );
    await expect(ctx.runtimeClosure!.readFile("asset.txt")).rejects.toThrow(
      /capability violation/,
    );
  });
});
