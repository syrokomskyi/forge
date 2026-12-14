/*
<MODULE_CONTRACT>
<purpose>RFC-0050 automatic command lifecycle telemetry capture tests.</purpose>
<non-goals><item>No CLI argument parsing or command implementation coverage.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0050: cover automatic command lifecycle capture and parent correlation</item></CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { ambientIo } from "../utils/io.ts";
import { captureCommandLifecycle, FORGE_TELEMETRY_INVOCATION_ID_ENV, FORGE_TELEMETRY_TRACE_ID_ENV } from "./capture.ts";
import { appendTelemetryWithinBudget } from "./producer.ts";
import { currentTelemetryCorrelationState, runWithTelemetryCorrelation } from "./correlation.ts";
import { readTelemetryEvents } from "./store.ts";

const dirs: string[] = [];
afterEach(() => {
  delete process.env[FORGE_TELEMETRY_INVOCATION_ID_ENV];
  delete process.env[FORGE_TELEMETRY_TRACE_ID_ENV];
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(): string {
  const root = mkdtempSync(path.join(tmpdir(), "telemetry-capture-"));
  dirs.push(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  writeFileSync(path.join(root, "forge.yaml"), "schema: forge/config@1\nproject:\n  name: forge\n");
  return root;
}

async function captured(root: string) {
  const common = path.join(root, ".git");
  const read = await readTelemetryEvents(ambientIo, common);
  expect(read.errors).toEqual([]);
  expect(read.malformedLines).toBe(0);
  return read.events.filter((event) => event.kind === "command");
}

describe("captureCommandLifecycle", () => {
  test("emits correlated started/finished metadata without raw argv", async () => {
    const root = fixture();
    const result = await captureCommandLifecycle({
      io: ambientIo,
      cwd: root,
      commandName: "example.command",
      argvCount: 3,
      dryRun: false,
      outputFormat: "json",
      execute: async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return { exitCode: 0, summary: "ok" };
      },
    });
    expect(result).toEqual({ exitCode: 0, summary: "ok" });
    const events = await captured(root);
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.phase)).toEqual(["started", "finished"]);
    expect(events[0]?.invocationId).toBe(events[1]?.invocationId);
    expect(events[0]?.traceId).toBe(events[1]?.traceId);
    expect(events[1]?.payload?.["commandName"]).toBe("example.command");
    expect(events[1]?.payload?.["argvCount"]).toBe(3);
    expect(events[1]?.usage.find((usage) => usage.name === "durationMs")?.semantic).toBe("duration");
    const overhead = events[1]?.usage.find((usage) => usage.name === "telemetryPreTerminalOverheadMs");
    expect(overhead?.unit).toBe("ms");
    // The relation to durationMs is not portable timing evidence: on Windows
    // CI a short 30 ms command can incur more filesystem/telemetry overhead
    // than the command body itself. The contract is that overhead is measured
    // as a finite non-negative millisecond value; aggregate ratio gating lives
    // in the telemetry report surface.
    expect(overhead?.value).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(overhead?.value)).toBe(true);
    expect(JSON.stringify(events)).not.toContain("--secret");
  });

  test("threads parent command invocation identity through capture context", async () => {
    const root = fixture();
    const parentId = randomUUID();
    process.env[FORGE_TELEMETRY_INVOCATION_ID_ENV] = parentId;
    process.env[FORGE_TELEMETRY_TRACE_ID_ENV] = "trace-parent";
    await captureCommandLifecycle({
      io: ambientIo,
      cwd: root,
      commandName: "child.command",
      argvCount: 0,
      execute: async () => ({ exitCode: 0 }),
    });
    const events = await captured(root);
    expect(events[0]?.parentInvocationId).toBe(parentId);
    expect(events[0]?.traceId).toBe("trace-parent");
    expect(process.env[FORGE_TELEMETRY_INVOCATION_ID_ENV]).toBe(parentId);
    expect(process.env[FORGE_TELEMETRY_TRACE_ID_ENV]).toBe("trace-parent");
  });

  test("nested capture uses async-local parent identity rather than mutable global environment", async () => {
    const root = fixture();
    await captureCommandLifecycle({
      io: ambientIo,
      cwd: root,
      commandName: "outer.command",
      argvCount: 0,
      execute: async () => {
        await captureCommandLifecycle({
          io: ambientIo,
          cwd: root,
          commandName: "inner.command",
          argvCount: 0,
          execute: async () => ({ exitCode: 0 }),
        });
        return { exitCode: 0 };
      },
    });
    const events = await captured(root);
    const outer = events.find((event) => event.payload?.["commandName"] === "outer.command" && event.phase === "started");
    const inner = events.find((event) => event.payload?.["commandName"] === "inner.command" && event.phase === "started");
    expect(inner?.parentInvocationId).toBe(outer?.invocationId);
    expect(inner?.traceId).toBe(outer?.traceId);
  });


  test("budget-exhausted lifecycle writes are exempt but measured without failing the command", async () => {
    const root = fixture();
    const warnings: string[] = [];
    const result = await runWithTelemetryCorrelation({ invocationId: "parent", traceId: "trace", captureBudget: { consumedMs: 250, budgetMs: 250 } }, async () =>
      captureCommandLifecycle({
        io: ambientIo,
        cwd: root,
        commandName: "budgeted.command",
        argvCount: 0,
        warn: (message) => warnings.push(message),
        execute: async () => ({ exitCode: 0 }),
      }),
    );
    expect(result).toEqual({ exitCode: 0 });
    // RFC-0050: lifecycle events are always captured; the budget shapes only
    // high-frequency telemetry. Exempt writes must not surface exhaustion warnings.
    expect(warnings.some((warning) => warning.includes("capture overhead budget exhausted"))).toBe(false);
    const events = await captured(root);
    expect(events.some((event) => event.payload?.["commandName"] === "budgeted.command" && event.phase === "started")).toBe(true);
    expect(events.some((event) => event.payload?.["commandName"] === "budgeted.command" && event.phase === "finished")).toBe(true);
  });


  test("budget-skipped high-frequency events are flushed as telemetry-health metadata at the terminal boundary", async () => {
    const root = fixture();
    await runWithTelemetryCorrelation({ invocationId: "parent", traceId: "trace", captureBudget: { consumedMs: 250, budgetMs: 250 } }, async () =>
      captureCommandLifecycle({
        io: ambientIo,
        cwd: root,
        commandName: "skip.accounting",
        argvCount: 0,
        execute: async () => {
          // The shared budget is already exhausted: this high-frequency write is
          // skipped, and the skip must survive as durable health metadata even
          // though the skip moment itself cannot afford a write (RFC-0050 AC-5).
          const toolEvent = {
            schema: "forge/telemetry-event@1" as const,
            eventId: randomUUID(),
            kind: "tool" as const,
            phase: "completed" as const,
            at: new Date().toISOString(),
            product: "forge",
            traceId: "trace",
            invocationId: "parent",
            actor: { type: "forge" as const, name: "test" },
            outcome: "success" as const,
            usage: [],
            artifacts: [],
            redaction: "metadata-only" as const,
            payload: {},
          };
          const skipped = await appendTelemetryWithinBudget(ambientIo, root, [toolEvent, { ...toolEvent, eventId: randomUUID() }]);
          expect(skipped.written).toBe(0);
          expect(skipped.warning).toContain("budget exhausted");
          return { exitCode: 0 };
        },
      }),
    );
    // captured() filters to command-kind events only; the health accounting
    // under test needs the unfiltered read.
    const directRead = await readTelemetryEvents(ambientIo, path.join(root, ".git"));
    const events = directRead.events;
    const health = events.filter((event) => event.kind === "telemetry-health" && event.payload?.["reasonClass"] === "capture-dropped");
    expect(health.length).toBe(1);
    expect(health[0]?.usage?.find((measurement) => measurement.name === "skippedTelemetryEvents")?.value).toBe(2);
    expect(health[0]?.invocationId).toBe(events.find((event) => event.payload?.["commandName"] === "skip.accounting" && event.phase === "finished")?.invocationId);
  });

  test("skip accounting is flush-and-reset across nested terminal boundaries", async () => {
    const root = fixture();
    await captureCommandLifecycle({
      io: ambientIo,
      cwd: root,
      commandName: "outer.flush",
      argvCount: 0,
      execute: async () => {
        const toolEvent = {
          schema: "forge/telemetry-event@1" as const,
          eventId: randomUUID(),
          kind: "tool" as const,
          phase: "completed" as const,
          at: new Date().toISOString(),
          product: "forge",
          traceId: "trace",
          invocationId: "x",
          actor: { type: "forge" as const, name: "test" },
          outcome: "success" as const,
          usage: [],
          artifacts: [],
          redaction: "metadata-only" as const,
          payload: {},
        };
        // Force exhaustion inside the inner command only, then verify the inner
        // terminal flushes exactly one health event and the outer terminal does
        // not double-report the same skips.
        await captureCommandLifecycle({
          io: ambientIo,
          cwd: root,
          commandName: "inner.flush",
          argvCount: 0,
          execute: async () => {
            const budget = currentTelemetryCorrelationState()?.captureBudget;
            if (budget !== undefined) budget.consumedMs = budget.budgetMs;
            await appendTelemetryWithinBudget(ambientIo, root, [toolEvent]);
            return { exitCode: 0 };
          },
        });
        return { exitCode: 0 };
      },
    });
    const directRead = await readTelemetryEvents(ambientIo, path.join(root, ".git"));
    const events = directRead.events;
    const health = events.filter((event) => event.kind === "telemetry-health" && event.payload?.["reasonClass"] === "capture-dropped");
    expect(health.length).toBe(1);
    expect(health[0]?.usage?.find((measurement) => measurement.name === "skippedTelemetryEvents")?.value).toBe(1);
  });


  test("writes terminal telemetry after a command deletes its own linked worktree", async () => {
    const base = mkdtempSync(path.join(tmpdir(), "telemetry-self-teardown-"));
    dirs.push(base);
    const primary = path.join(base, "primary");
    const linked = path.join(base, "linked");
    mkdirSync(primary);
    execFileSync("git", ["init", "-q"], { cwd: primary });
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "init"], { cwd: primary });
    execFileSync("git", ["worktree", "add", "-q", "-b", "wt", linked], { cwd: primary });
    writeFileSync(path.join(linked, "forge.yaml"), "schema: forge/config@1\nproject:\n  name: forge\n");
    const result = await captureCommandLifecycle({
      io: ambientIo,
      cwd: linked,
      commandName: "self.teardown",
      argvCount: 0,
      execute: async () => {
        rmSync(linked, { recursive: true, force: true });
        return { exitCode: 0 };
      },
    });
    expect(result).toEqual({ exitCode: 0 });
    const read = await readTelemetryEvents(ambientIo, path.join(primary, ".git"));
    const events = read.events.filter((event) => event.kind === "command" && event.payload?.["commandName"] === "self.teardown");
    expect(events.map((event) => event.phase)).toEqual(["started", "finished"]);
    expect(events[1]?.outcome).toBe("success");
    expect(read.malformedLines).toBe(0);
  });

  test("emits failed terminal telemetry when command execution throws", async () => {
    const root = fixture();
    await expect(captureCommandLifecycle({
      io: ambientIo,
      cwd: root,
      commandName: "failing.command",
      argvCount: 0,
      execute: async () => { throw new Error("boom"); },
    })).rejects.toThrow("boom");
    const events = await captured(root);
    expect(events).toHaveLength(2);
    expect(events[1]?.phase).toBe("failed");
    expect(events[1]?.outcome).toBe("failure");
    expect(events[1]?.payload?.["exitCode"]).toBe(1);
  });
});
