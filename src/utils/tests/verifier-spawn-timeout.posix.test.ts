/*
<MODULE_CONTRACT>
<purpose>RFC-0093 AC-1: verifierSpawn timeout semantics — a child that ignores
SIGTERM is closed within the declared timeout plus the 5 000 ms grace; the
result carries timedOut, signal, and durationMs; a normally exiting child
reports no timeout.</purpose>
<non-goals>
  <item>Not a contract source of truth — src/utils/verifier-git.ts owns behaviour.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0093: initial suite — AC-1 timeout sequence probe.</item>
</CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";

import { verifierSpawn } from "../verifier-git.ts";

const nodeBin = process.execPath;

describe("verifierSpawn timeout semantics (RFC-0093 AC-1)", () => {
  it(
    "a child ignoring SIGTERM is closed within timeout + grace and reports timedOut",
    async () => {
      const timeoutMs = 500;
      const started = Date.now();
      const out = await verifierSpawn(
        nodeBin,
        ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],
        { cwd: process.cwd(), timeoutMs },
      );
      const wall = Date.now() - started;
      expect(out.timedOut).toBe(true);
      expect(typeof out.durationMs).toBe("number");
      // SIGTERM at 500 ms, grace 5 000 ms, SIGKILL — bounded by timeout + grace + slack.
      expect(wall).toBeLessThan(timeoutMs + 5_000 + 2_000);
      expect(out.exitCode).toBe(-1);
      expect(out.signal === "SIGKILL" || out.signal === "SIGTERM").toBe(true);
    },
    20_000,
  );

  it("a child honouring SIGTERM closes promptly after the timeout kill", async () => {
    const started = Date.now();
    const out = await verifierSpawn(nodeBin, ["-e", "setInterval(()=>{},1000)"], {
      cwd: process.cwd(),
      timeoutMs: 500,
    });
    const wall = Date.now() - started;
    expect(out.timedOut).toBe(true);
    expect(out.signal).toBe("SIGTERM");
    expect(wall).toBeLessThan(500 + 2_000);
  }, 10_000);

  it("a normally exiting child reports no timeout and carries durationMs", async () => {
    const out = await verifierSpawn(nodeBin, ["-e", "process.exit(0)"], {
      cwd: process.cwd(),
      timeoutMs: 5_000,
    });
    expect(out.exitCode).toBe(0);
    expect(out.timedOut ?? false).toBe(false);
    expect(typeof out.durationMs).toBe("number");
    expect(out.signal).toBeNull();
  });

  it("a missing binary still reports exitCode -1 without a timeout flag", async () => {
    const out = await verifierSpawn("forge-definitely-missing-binary-0093", ["--version"], {
      cwd: process.cwd(),
      timeoutMs: 2_000,
    });
    expect(out.exitCode).toBe(-1);
    expect(out.timedOut ?? false).toBe(false);
  });
});
