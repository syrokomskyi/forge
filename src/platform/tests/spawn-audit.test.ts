/*
<MODULE_CONTRACT>
<purpose>RFC-0073: conformance ratchet for portable process spawning in the standalone CLI consumer surface.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial spawn-audit conformance coverage.</item>
</CHANGE_SUMMARY>
*/

// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

import { scanSpawnHygiene } from "../spawn-audit.ts";

const packageRoot = fileURLToPath(new URL("../../..", import.meta.url));

function collectTsFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (["node_modules", "dist", ".git"].includes(entry)) continue;
      const abs = path.join(dir, entry);
      const st = statSync(abs);
      if (st.isDirectory()) walk(abs);
      else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts") && !abs.includes(`${path.sep}tests${path.sep}`)) out.push(abs);
    }
  };
  walk(root);
  return out;
}

const EXEMPT = new Set([
  "src/utils/io.ts",
  "src/utils/spawn.ts",
  "src/utils/verifier-git.ts",
  "src/utils/sync-fs.ts",
  "os/core/handlers/dev.ts", // RFC-0073 explicit non-goal: operator-local dev ergonomics
  "src/platform/resolve-sh.ts",
  "src/platform/spawn-audit.ts",
]);

function consumerFiles(): string[] {
  const roots = ["src", "os/core", "os/agent-tools", "os/rfc/outcome-probe.ts", "os/flow/scripts.ts"];
  const files: string[] = [];
  for (const root of roots) {
    const abs = path.join(packageRoot, root);
    if (!abs.endsWith(".ts")) files.push(...collectTsFiles(abs));
    else files.push(abs);
  }
  return files.filter((abs) => !EXEMPT.has(path.relative(packageRoot, abs).split(path.sep).join("/")));
}

describe("spawn audit (RFC-0073)", () => {
  test("consumer-reachable modules have no unrouted package-manager/script spawn", () => {
    const violations = consumerFiles().flatMap((abs) =>
      scanSpawnHygiene(readFileSync(abs, "utf8"), path.relative(packageRoot, abs).split(path.sep).join("/")),
    );
    expect(violations.map((v) => `${v.path}:${v.line} ${v.rule} ${v.message}`)).toEqual([]);
  });

  test("negative: bare sh spawn is rejected", () => {
    const violations = scanSpawnHygiene('import { spawn } from "node:child_process";\nspawn("sh", ["x"]);\n', "synthetic.ts");
    expect(violations.some((v) => v.rule === "SPAWN-AUDIT-01")).toBe(true);
  });

  test("negative: shell:true is rejected", () => {
    const violations = scanSpawnHygiene('spawn("cmd", { shell: true });\n', "synthetic.ts");
    expect(violations.some((v) => v.rule === "SPAWN-AUDIT-02")).toBe(true);
  });

  test("negative: promisified exec without platform shell resolution is rejected", () => {
    const violations = scanSpawnHygiene('import { exec } from "node:child_process";\nconst execAsync = promisify(exec);\nexecAsync(cmd, { cwd });\n', "synthetic.ts");
    expect(violations.some((v) => v.rule === "SPAWN-AUDIT-04")).toBe(true);
  });

  test("negative: child-process spawn without a portable seam is rejected", () => {
    const violations = scanSpawnHygiene('import { spawn } from "node:child_process";\nspawn(binary, args);\n', "synthetic.ts");
    expect(violations.some((v) => v.rule === "SPAWN-AUDIT-03")).toBe(true);
  });
});
