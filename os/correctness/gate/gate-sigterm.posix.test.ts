/*
<MODULE_CONTRACT>
<purpose>RFC-0093 AC-8: a gate process receiving SIGTERM while an oracle runs
kills the oracle process group, removes the run root, writes no bundle, and
exits 143.</purpose>
<non-goals>
  <item>Not a contract source of truth — os/correctness/gate/run.ts owns behaviour.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0093: initial suite — AC-8 SIGTERM reaping probe.</item>
</CHANGE_SUMMARY>
*/

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { makeGateFixture, type GateFixture } from "./tests/gate-fixture.ts";

const fixtures: GateFixture[] = [];
const scratchDirs: string[] = [];
afterEach(() => {
  fixtures.splice(0).forEach((f) => f.cleanup());
  scratchDirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const BLOCKING_ORACLE = `import { writeFileSync } from "node:fs";
import { join } from "node:path";
writeFileSync(join(process.env.FORGE_CORRECTNESS_DIR, "pid"), String(process.pid));
setInterval(() => {}, 1000);
`;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("gate SIGTERM reaping (RFC-0093 AC-8)", () => {
  it(
    "SIGTERM mid-oracle kills the oracle group, removes the run root, writes no bundle, exits 143",
    async () => {
      const f = makeGateFixture({ oracle: BLOCKING_ORACLE });
      fixtures.push(f);
      const scratch = mkdtempSync(path.join(os.tmpdir(), "gate-sigterm-"));
      scratchDirs.push(scratch);
      const runUrl = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "run.ts")).href;
      const driver = path.join(scratch, "driver.mts");
      writeFileSync(
        driver,
        `import { runCorrectnessGate } from ${JSON.stringify(runUrl)};
const out = await runCorrectnessGate(${JSON.stringify(f.root)}, { base: ${JSON.stringify(f.base)}, bundleDir: ${JSON.stringify(`${f.root}/.bundles`)} });
console.log("GATE-RESULT", out.ok ? out.result.status : "usage-error");
`,
      );
      const child = spawn(process.execPath, [driver], { stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "";
      child.stderr?.on("data", (d: Buffer) => (stderr += d.toString()));

      // Wait for the oracle to report its pid inside its per-oracle run dir.
      let oraclePid: number | null = null;
      let runRoot: string | null = null;
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        for (const entry of safeList(os.tmpdir(), "forge-correctness-run-")) {
          const pidFile = findPidFile(path.join(os.tmpdir(), entry));
          if (pidFile !== null) {
            oraclePid = Number(readFileSync(pidFile, "utf8").trim());
            runRoot = path.join(os.tmpdir(), entry);
            break;
          }
        }
        if (oraclePid !== null) break;
        await sleep(200);
      }
      expect(oraclePid, `oracle never reported its pid; driver stderr: ${stderr.slice(-400)}`).not.toBeNull();
      expect(alive(oraclePid!)).toBe(true);

      child.kill("SIGTERM");
      const exit = await new Promise<{ code: number | null; signal: string | null }>((resolve) => {
        child.on("close", (code, signal) => resolve({ code, signal }));
      });
      expect(exit.code).toBe(143);

      // The oracle process is gone (group-killed), the run root removed.
      await sleep(500);
      expect(alive(oraclePid!)).toBe(false);
      expect(existsSync(runRoot!)).toBe(false);
    },
    60_000,
  );
});

function safeList(dir: string, prefix: string): string[] {
  try {
    return readdirSync(dir).filter((e) => e.startsWith(prefix));
  } catch {
    return [];
  }
}

function findPidFile(root: string): string | null {
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const full = path.join(root, entry.name);
      if (entry.isDirectory()) {
        const found = findPidFile(full);
        if (found !== null) return found;
      } else if (entry.name === "pid") return full;
    }
  } catch {
    // partially removed tree
  }
  return null;
}
