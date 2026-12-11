/*
<MODULE_CONTRACT>
<purpose>RFC-0050 session lifecycle and explicit registry-backfill telemetry tests.</purpose>
<non-goals><item>No flow integration behavior; flow handler tests own those seams.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0050: cover active-session start backfill provenance</item></CHANGE_SUMMARY>
*/

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { ambientIo } from "../utils/io.ts";
import { backfillFlowSessionStart } from "./lifecycle.ts";
import { readTelemetryEvents } from "./store.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("backfillFlowSessionStart", () => {
  test("emits one honestly labeled historical start event without inventing a captured parent", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "telemetry-backfill-"));
    dirs.push(root);
    const common = path.join(root, ".git");
    writeFileSync(path.join(root, "forge.yaml"), "schema: forge/config@1\nproject:\n  name: forge\n");
    const input = {
      io: ambientIo,
      cwd: root,
      commonGitDir: common,
      branch: "auto/session-261210-01-legacy-session",
      branchKind: "session" as const,
      openedAt: "2026-12-10T10:00:00.000Z",
    };
    const first = await backfillFlowSessionStart(input);
    expect(first.written).toBe(1);
    const second = await backfillFlowSessionStart(input);
    expect(second.written).toBe(0);
    const read = await readTelemetryEvents(ambientIo, common);
    const events = read.events.filter((event) => event.kind === "session");
    expect(events).toHaveLength(1);
    expect(events[0]?.phase).toBe("started");
    expect(events[0]?.at).toBe("2026-12-10T10:00:00.000Z");
    expect(events[0]?.payload?.["backfillSource"]).toBe("flow-registry");
    expect(events[0]?.payload?.["commandName"]).toBe("flow.open");
    expect(events[0]?.parentInvocationId).toBeUndefined();
    expect(events[0]?.sessionId).toBe("auto:session-261210-01-legacy-session");
  });
});
