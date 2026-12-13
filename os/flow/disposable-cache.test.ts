import { describe, expect, it } from "vitest";

import { isDisposableCachePath } from "./disposable-cache.ts";

describe("isDisposableCachePath — the closed regenerable-cache allowlist", () => {
  it("admits root-level regenerable caches at any depth beneath them", () => {
    for (const path of [
      "node_modules",
      "node_modules/.bin/forge",
      ".turbo/cache/x",
      "dist/bin/cli.js",
      "coverage/lcov.info",
      ".astro/types.d.ts",
    ]) {
      expect(isDisposableCachePath(path), path).toBe(true);
    }
  });

  it("admits the .forge-selfhost validation harness tree (W01 release-train cleanup wall)", () => {
    for (const path of [
      ".forge-selfhost",
      ".forge-selfhost/node_modules/.bin/forge",
      ".forge-selfhost/node_modules/.modules.yaml",
      ".forge-selfhost/package.json",
      ".forge-selfhost/pnpm-lock.yaml",
    ]) {
      expect(isDisposableCachePath(path), path).toBe(true);
    }
  });

  it("admits package-level node_modules, .turbo and dist", () => {
    for (const path of [
      "packages/forge/node_modules/.bin/tsc",
      "packages/forge/.turbo/cache/x",
      "packages/forge/dist",
      "packages/forge/dist/bin/cli.js",
      "packages/forge-astro/dist/index.js",
    ]) {
      expect(isDisposableCachePath(path), path).toBe(true);
    }
  });

  it("keeps durable evidence and arbitrary directories protected — closed set", () => {
    for (const path of [
      ".forge/task/notes.md",
      "docs/handoffs/x.md",
      ".agents-local/handoffs/x",
      "src/node_modules-like/x",
      "packages/forge/coverage/lcov.info",
      "packages/forge/.astro/types.d.ts",
      "packages/dist",
      "other/forge-selfhost/x",
      ".forge-selfhostish/x",
    ]) {
      expect(isDisposableCachePath(path), path).toBe(false);
    }
  });
});
