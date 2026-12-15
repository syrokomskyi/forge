/*
<MODULE_CONTRACT>
<purpose>RFC-0079: static conformance of the windows-2022 verifier certification workflow against the required low-level suites, AC-4 declassification-candidate evidence, end-to-end correctness gate probe, and machine-readable POSIX-reference artifact collection.</purpose>
<non-goals>
  <item>No behavioral certification — native evidence comes only from executing the workflow on windows-2022.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0079: initial certification workflow contract test.</item>
</CHANGE_SUMMARY>
*/

// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";

function findWorkflowPath(): string {
  let dir = fileURLToPath(new URL(".", import.meta.url));
  for (;;) {
    const candidate = path.join(dir, ".github", "workflows", "windows-verifier-certification.yml");
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error("windows-verifier-certification.yml not found above the test file");
    dir = parent;
  }
}

const workflowPath = findWorkflowPath();

describe("windows verifier certification workflow (RFC-0079)", () => {
  const text = readFileSync(workflowPath, "utf8");
  const parsed = parseYaml(text) as {
    jobs?: Record<string, { ["runs-on"]?: string; steps?: Array<Record<string, unknown>> }>;
  };
  const win = parsed.jobs?.["windows-certification"];
  const posix = parsed.jobs?.["posix-reference"];
  const steps = win?.steps ?? [];
  const step = (name: string) => steps.find((s) => s["name"] === name);
  const run = (name: string) => String(step(name)?.["run"] ?? "");

  test("keeps the native win32 certification contour and suite inventory", () => {
    expect(win?.["runs-on"]).toBe("windows-2022");
    const suite = run("Run win32 verifier certification suites");
    for (const file of [
      "src/utils/tests/verifier-win32-filesystem-policy.test.ts",
      "src/utils/tests/verifier-win32-pinning.test.ts",
      "src/utils/tests/verifier-win32-adversarial.test.ts",
      "src/utils/tests/verifier-win32-performance.test.ts",
    ]) {
      expect(suite).toContain(file);
    }
    expect(text).toContain("TEMP: ${{ github.workspace }}\\.cert-temp");
    expect(text).toContain("FORGE_PERF_ARTIFACT_DIR: ${{ github.workspace }}\\cert-evidence");
  });

  test("runs explicit AC-4 declassification candidates and preserves their output", () => {
    const candidates = run("Run AC-4 declassification candidate suites");
    expect(candidates).toContain("os/flow/tests/base-authority.posix.test.ts");
    expect(candidates).toContain("src/tests/evidence-consult-serialization.posix.test.ts");
    expect(candidates).toContain("ac4-declassification-candidates-output.txt");
  });

  test("proves the end-to-end correctness gate surface without the retired blanket refusal", () => {
    const probe = run("Run end-to-end correctness gate surface probe");
    expect(probe).toContain("correctness.gate --base $base --json");
    expect(probe).toContain("WIN32-VERIFIER-POSIX-ONLY");
    expect(probe).toContain("@('pass', 'fail', 'exempt')");
    expect(probe).toContain("correctness-gate-e2e-output.json");
    expect(probe).toContain("correctness-gate-e2e-probe.json");
    expect(probe).toContain("forge/windows-verifier-e2e-probe@1");
  });

  test("collects the POSIX reference artifact from the workspace-root evidence directory", () => {
    expect(posix?.["runs-on"]).toBe("ubuntu-latest");
    expect(text).toContain("FORGE_PERF_ARTIFACT_DIR: ${{ github.workspace }}/cert-evidence");
    expect(text).not.toContain("FORGE_PERF_ARTIFACT_DIR: cert-evidence");
  });
});
