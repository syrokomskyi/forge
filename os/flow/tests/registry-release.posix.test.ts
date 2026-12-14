/*
<MODULE_CONTRACT>
<purpose>OBS-B-1 regression: a lock-release failure after the registry
commitment point must not reject updateRegistry — the mutation is already
durable, and callers that observe it as a refusal skip post-commit obligations
(terminal lifecycle emission) with no retry path.</purpose>
<non-goals><item>No general lock-machinery coverage — registry.posix.test.ts owns that.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>OBS-B-1: fail-open lock release regression coverage</item></CHANGE_SUMMARY>
*/

import { rm as rmDir } from "node:fs/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

// The release path inside withFlowLock uses direct node:fs imports, so io
// wrappers cannot intercept it; the injection arms inside the mutate callback
// (after acquisition, before commitment) so only release-path rm calls throw.
const injected = vi.hoisted(() => ({ armed: false, fired: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const mod = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...mod,
    rm: async (...args: Parameters<typeof mod.rm>) => {
      if (injected.armed) {
        injected.fired += 1;
        throw new Error("injected release-path rm failure");
      }
      return mod.rm(...args);
    },
  };
});

import { ambientIo } from "../../../src/utils/io.ts";
import { readRegistry, updateRegistry, type FlowRegistryEntry } from "../registry.ts";
import { initRepo } from "./helpers.ts";

function entry(name: string): FlowRegistryEntry {
  return {
    name,
    kind: "session",
    base: "develop",
    baseSha: "0".repeat(40),
    worktree: `/tmp/${name.replaceAll("/", "-")}`,
    owner: { kind: "session", id: "test" },
    brief: null,
    openedAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    held: null,
    port: null,
  };
}

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rmDir(dir, { recursive: true, force: true })));
});

describe("updateRegistry lock-release failure tolerance", () => {
  it("resolves with the committed mutation even when release-path cleanup fails", async () => {
    const dir = await initRepo({ prefix: "flow-registry-release-test-" });
    tempDirs.push(dir);
    injected.armed = false;
    injected.fired = 0;
    const next = await updateRegistry(ambientIo, dir, (current) => {
      injected.armed = true;
      return { ...current, branches: [...current.branches, entry("auto/session-test-release")] };
    });
    expect(injected.fired).toBeGreaterThan(0);
    expect(next.branches.map((branch) => branch.name)).toContain("auto/session-test-release");
    const persisted = await readRegistry(ambientIo, dir);
    expect(persisted.branches.map((branch) => branch.name)).toContain("auto/session-test-release");
    injected.armed = false;
  });
});
