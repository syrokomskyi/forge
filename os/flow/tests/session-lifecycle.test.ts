/*
<MODULE_CONTRACT>
<purpose>RFC-0054 AC-1..AC-3 — closed lifecycle state vocabulary and legal
transitions; freeze-time close manifest persistence (branch, head, status
fingerprint, dirty inventory hash, actor, evidence requirements); deterministic
session-changed-after-freeze diagnostics when the worktree mutates post-freeze.</purpose>
<non-goals><item>Status projection and command wiring probes live with flow.status and flow.close surfaces.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0054: lifecycle machine, manifest, and change-detection probes</item></CHANGE_SUMMARY>
*/

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import {
  captureCloseManifest,
  classifyLifecycle,
  evaluateCloseManifest,
  legalTransition,
  LIFECYCLE_STATES,
  readLifecycle,
  transitionLifecycle,
} from "../session-lifecycle.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";
import { commonGitDir } from "../registry.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function repo(): Promise<string> {
  const dir = await initRepo({ prefix: "session-lifecycle-" });
  dirs.push(dir);
  await gitExec(dir, ["commit", "--allow-empty", "-m", "base"]);
  return dir;
}

describe("RFC-0054 AC-1 lifecycle vocabulary and legal transitions", () => {
  it("defines the closed state vocabulary", () => {
    expect([...LIFECYCLE_STATES]).toEqual([
      "active",
      "frozen-for-close",
      "ready-to-integrate",
      "blocked",
      "integrating",
      "integrated",
      "parked",
      "discarded",
    ]);
  });

  it("admits the legal transition edges and refuses illegal ones", () => {
    expect(legalTransition("active", "frozen-for-close")).toBe(true);
    expect(legalTransition("frozen-for-close", "ready-to-integrate")).toBe(true);
    expect(legalTransition("ready-to-integrate", "integrating")).toBe(true);
    expect(legalTransition("integrating", "integrated")).toBe(true);
    expect(legalTransition("integrating", "blocked")).toBe(true);
    expect(legalTransition("integrated", "active")).toBe(false);
    expect(legalTransition("parked", "active")).toBe(false);
    expect(legalTransition("discarded", "active")).toBe(false);
    expect(legalTransition("active", "integrated")).toBe(false);
    expect(legalTransition("ready-to-integrate", "integrated")).toBe(false);
  });

  it("terminal states retain no outgoing automation edges", () => {
    for (const terminal of ["integrated", "parked", "discarded"] as const) {
      for (const target of LIFECYCLE_STATES) {
        expect(legalTransition(terminal, target)).toBe(false);
      }
    }
  });
});

describe("RFC-0054 AC-2 freeze-time close manifest", () => {
  it("persists branch, head sha, status fingerprint, dirty inventory hash, actor, and evidence requirements", async () => {
    const dir = await repo();
    await mkdir(join(dir, "docs"), { recursive: true });
    await writeFile(join(dir, "docs/untracked-note.md"), "note\n");
    const common = await commonGitDir(ambientIo, dir);
    const branch = "auto/session-261216-01-close";
    await transitionLifecycle(ambientIo, common, {
      branch,
      to: "active",
      actor: "operator:test",
    });
    const manifest = await captureCloseManifest(ambientIo, dir, {
      actor: "operator:test",
      evidenceRequirements: [{ rfcId: "RFC-0081", kind: "independent-review" }],
    });
    await transitionLifecycle(ambientIo, common, {
      branch,
      to: "frozen-for-close",
      actor: "operator:test",
      manifest,
      detail: "freeze for close",
    });

    const record = await readLifecycle(ambientIo, common, branch);
    expect(record).not.toBeNull();
    expect(record!.state).toBe("frozen-for-close");
    expect(record!.manifest).toBeDefined();
    expect(record!.manifest!.headSha).toMatch(/^[0-9a-f]{40}$/);
    expect(record!.manifest!.statusFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(record!.manifest!.dirtyInventoryHash).toMatch(/^[0-9a-f]{64}$/);
    expect(record!.manifest!.dirtyInventory.some((e) => e.path === "docs/untracked-note.md")).toBe(true);
    expect(record!.manifest!.frozenBy).toBe("operator:test");
    expect(record!.manifest!.evidenceRequirements).toEqual([{ rfcId: "RFC-0081", kind: "independent-review" }]);
    expect(record!.history.length).toBe(2);
  }, 30_000);
});

describe("RFC-0054 AC-3 session-changed-after-freeze", () => {
  it("reports the deterministic diagnostic before mutating steps when the worktree changes", async () => {
    const dir = await repo();
    const manifest = await captureCloseManifest(ambientIo, dir, {
      actor: "operator:test",
      evidenceRequirements: [],
    });
    expect((await evaluateCloseManifest(ambientIo, dir, manifest)).unchanged).toBe(true);

    await writeFile(join(dir, "new-file.txt"), "mutation\n");
    const evaluation = await evaluateCloseManifest(ambientIo, dir, manifest);
    expect(evaluation.unchanged).toBe(false);
    expect(evaluation.diagnostic).not.toBeNull();
    expect(evaluation.diagnostic!.ruleId).toBe("SESSION-CLOSE-01");
    expect(evaluation.diagnostic!.message).toContain("session-changed-after-freeze");
    expect(evaluation.changedInputs).toContain("status-fingerprint");
  }, 30_000);

  it("a new commit after freeze changes the head input", async () => {
    const dir = await repo();
    const manifest = await captureCloseManifest(ambientIo, dir, {
      actor: "operator:test",
      evidenceRequirements: [],
    });
    await writeFile(join(dir, "committed.txt"), "content\n");
    await gitExec(dir, ["add", "committed.txt"]);
    await gitExec(dir, ["commit", "-m", "post-freeze commit"]);
    const evaluation = await evaluateCloseManifest(ambientIo, dir, manifest);
    expect(evaluation.unchanged).toBe(false);
    expect(evaluation.changedInputs).toContain("head");
  }, 30_000);
});

describe("RFC-0054 AC-4 lifecycle classification", () => {
  it("pre-migration sessions classify active without rewriting history", () => {
    const classified = classifyLifecycle(null);
    expect(classified.state).toBe("active");
    expect(classified.migrated).toBe(false);
    expect(classified.terminal).toBe(false);
  });

  it("terminal states classify as terminal", () => {
    for (const state of ["integrated", "parked", "discarded"] as const) {
      const classified = classifyLifecycle({
        schema: "forge/session-lifecycle@1",
        branch: "auto/x",
        state,
        enteredAt: "2026-12-16T00:00:00Z",
        actor: "operator:test",
        history: [],
      });
      expect(classified.terminal).toBe(true);
      expect(classified.migrated).toBe(true);
    }
  });
});
