/*
<MODULE_CONTRACT>
<purpose>RFC-0073: static spawn-hygiene scanner for consumer-reachable modules — detects package-manager/script spawns that bypass resolveSpawnPlan or the Git-for-Windows sh resolver.</purpose>
<non-goals><item>Not a full TypeScript dataflow analysis; it is a conformance ratchet with explicit infrastructure exemptions.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial spawn-audit scanner.</item>
</CHANGE_SUMMARY>
*/

export interface SpawnAuditViolation {
  path: string;
  line: number;
  rule: "SPAWN-AUDIT-01" | "SPAWN-AUDIT-02" | "SPAWN-AUDIT-03" | "SPAWN-AUDIT-04";
  message: string;
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

/** Scan one source file. Synthetic paths outside the exemption list are treated as consumer-reachable. */
export function scanSpawnHygiene(source: string, path: string): SpawnAuditViolation[] {
  const violations: SpawnAuditViolation[] = [];
  const lines = source.split("\n");
  lines.forEach((line, index) => {
    if (/\b(?:spawnSync|spawn|execFileSync|execFile|execFileAsync|execSync|exec)\(\s*["'](?:pnpm|npm|yarn|bun|sh)["']/.test(line)) {
      violations.push({
        path,
        line: index + 1,
        rule: "SPAWN-AUDIT-01",
        message: "package-manager/script spawn uses a bare literal instead of resolveSpawnPlan or resolveSh",
      });
    }
    if (/shell:\s*true/.test(line) && !line.includes("shellResolution.shell")) {
      violations.push({
        path,
        line: index + 1,
        rule: "SPAWN-AUDIT-02",
        message: "shell:true bypasses the platform sh resolver",
      });
    }
  });

  const importsExec = /import\s*\{[\s\S]*?\bexec\b[\s\S]*?\}\s*from\s*["'](?:node:child_process|[^"']*sync-fs\.ts)["']/.test(source);
  if (importsExec && /\bexecAsync\s*\(/.test(source) && !source.includes("resolveShellForSpawn")) {
    const index = source.search(/\bexecAsync\s*\(/);
    violations.push({
      path,
      line: lineOf(source, index),
      rule: "SPAWN-AUDIT-04",
      message: "promisified exec has no visible platform shell resolution",
    });
  }

  const importsSpawn = /import\s*\{[\s\S]*?\bspawn\b[\s\S]*?\}\s*from\s*["'](?:node:child_process|[^"']*sync-fs\.ts)["']/.test(source);
  const usesChildSpawn = importsSpawn && /\bspawn\s*\(/.test(source) && !/function spawn|spawnAudit|verifierSpawn\(/.test(source);
  const hasPortableRoute =
    source.includes("resolveSpawnPlan") ||
    source.includes("resolveSh") ||
    source.includes("resolveShellForSpawn") ||
    source.includes("process.execPath") ||
    source.includes("plan.command");
  if (usesChildSpawn && !hasPortableRoute) {
    const index = source.search(/\bspawn\s*\(/);
    violations.push({
      path,
      line: lineOf(source, index),
      rule: "SPAWN-AUDIT-03",
      message: "child-process spawn has no visible portable routing seam (resolveSpawnPlan, resolveSh, or explicit process.execPath)",
    });
  }
  return violations;
}
