/*
<MODULE_CONTRACT>
<purpose>RFC-0073 AC-7: static conformance of the native-Windows consumer smoke workflow against the certified scaffold/install/project-create/validate/hook-backed-commit/upgrade/verifier-bearing gate sequence.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial windows smoke workflow contract test.</item>
  <item>RFC-0079: probe the post-certification verifier-bearing gate surface instead of the retired blanket refusal.</item>
</CHANGE_SUMMARY>
*/

// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { describe, expect, test } from "vitest";

function findWorkflowPath(): string {
  let dir = fileURLToPath(new URL(".", import.meta.url));
  for (;;) {
    const candidate = path.join(dir, ".github", "workflows", "windows-smoke.yml");
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error("windows-smoke.yml not found above the test file");
    dir = parent;
  }
}

const workflowPath = findWorkflowPath();

describe("windows smoke workflow (RFC-0073 AC-7)", () => {
  const text = readFileSync(workflowPath, "utf8");
  const parsed = parseYaml(text) as {
    jobs?: {
      ["consumer-smoke"]?: {
        ["runs-on"]?: string;
        ["timeout-minutes"]?: number;
        steps?: Array<Record<string, unknown>>;
      };
    };
  };
  const job = parsed.jobs?.["consumer-smoke"];
  const steps = job?.steps ?? [];
  const names = steps.map((step) => String(step["name"] ?? step["uses"] ?? ""));

  test("runs on windows-2022 with long paths configured before checkout", () => {
    expect(job?.["runs-on"]).toBe("windows-2022");
    expect(job?.["timeout-minutes"]).toBe(45);
    expect(text).toContain("core.longpaths");
    expect(text.indexOf("Enable git long paths before checkout")).toBeLessThan(text.indexOf("actions/checkout"));
  });

  test("statically demonstrates the required consumer sequence including hook-backed-commit", () => {
    const sequence = [
      "Install and build the monorepo",
      "Pack the standalone forge tarball",
      "Scaffold a consumer repository in a path containing spaces",
      "Configure consumer validation bindings",
      "project-create validate and doctor",
      "hook-backed-commit through installed shell hooks",
      "forge.upgrade idempotency re-run",
      "verifier-bearing correctness gate probe",
    ];
    let cursor = -1;
    for (const wanted of sequence) {
      const found = names.findIndex((name, index) => index > cursor && name === wanted);
      expect(found, `missing or out-of-order step ${wanted}`).toBeGreaterThan(cursor);
      cursor = found;
    }
    expect(sequence.length).toBeGreaterThanOrEqual(6);
    expect(sequence).toContain("hook-backed-commit through installed shell hooks");
  });

  test("configures identity before project.create and asserts adoption before relying on hooks", () => {
    const scaffold = String(steps.find((step) => step["name"] === "Scaffold a consumer repository in a path containing spaces")?.["run"] ?? "");
    expect(scaffold.indexOf("git config user.name")).toBeGreaterThanOrEqual(0);
    expect(scaffold.indexOf("git config user.name")).toBeLessThan(scaffold.indexOf("project.create"));
    expect(scaffold.indexOf("project.create")).toBeLessThan(scaffold.indexOf("git branch --show-current"));
    expect(scaffold).toContain("project.create did not leave the adopted consumer on develop");
  });

  test("uses a sibling consumer path with spaces, installs the tarball, and probes the verifier-bearing gate surface", () => {
    expect(text).toContain("forge consumer smoke");
    expect(text).toContain("npm pack --ignore-scripts");
    expect(text).toContain("tar -xzf $tarball -C $packed");
    expect(text).toContain("npm install --omit=dev --ignore-scripts");
    expect(text).toContain("node (Join-Path $packed 'package\\dist\\bin\\cli.js') project.create");
    expect(text).toContain("pnpm add -D $tarball");
    expect(text).toContain("git commit -m 'test: windows consumer hook-backed-commit'");
    expect(text).toContain("git config user.name 'Windows Smoke'");
    expect(text).toContain("git config --get core.hooksPath");
    expect(text).toContain("hooks/pre-commit");
    expect(text).toContain("hooks/flow-guard.sh");
    expect(text).toContain("FLOW-GUARD-01");
    expect(text).toContain("git checkout -b $flowBranch");
    expect(text).toContain("verifier-bearing correctness gate probe");
    expect(text).toContain("retired blanket verifier refusal resurfaced");
    expect(text).toContain("ConvertFrom-Json");
    expect(text).toContain("$gate.command");
    expect(text).toContain("$gate.status");
    expect(text).toContain("@('pass', 'fail', 'exempt')");
    expect(text).toContain("exit 0");
  });

  test("emits runner and toolchain diagnostics on failure", () => {
    const diagnostics = steps.find((step) => step["name"] === "failure diagnostics");
    expect(diagnostics).toMatchObject({ if: "failure()" });
    const run = String(diagnostics?.["run"] ?? "");
    for (const required of ["ImageOS", "git --version", "node --version", "pnpm --version", "git config --list", "long-path probe"]) {
      expect(run).toContain(required);
    }
  });
});
