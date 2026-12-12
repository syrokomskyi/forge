/*
<MODULE_CONTRACT>
<purpose>RFC-1306: the CLI-registry invoke port — name resolution, result shaping, error containment.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ambientIo } from "./utils/io.ts";
import { readTelemetryEvents } from "./telemetry/store.ts";
import { createRegistryInvoke } from "./registry-invoke.ts";
import type { ForgeCommandDefinition, ForgeRuntimeContext } from "./types.ts";

const def = (name: string, execute: ForgeCommandDefinition["execute"]) =>
  ({
    name,
    description: name,
    scope: "workspace",
    mutatesState: false,
    flags: {},
    execute,
  }) as unknown as ForgeCommandDefinition;

const registry = (defs: ForgeCommandDefinition[]) => {
  const m = new Map(defs.map((d) => [d.name, d]));
  return { getCommand: (n: string) => m.get(n) };
};
const ctx = { workspaceRoot: "/ws" } as unknown as ForgeRuntimeContext;

describe("createRegistryInvoke", () => {

  it("records caller-visible timeout as the single terminal command outcome", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "invoke-timeout-telemetry-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: root });
      writeFileSync(path.join(root, "forge.yaml"), "schema: forge/config@1\nproject:\n  name: forge\n");
      const timedCtx = { ...ctx, workspaceRoot: root, io: ambientIo } as unknown as ForgeRuntimeContext;
      const invoke = createRegistryInvoke(
        registry([
          def("slow.telemetry", async () => {
            await new Promise((resolve) => setTimeout(resolve, 100));
            return { exitCode: 0 };
          }),
        ]),
        () => timedCtx,
      );
      const result = await invoke("slow.telemetry", {}, { timeoutMs: 5 });
      expect(result.timedOut).toBe(true);
      const read = await readTelemetryEvents(ambientIo, path.join(root, ".git"));
      const events = read.events.filter((event) => event.kind === "command" && event.payload?.["commandName"] === "slow.telemetry");
      expect(events.map((event) => event.phase)).toEqual(["started", "failed"]);
      expect(events[1]?.outcome).toBe("timeout");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not write rule counters for an inherited dry-run context", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "invoke-counter-dryrun-"));
    try {
      const command = {...def("fixture.check", async () => ({exitCode: 1, data: {diagnostics: [{ruleId: "FIXTURE-01"}]}})), contract: "fixture", rules: [{id: "FIXTURE-01", severity: "error" as const}]};
      const context = {...ctx, workspaceRoot: root, io: ambientIo, dryRun: true};
      const invoke = createRegistryInvoke(registry([command]), () => context);
      await invoke("fixture.check");
      const file = path.join(root, "docs/.index/checks/counters.jsonl");
      expect(existsSync(file)).toBe(false);
      context.dryRun = false;
      await invoke("fixture.check");
      expect(existsSync(file)).toBe(true);
    } finally { rmSync(root, {recursive: true, force: true}); }
  });

  it("runs the named command with the given flags and the caller context", async () => {
    let seen: unknown;
    const invoke = createRegistryInvoke(
      registry([
        def("rfc.validate", async (input, c) => {
          seen = { flags: input.flags, root: c.workspaceRoot };
          return {
            exitCode: 0,
            summary: "ok",
            data: { n: 1 },
            filesModified: ["out.txt"],
          };
        }),
      ]),
      () => ctx,
    );
    expect(await invoke("rfc.validate", { id: "RFC-1" })).toEqual({
      exitCode: 0,
      ok: true,
      summary: "ok",
      data: { n: 1 },
      filesModified: ["out.txt"],
    });
    expect(seen).toEqual({ flags: { id: "RFC-1" }, root: "/ws" });
  });

  it("resolves bare names to forge.-prefixed core commands", async () => {
    const invoke = createRegistryInvoke(
      registry([def("forge.doctor", async () => ({ exitCode: 2 }))]),
      () => ctx,
    );
    expect(await invoke("doctor")).toEqual({ exitCode: 2, ok: false });
  });

  it("times out a child after the explicit invocation budget", async () => {
    const invoke = createRegistryInvoke(
      registry([
        def("slow", async () => {
          await new Promise((resolve) => setTimeout(resolve, 100));
          return { exitCode: 0 };
        }),
      ]),
      () => ctx,
    );
    const result = await invoke("slow", {}, { timeoutMs: 5 });
    expect(result).toMatchObject({ exitCode: 1, ok: false, timedOut: true });
    expect(result.summary).toContain("timed out after 5ms");
  });

  it("uses command timeout metadata as the default invocation budget", async () => {
    const slow = def("slow.default", async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { exitCode: 0 };
    });
    slow.timeoutMs = 5;
    const invoke = createRegistryInvoke(registry([slow]), () => ctx);
    const result = await invoke("slow.default");
    expect(result.timedOut).toBe(true);
    expect(result.ok).toBe(false);
  });

  it("lets fast children return normally when a budget is present", async () => {
    const invoke = createRegistryInvoke(
      registry([
        def("fast", async () => ({ exitCode: 0, summary: "fast ok" })),
      ]),
      () => ctx,
    );
    await expect(invoke("fast", {}, { timeoutMs: 100 })).resolves.toEqual({
      exitCode: 0,
      ok: true,
      summary: "fast ok",
    });
  });

  it("reports unknown commands and contains thrown errors", async () => {
    const invoke = createRegistryInvoke(
      registry([
        def("boom", async () => {
          throw new Error("kaput");
        }),
      ]),
      () => ctx,
    );
    expect((await invoke("nope")).summary).toContain("unknown command nope");
    const r = await invoke("boom");
    expect(r.ok).toBe(false);
    expect(r.summary).toContain("kaput");
  });
});
