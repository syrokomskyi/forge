import { test, expect, describe } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { runRfcCreate } from "./handlers/list-create.ts";
import { runAdrCreate } from "../adr/handlers/list-create.ts";
import { ambientIo } from "../../src/utils/io.ts";
import type { ForgeRuntimeContext } from "../../src/types.ts";

const RFC_TEMPLATE = `---
id: RFC-0000
title: "Template"
kind: command
scope: workspace
createdAt: YYYY-MM-DD
updatedAt: YYYY-MM-DD
satisfies: []
---

# RFC-0000: Template
`;

const ADR_TEMPLATE = `---
id: ADR-0000
title: "Template"
status: proposed
scope: package
decider: architecture
createdAt: YYYY-MM-DD
updatedAt: YYYY-MM-DD
implementedAt:
closedAt:
supersedes: []
supersededBy:
related: []
reviewers: []
---

# ADR-0000: Template
`;

const context = (workspaceRoot: string, io?: typeof ambientIo): ForgeRuntimeContext =>
  ({
    workspaceRoot,
    io,
    logger: {
      info: () => {},
      success: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {},
    },
    outputFormat: "json",
    dryRun: false,
  }) as unknown as ForgeRuntimeContext;

async function git(cwd: string, ...args: string[]): Promise<void> {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

async function seedRepository(root: string): Promise<void> {
  await git(root, "init", "-b", "develop");
  await git(root, "config", "user.email", "test@example.com");
  await git(root, "config", "user.name", "Test");
  await fs.mkdir(path.join(root, "docs", "rfcs"), { recursive: true });
  await fs.mkdir(path.join(root, "docs", "adrs"), { recursive: true });
  await fs.writeFile(path.join(root, "docs", "rfcs", "rfc-0000-template.md"), RFC_TEMPLATE);
  await fs.writeFile(path.join(root, "docs", "adrs", "adr-0000-template.md"), ADR_TEMPLATE);
  await git(root, "add", "-A");
  await git(root, "commit", "-m", "seed governance templates");
}

async function addSessionWorktree(root: string, name: string): Promise<string> {
  const worktree = path.join(root, `../${path.basename(root)}-${name}`);
  await git(root, "worktree", "add", "-b", name, worktree, "develop");
  return worktree;
}

describe("RFC-0028 governance creation allocation", () => {
  test("linked worktrees serialize RFC and ADR claims before materialization", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "governance-create-"));
    const worktrees: string[] = [];
    try {
      await seedRepository(root);
      const a = await addSessionWorktree(root, "session-a");
      const b = await addSessionWorktree(root, "session-b");
      worktrees.push(a, b);

      const [rfcA, rfcB, adrA, adrB] = await Promise.all([
        runRfcCreate(
          { flags: { title: "First RFC", kind: "command", scope: "workspace" } } as never,
          context(a),
        ),
        runRfcCreate(
          { flags: { title: "Second RFC", kind: "command", scope: "workspace" } } as never,
          context(b),
        ),
        runAdrCreate({ flags: { title: "First ADR" } } as never, context(a)),
        runAdrCreate({ flags: { title: "Second ADR" } } as never, context(b)),
      ]);

      const rfcIds = [(rfcA.data as { id: string }).id, (rfcB.data as { id: string }).id];
      const adrIds = [(adrA.data as { id: string }).id, (adrB.data as { id: string }).id];
      expect(new Set(rfcIds).size).toBe(2);
      expect(new Set(adrIds).size).toBe(2);
      expect(rfcIds.sort()).toEqual(["RFC-0001", "RFC-0002"]);
      expect(adrIds.sort()).toEqual(["ADR-0001", "ADR-0002"]);
    } finally {
      for (const worktree of worktrees) {
        await git(root, "worktree", "remove", "--force", worktree).catch(() => {});
      }
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("missing shared git allocation evidence refuses RFC and ADR materialization", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "governance-create-no-git-"));
    try {
      await fs.mkdir(path.join(root, "docs", "rfcs"), { recursive: true });
      await fs.mkdir(path.join(root, "docs", "adrs"), { recursive: true });
      await fs.writeFile(path.join(root, "docs", "rfcs", "rfc-0000-template.md"), RFC_TEMPLATE);
      await fs.writeFile(path.join(root, "docs", "adrs", "adr-0000-template.md"), ADR_TEMPLATE);

      await expect(
        runRfcCreate(
          { flags: { title: "Unreserved RFC", kind: "command", scope: "workspace" } } as never,
          context(root),
        ),
      ).rejects.toThrow(/shared governance id allocation.*failed closed/i);
      await expect(
        runAdrCreate({ flags: { title: "Unreserved ADR" } } as never, context(root)),
      ).rejects.toThrow(/shared governance id allocation.*failed closed/i);

      expect((await fs.readdir(path.join(root, "docs", "rfcs"))).filter((name) => name.endsWith(".md")))
        .toEqual(["rfc-0000-template.md"]);
      expect((await fs.readdir(path.join(root, "docs", "adrs"))).filter((name) => name.endsWith(".md")))
        .toEqual(["adr-0000-template.md"]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("reservation remains fail-closed and retained when exclusive materialization fails", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "governance-create-write-fail-"));
    try {
      await seedRepository(root);
      const io = {
        ...ambientIo,
        writeFileExclusive: async () => {
          throw new Error("simulated exclusive write failure");
        },
      };

      await expect(
        runRfcCreate(
          { flags: { title: "Failed RFC", kind: "command", scope: "workspace" } } as never,
          context(root, io),
        ),
      ).rejects.toThrow(/allocation claim retained for reconciliation.*simulated exclusive write failure/);
      await expect(
        runAdrCreate(
          { flags: { title: "Failed ADR" } } as never,
          context(root, io),
        ),
      ).rejects.toThrow(/simulated exclusive write failure/);

      const reservations = path.join(root, ".git", "forge", "rfc-reservations.yaml");
      const retained = await fs.readFile(reservations, "utf8");
      expect(retained).toMatch(/kind: rfc\n\s+id: 1/);
      expect(retained).toMatch(/kind: adr\n\s+id: 1/);
      expect((await fs.readdir(path.join(root, "docs", "rfcs"))).filter((name) => name.endsWith(".md")))
        .toEqual(["rfc-0000-template.md"]);
      expect((await fs.readdir(path.join(root, "docs", "adrs"))).filter((name) => name.endsWith(".md")))
        .toEqual(["adr-0000-template.md"]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });


  test("post-publication frozen write rejection retains the reservation instead of duplicating an id", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "governance-create-postpublish-"));
    const worktrees: string[] = [];
    try {
      await seedRepository(root);
      const a = await addSessionWorktree(root, "session-a");
      const b = await addSessionWorktree(root, "session-b");
      worktrees.push(a, b);
      const failingIo = {
        ...ambientIo,
        writeFileExclusive: async (file: string, content: string) => {
          await ambientIo.writeFileExclusive(file, content);
          throw Object.freeze(new Error("simulated post-publication failure"));
        },
      };

      await expect(
        runRfcCreate(
          { flags: { title: "Ambiguous RFC", kind: "command", scope: "workspace" } } as never,
          context(a, failingIo),
        ),
      ).rejects.toThrow(/reservation retained for reconciliation/);
      await expect(
        runAdrCreate({ flags: { title: "Ambiguous ADR" } } as never, context(a, failingIo)),
      ).rejects.toThrow(/reservation retained for reconciliation/);

      const rfcB = await runRfcCreate(
        { flags: { title: "Different RFC", kind: "command", scope: "workspace" } } as never,
        context(b),
      );
      const adrB = await runAdrCreate({ flags: { title: "Different ADR" } } as never, context(b));
      expect((rfcB.data as { id: string }).id).toBe("RFC-0002");
      expect((adrB.data as { id: string }).id).toBe("ADR-0002");
      expect((await fs.readdir(path.join(a, "docs", "rfcs"))).some((name) => name.startsWith("rfc-0001-"))).toBe(true);
      expect((await fs.readdir(path.join(a, "docs", "adrs"))).some((name) => name.startsWith("adr-0001-"))).toBe(true);
      const reservations = await fs.readFile(path.join(root, ".git", "forge", "rfc-reservations.yaml"), "utf8");
      expect(reservations).toMatch(/kind: rfc\n\s+id: 1/);
      expect(reservations).toMatch(/kind: adr\n\s+id: 1/);
    } finally {
      for (const worktree of worktrees) {
        await git(root, "worktree", "remove", "--force", worktree).catch(() => {});
      }
      await fs.rm(root, { recursive: true, force: true });
    }
  });

});
