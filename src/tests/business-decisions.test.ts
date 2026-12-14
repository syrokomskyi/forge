/*
<MODULE_CONTRACT>
<purpose>AC-8 (RFC-0045 phase 3): when an orchestration task blocks on an
operator decision, the blocking state is recoverable from committed decision
records alone — decision windows are records, not conversation.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { afterEach, describe, expect, test } from "vitest";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync, execSync } from "node:child_process";

import { runBusinessDecisionCreate, runBusinessDecisionResolve, runBusinessDecisionList } from "../business/decisions.ts";
import { createForgeBusinessModule } from "../../os/business/business.module.ts";
import { resolveCliFlags } from "../cli-flags.ts";
import type { ForgeRuntimeContext } from "../types.ts";

let root: string;

const context = (): ForgeRuntimeContext => ({
  workspaceRoot: root,
  dryRun: false,
  logger: {
    info: () => {},
    warn: () => {},
    error: () => {},
    success: () => {},
    section: () => {},
    getEvents: () => [],
  } as never,
  outputFormat: "json",
  io: undefined as never,
});

const MANIFEST = `schema: forge/config@1
business:
  schema: forge/business@1
  role: business-control-plane
  mode: direct
  forgeVersion: 11.0.0
  productsDir: products
  roster: system/business-products.yaml
`;

async function seed() {
  root = await mkdtemp(join(tmpdir(), "bizdec-"));
  execFileSync("git", ["init", "-b", "develop"], { cwd: root, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: root });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: root });
  await mkdir(join(root, "system"), { recursive: true });
  await writeFile(join(root, "forge.yaml"), MANIFEST, "utf8");
  await writeFile(
    join(root, "system", "business-products.yaml"),
    "schema: forge/business-roster@1\nproducts: []\n",
    "utf8",
  );
  execFileSync("git", ["add", "-A"], { cwd: root });
  execFileSync("git", ["commit", "-qm", "seed"], { cwd: root, stdio: "ignore" });
}

afterEach(async () => {
  // Tests that exercise the CLI seam rather than the handler fixture never
  // seed — root stays undefined for them.
  if (root) await rm(root, { recursive: true, force: true });
});

describe("AC-8: serializable operator decision records", () => {
  test("CLI seam: the real module declaration parses repeated --option into a list", async () => {
    // Regression pin for the 2026-12-10 integration gap: the handler reads
    // flagList("option") while the module declared kind "string", so the
    // kernel refused repeated --option before execution — the documented
    // "repeatable" contract was unreachable through the real CLI, and the
    // handler-level tests never saw it because they pass arrays directly.
    // This pin exercises the REAL module declaration through the kernel
    // parser exactly the way bin/cli.ts does.
    const module = await createForgeBusinessModule();
    const create = module.commands.find((c) => c.name === "business.decision.create");
    expect(create).toBeDefined();
    expect(create?.flags?.option?.kind).toBe("string[]");
    const parsed = resolveCliFlags(
      ["--id", "D-0001", "--question", "q?", "--option", "keep:keep", "--option", "retire:retire"],
      create as never,
    );
    expect(parsed.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(parsed.flags["option"]).toEqual(["keep:keep", "retire:retire"]);
  });

  test("create writes a committed-shape decision record recoverable from files alone", async () => {
    await seed();
    const created = await runBusinessDecisionCreate(
      {
        flags: {
          id: "D-0001",
          question: "Retire the verbund hub?",
          option: ["keep:keep the hub read-only", "retire:record retirement and archive"],
          "resolution-path": "operator",
        },
      } as never,
      context(),
    );
    expect(created.exitCode, JSON.stringify(created.data)).toBe(0);
    // Recovery from committed files alone: a fresh list in a new invocation
    // reads the pending blocking state without any session memory.
    const listed = await runBusinessDecisionList({ flags: {} } as never, context());
    const records = (listed.data as { records?: Array<{ id?: string; resolved?: boolean }> })?.records ?? [];
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ id: "D-0001", resolved: false });
  });

  test("resolve writes the resolution into the record and blocking state clears from files alone", async () => {
    await seed();
    await runBusinessDecisionCreate(
      {
        flags: {
          id: "D-0001",
          question: "Retire the verbund hub?",
          option: ["keep:keep the hub read-only", "retire:record retirement and archive"],
          "resolution-path": "operator",
        },
      } as never,
      context(),
    );
    const resolved = await runBusinessDecisionResolve(
      { flags: { id: "D-0001", choice: "retire", by: "operator", rationale: "split-brain risk" } } as never,
      context(),
    );
    expect(resolved.exitCode, JSON.stringify(resolved.data)).toBe(0);
    const listed = await runBusinessDecisionList({ flags: {} } as never, context());
    const records = (listed.data as { records?: Array<{ id?: string; resolved?: boolean; resolution?: { choice?: string } }> })?.records ?? [];
    expect(records[0]).toMatchObject({ id: "D-0001", resolved: true });
    expect(records[0]?.resolution?.choice).toBe("retire");
  });

  test("resolve refuses a choice outside the declared options", async () => {
    await seed();
    await runBusinessDecisionCreate(
      {
        flags: {
          id: "D-0001",
          question: "Retire the verbund hub?",
          option: ["keep:keep the hub read-only"],
          "resolution-path": "operator",
        },
      } as never,
      context(),
    );
    const resolved = await runBusinessDecisionResolve(
      { flags: { id: "D-0001", choice: "nonexistent", by: "operator" } } as never,
      context(),
    );
    expect(resolved.exitCode).toBe(1);
  });

  test("resolve refuses an already-resolved record — append-only integrity (round-0)", async () => {
    await seed();
    const flags = {
      id: "D-0001",
      question: "q?",
      option: ["a:x", "b:y"],
      "resolution-path": "operator",
    };
    await runBusinessDecisionCreate({ flags } as never, context());
    await runBusinessDecisionResolve({ flags: { id: "D-0001", choice: "a", by: "op" } } as never, context());
    const second = await runBusinessDecisionResolve({ flags: { id: "D-0001", choice: "b", by: "op" } } as never, context());
    expect(second.exitCode).toBe(1);
    // And the original resolution survives untouched.
    const listed = await runBusinessDecisionList({ flags: {} } as never, context());
    const records = (listed.data as { records?: Array<{ resolution?: { choice?: string } }> })?.records ?? [];
    expect(records[0]?.resolution?.choice).toBe("a");
  });

  test("a malformed record surfaces as unresolved in list — never silently clean (round-0)", async () => {
    await seed();
    await mkdir(join(root, "system", "decisions"), { recursive: true });
    await writeFile(join(root, "system", "decisions", "D-0007.yaml"), "schema: forge/decision-record@1\nid: [broken", "utf8");
    const listed = await runBusinessDecisionList({ flags: {} } as never, context());
    const records = (listed.data as { records?: Array<{ id?: string; resolved?: boolean }> })?.records ?? [];
    const phantom = records.find((r) => r.id === "D-0007");
    expect(phantom, JSON.stringify(listed.data)).toBeTruthy();
    expect(phantom?.resolved).toBe(false);
    // Uninterpretable blocking state is never a clean recovery verdict.
    expect(listed.exitCode).toBe(1);
    expect((listed.data as { status?: string }).status).toBe("fail");
  });

  test("create refuses to overwrite a malformed record (round-0)", async () => {
    await seed();
    await mkdir(join(root, "system", "decisions"), { recursive: true });
    await writeFile(join(root, "system", "decisions", "D-0007.yaml"), "not: a decision record\n", "utf8");
    const created = await runBusinessDecisionCreate(
      { flags: { id: "D-0007", question: "q?", option: ["a:x"], "resolution-path": "operator" } } as never,
      context(),
    );
    expect(created.exitCode).toBe(1);
    const diagnostics = (created.data as { diagnostics?: Array<{ ruleId?: string }> })?.diagnostics ?? [];
    expect(diagnostics.some((d) => d.ruleId === "BIZ-DEC-07"), JSON.stringify(created.data)).toBe(true);
  });

  test("a path-shaped id is refused typed before any path construction (round-0/round-8)", async () => {
    await seed();
    const refused = await runBusinessDecisionResolve(
      { flags: { id: "../../../etc/passwd", choice: "a", by: "op" } } as never, // pkg-health-10: adversarial fixture input — typed traversal rejection is the behavior under test
      context(),
    );
    // Typed refusal, never a thrown exception — the command contract holds
    // even for adversarial input.
    expect(refused.exitCode).toBe(1);
    const diagnostics = (refused.data as { diagnostics?: Array<{ ruleId?: string }> })?.diagnostics ?? [];
    expect(diagnostics.some((d) => d.ruleId === "BIZ-DEC-01"), JSON.stringify(refused.data)).toBe(true);
  });

  test("blocking state is recoverable from COMMITTED decision records alone (AC-8 evidence)", async () => {
    await seed();
    const flags = {
      id: "D-0001",
      question: "q?",
      option: ["a:x", "b:y"],
      "resolution-path": "operator",
    };
    await runBusinessDecisionCreate({ flags } as never, context());
    // AC-8 speaks of committed records — commit the record, then prove
    // recovery reads the committed state (the working tree is irrelevant).
    execFileSync("git", ["add", "-A"], { cwd: root, stdio: "pipe" });
    execFileSync("git", ["commit", "-qm", "record D-0001"], { cwd: root, stdio: "pipe" });
    // Simulate interruption: the working-tree copy is destroyed; recovery
    // restores it from the COMMIT alone — the committed record is the state.
    await rm(join(root, "system", "decisions", "D-0001.yaml"));
    execFileSync("git", ["checkout", "HEAD", "--", "system/decisions/D-0001.yaml"], { cwd: root, stdio: "pipe" });
    const listed = await runBusinessDecisionList({ flags: {} } as never, context());
    const records = (listed.data as { records?: Array<{ id?: string; resolved?: boolean }> })?.records ?? [];
    expect(records.some((r) => r.id === "D-0001" && r.resolved === false), JSON.stringify(listed.data)).toBe(true);
  });

  test("an embedded-id mismatch surfaces as a phantom, not a clean record (round-2)", async () => {
    await seed();
    await mkdir(join(root, "system", "decisions"), { recursive: true });
    await writeFile(
      join(root, "system", "decisions", "D-0009.yaml"),
      "schema: forge/decision-record@1\nid: D-0010\nquestion: q\noptions:\n  - label: a\n    consequence: x\nresolutionPath: operator\ncreatedAt: '2026-12-09T00:00:00Z'\n",
      "utf8",
    );
    const listed = await runBusinessDecisionList({ flags: {} } as never, context());
    const records = (listed.data as { records?: Array<{ id?: string; resolved?: boolean }> })?.records ?? [];
    const phantom = records.find((r) => r.id === "D-0009");
    expect(phantom, JSON.stringify(listed.data)).toBeTruthy();
    expect(phantom?.resolved).toBe(false);
    expect(records.some((r) => r.id === "D-0010")).toBe(false);
  });

  test("create refuses duplicate option labels (round-2)", async () => {
    await seed();
    const created = await runBusinessDecisionCreate(
      { flags: { id: "D-0001", question: "q?", option: ["a:x", "a:y"], "resolution-path": "operator" } } as never,
      context(),
    );
    expect(created.exitCode).toBe(1);
    const diagnostics = (created.data as { diagnostics?: Array<{ ruleId?: string }> })?.diagnostics ?? [];
    expect(diagnostics.some((d) => d.ruleId === "BIZ-DEC-14"), JSON.stringify(created.data)).toBe(true);
  });

  test("a dangling symlink record surfaces as a phantom, never a clean skip (round-4)", async () => {
    await seed();
    await mkdir(join(root, "system", "decisions"), { recursive: true });
    // A dangling symlink: readdir lists the name, but reading ENOENTs. Hiding
    // it would report clean recovery while blocking state is uninterpretable.
    await symlink("nonexistent-target.yaml", join(root, "system", "decisions", "D-0011.yaml"), "file");
    const listed = await runBusinessDecisionList({ flags: {} } as never, context());
    const records = (listed.data as { records?: Array<{ id?: string; resolved?: boolean }> })?.records ?? [];
    const phantom = records.find((r) => r.id === "D-0011");
    expect(phantom, JSON.stringify(listed.data)).toBeTruthy();
    expect(phantom?.resolved).toBe(false);
  });

  test("a lock-creation filesystem failure is not misreported as concurrency (round-4)", async () => {
    await seed();
    const flags = {
      id: "D-0001",
      question: "q?",
      option: ["a:x", "b:y"],
      "resolution-path": "operator",
    };
    await runBusinessDecisionCreate({ flags } as never, context());
    // The lock path's parent made read-only: mkdir fails EACCES, which must
    // surface as a filesystem failure (BIZ-DEC-15), never as concurrency.
    execSync("chmod a-w system/decisions", { cwd: root, stdio: "pipe" });
    try {
      const resolved = await runBusinessDecisionResolve(
        { flags: { id: "D-0001", choice: "a", by: "op" } } as never,
        context(),
      );
      if (process.getuid && process.getuid() !== 0) {
        expect(resolved.exitCode).toBe(1);
        const diagnostics = (resolved.data as { diagnostics?: Array<{ ruleId?: string }> })?.diagnostics ?? [];
        expect(diagnostics.some((d) => d.ruleId === "BIZ-DEC-15"), JSON.stringify(resolved.data)).toBe(true);
      }
    } finally {
      execSync("chmod u+w system/decisions", { cwd: root, stdio: "pipe" });
    }
  });

  test("a symlink to a VALID external record is a phantom — recovery is committed content alone (round-5)", async () => {
    await seed();
    await mkdir(join(root, "system", "decisions"), { recursive: true });
    // The target is a schema-valid record — but it lives outside the decisions
    // directory, so a committed symlink would certify foreign content as
    // recovered blocking state. The entry must surface as malformed phantom.
    await writeFile(
      join(root, "external-record.yaml"),
      "schema: forge/decision-record@1\nid: D-0012\nquestion: q\noptions:\n  - label: a\n    consequence: x\nresolutionPath: operator\ncreatedAt: '2026-12-09T00:00:00Z'\n",
      "utf8",
    );
    await symlink("../../external-record.yaml", join(root, "system", "decisions", "D-0012.yaml"), "file");
    const listed = await runBusinessDecisionList({ flags: {} } as never, context());
    const records = (listed.data as { records?: Array<{ id?: string; resolved?: boolean; question?: string }> })?.records ?? [];
    const entry = records.find((r) => r.id === "D-0012");
    expect(entry, JSON.stringify(listed.data)).toBeTruthy();
    expect(entry?.resolved).toBe(false);
    expect((entry as { phantom?: boolean } | undefined)?.phantom, "must be the phantom, not the external content").toBe(true);
  });

  test("a dangling symlink in the decisionsDir path refuses containment — unprovable authority (round-6)", async () => {
    await seed();
    // system exists as a symlink to nowhere: realpath cannot resolve it, so
    // containment of anything beneath it is unprovable — fail-closed refusal.
    await rm(join(root, "system"), { recursive: true, force: true });
    await symlink(join(root, "nonexistent-warpgogol-nowhere"), join(root, "system"), "junction");
    const listed = await runBusinessDecisionList({ flags: {} } as never, context());
    expect(listed.exitCode).toBe(1);
    const diagnostics = (listed.data as { diagnostics?: Array<{ ruleId?: string }> })?.diagnostics ?? [];
    expect(diagnostics.some((d) => d.ruleId === "BIZ-DEC-11"), JSON.stringify(listed.data)).toBe(true);
  });

  test("create refuses duplicate ids typed", async () => {
    await seed();
    const flags = {
      id: "D-0001",
      question: "q?",
      option: ["a:x"],
      "resolution-path": "operator",
    };
    await runBusinessDecisionCreate({ flags } as never, context());
    const dupe = await runBusinessDecisionCreate({ flags } as never, context());
    expect(dupe.exitCode).toBe(1);
  });
});
