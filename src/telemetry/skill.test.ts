/*
<MODULE_CONTRACT>
<purpose>RFC-0050 shared skill lifecycle telemetry tests.</purpose>
<non-goals><item>No review-dispatch behavior; its handler tests own that integration.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0050: cover shared skill lifecycle capture</item></CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { ambientIo } from "../utils/io.ts";
import { captureCommandLifecycle } from "./capture.ts";
import { captureSkillLifecycle } from "./skill.ts";
import { readTelemetryEvents } from "./store.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(): string {
  const root = mkdtempSync(path.join(tmpdir(), "telemetry-skill-"));
  dirs.push(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  writeFileSync(path.join(root, "forge.yaml"), "schema: forge/config@1\nproject:\n  name: forge\n");
  return root;
}

describe("captureSkillLifecycle", () => {
  test("emits correlated skill start/terminal events inside a command parent", async () => {
    const root = fixture();
    await captureCommandLifecycle({
      io: ambientIo,
      cwd: root,
      commandName: "outer.command",
      argvCount: 0,
      execute: async () => await captureSkillLifecycle({
        io: ambientIo,
        cwd: root,
        skillName: "fo-review",
        execute: async () => ({ exitCode: 0 }),
      }),
    });
    const read = await readTelemetryEvents(ambientIo, path.join(root, ".git"));
    const commands = read.events.filter((event) => event.kind === "command" && event.phase === "started");
    const skills = read.events.filter((event) => event.kind === "skill");
    expect(skills.map((event) => event.phase)).toEqual(["started", "finished"]);
    expect(skills[0]?.actor).toEqual({ type: "skill", name: "fo-review" });
    expect(skills[0]?.invocationId).toBe(skills[1]?.invocationId);
    expect(skills[0]?.traceId).toBe(skills[1]?.traceId);
    expect(skills[0]?.parentInvocationId).toBe(commands[0]?.invocationId);
    expect(skills[1]?.outcome).toBe("success");
    expect(JSON.stringify(skills)).not.toContain("prompt");
  });

  test("emits failed terminal telemetry when the skill invocation throws", async () => {
    const root = fixture();
    await expect(captureSkillLifecycle({
      io: ambientIo,
      cwd: root,
      skillName: "fo-fix",
      execute: async () => { throw new Error("boom"); },
    })).rejects.toThrow("boom");
    const read = await readTelemetryEvents(ambientIo, path.join(root, ".git"));
    const skills = read.events.filter((event) => event.kind === "skill");
    expect(skills.map((event) => event.phase)).toEqual(["started", "failed"]);
    expect(skills[1]?.outcome).toBe("failure");
  });
});
