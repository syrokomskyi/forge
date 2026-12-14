/*
<MODULE_CONTRACT>
<purpose>RFC-0074 AC-4: static conformance coverage for the native Windows authoring CI path: windows-2022, longpaths before checkout, install/build/lint/typecheck, portable vitest, timeout/TZ/concurrency, and failure diagnostics.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0074: initial Windows authoring workflow coverage.</item>
</CHANGE_SUMMARY>
*/

// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const ci = readFileSync(fileURLToPath(new URL("../../../../.github/workflows/ci.yml", import.meta.url)), "utf8");
const deep = readFileSync(fileURLToPath(new URL("../../../../.github/workflows/deep-verify.yml", import.meta.url)), "utf8");

function authoringBlock(): string {
  const start = ci.indexOf("  windows-authoring:");
  expect(start).toBeGreaterThanOrEqual(0);
  return ci.slice(start);
}

describe("windows authoring workflow (RFC-0074 AC-4)", () => {
  test("ci windows job statically demonstrates the certified authoring loop", () => {
    const block = authoringBlock();
    for (const required of [
      "runs-on: windows-2022",
      "timeout-minutes:",
      "TZ: UTC",
      "Enable long paths before checkout",
      "core.longpaths true",
      "uses: actions/checkout@v4",
      "pnpm install --frozen-lockfile",
      "Install self-host harness",
      "pnpm -C .forge-selfhost install --frozen-lockfile",
      "pnpm run build",
      "forge.build lifecycle evidence",
      "forge-build-probe",
      "produce: echo produce-ok",
      "packages\\forge\\dist\\bin\\cli.js",
      "pnpm run lint",
      "pnpm run typecheck",
      "Portable vitest subset",
      "pnpm --filter @warpgogol/forge exec vitest run",
      "Windows taxonomy evidence",
      "posixExcluded=",
      "Windows authoring diagnostics",
      "if: failure()",
    ]) expect(block).toContain(required);
    expect(block.indexOf("core.longpaths true")).toBeLessThan(block.indexOf("uses: actions/checkout@v4"));
  });

  test("workflow-level concurrency cancellation remains active", () => {
    expect(ci).toContain("concurrency:");
    expect(ci).toContain("cancel-in-progress: true");
  });

  test("deep verification carries the same native Windows portable-suite shape", () => {
    expect(deep).toContain("windows-portable:");
    expect(deep).toContain("runs-on: windows-2022");
    expect(deep).toContain("core.longpaths true");
    expect(deep).toContain("Full portable vitest suite");
  });
});
