import { parse as parseYaml } from "yaml";
/*
<MODULE_CONTRACT>
<purpose>
Static-scan executors (Werkstatt RFC-1648) — the honesty of capability declarations
is itself enforceable: plugin code bypassing SDK ports with raw capability imports
is a blocking violation. Dependency direction: plugins may depend on the core SDK
and other plugins — never consumer internals, core internals outside the SDK, or
scopeless shared packages.
</purpose>
<non-goals><item>No runtime sandboxing — auditability only, by design.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-1648 (WP-5): initial scan executors.</item></CHANGE_SUMMARY>
*/

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, extname } from "node:path";

export interface ScanViolation {
  ruleId: string;
  message: string;
  severity: "blocking" | "advisory";
  file?: string;
  line?: number;
}

/** Raw capability imports that bypass SDK ports. */
const RAW_IMPORTS: Array<{ pattern: RegExp; capability: string; ruleId: string }> = [
  { pattern: /from\s+["']node:child_process["']|require\(["']child_process["']\)/, capability: "processSpawn", ruleId: "CAP-SCAN-01" },
  { pattern: /from\s+["']node:fs\/promises["']|from\s+["']node:fs["']|require\(["']fs["']\)/, capability: "filesystem", ruleId: "CAP-SCAN-02" },
  { pattern: /from\s+["']node:net["']|from\s+["']node:https?["']|require\(["']https?["']\)/, capability: "network", ruleId: "CAP-SCAN-03" },
  { pattern: /(?<![\w.])fetch\s*\(/, capability: "network", ruleId: "CAP-SCAN-04" },
  { pattern: /from\s+["']node:os["'].*\bexec\b/, capability: "processSpawn", ruleId: "CAP-SCAN-05" },
];

function* walkSources(dir: string): Generator<string> {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist" || entry.startsWith(".")) continue;
    const p = join(dir, entry);
    try {
          if (statSync(p).isDirectory()) yield* walkSources(p);
      /* Test files and fixtures under tests/ are not shipped runtime surface
         (pack excludes them) and legitimately exercise the capability boundary
         itself — spawning the real pinned binary in an offline integration
         test is evidence, not a ports bypass. The fixture exemption is scoped
         to the exact path segments tests/__fixtures__ — a substring lookalike
         such as notests/__fixtures__ stays fully scanned (OBS-C-6/B-16). */
      else if (
        [".ts", ".js", ".mts", ".mjs"].includes(extname(entry)) &&
        !/\.test\.(ts|js|mts|mjs)$/.test(entry) &&
        !p.split(/[\\/]/).some((seg, i, arr) => seg === "tests" && arr[i + 1] === "__fixtures__")
      )
        yield p;
    } catch {
      // unreadable entries are not evidence
    }
  }
}

function stripCommentsAndStrings(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/`(?:\\.|[^`\\])*`/g, "``")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");
}

/**
 * CAP-SCAN: scan plugin sources for raw capability imports bypassing the SDK.
 * Import statements survive comment/string stripping because import specifiers
 * are the syntax under test — strip only bodies, keep the import lines.
 */
export function scanPluginForRawImports(pluginDir: string): ScanViolation[] {
  const violations: ScanViolation[] = [];
  for (const file of walkSources(pluginDir)) {
    const src = readFileSync(file, "utf8");
    const importLines = src.split("\n").filter((l) => /^\s*(import|export\s+.*from|const\s+\w+\s*=\s*require)/.test(l));
    const bodyStripped = stripCommentsAndStrings(src);
    const lines = src.split("\n");

    for (const { pattern, capability, ruleId } of RAW_IMPORTS) {
      // Raw import detection against import lines.
      if (ruleId !== "CAP-SCAN-04") {
        for (const line of importLines) {
          if (pattern.test(line)) {
            violations.push({
              ruleId,
              message: `raw ${capability} import bypasses SDK ports — capability honesty is enforceable`,
              severity: "blocking",
              file,
              line: lines.indexOf(line) + 1,
            });
          }
        }
      } else {
        // Raw fetch() call detection against the stripped body — a bare fetch not
        // reached through ctx.network. ctx.network.fetch( is exempt by receiver shape.
        const withoutCtxFetch = bodyStripped.replace(/\bctx\s*\.\s*network\s*\.\s*fetch\s*\(/g, "");
        if (pattern.test(withoutCtxFetch)) {
          violations.push({
            ruleId,
            message: `raw fetch() bypasses the network port — use ctx.network.fetch`,
            severity: "blocking",
            file,
          });
        }
      }
    }
  }
  return violations;
}

/** FORGE-PLUG-DEP: dependency-direction scan over a plugin's package.json. */
export function scanPluginDependencyDirection(pluginDir: string): ScanViolation[] {
  const pkgPath = join(pluginDir, "package.json");
  if (!existsSync(pkgPath)) return [];
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { dependencies?: Record<string, string> };
  const violations: ScanViolation[] = [];
  for (const dep of Object.keys(pkg.dependencies ?? {})) {
    // Allowed: the core SDK, other forge plugins.
    if (dep === "@warpgogol/forge" || dep.startsWith("@warpgogol/forge-")) continue;
    // Forbidden: consumer internals and legacy v9 internals.
    if (dep.startsWith("@warpgogol/werkstatt") || dep.includes("consumer") || dep.includes("internal")) {
      violations.push({
        ruleId: "PLUG-DEP-01",
        message: `plugin depends on forbidden internal/consumer package: ${dep}`,
        severity: "blocking",
        file: pkgPath,
      });
      continue;
    }
    // Forbidden: scopeless shared packages — none may exist (utility packages are the SDK anti-pattern).
    // OBS-C-20 refinement: an EXACT-PINNED scopeless dependency explicitly declared
    // in the plugin manifest's pinnedProviders (with governance provenance, e.g. an
    // RFC reference) is an approved external provider, not a shared-utility package —
    // the anti-pattern is unowned capability, never pinned evidence-bearing providers.
    if (!dep.startsWith("@")) {
      const spec = (pkg.dependencies ?? {})[dep] ?? "";
      const exactPinned = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/.test(spec);
      let declared = false;
      try {
        const manifestPath = join(pluginDir, "forge.plugin.yaml");
        if (existsSync(manifestPath)) {
          const manifest = parseYaml(readFileSync(manifestPath, "utf8")) as { pinnedProviders?: Array<{ name?: string; pin?: string; rfc?: string }> } | null;
          /* OBS-C-20 round-22: a name-only declaration is not provenance — the
             entry must carry an exact valid-semver pin EQUALING the dependency
             spec AND non-empty RFC provenance, or it bypasses PLUG-DEP-02 for
             any exact-version scopeless package. */
          declared = Array.isArray(manifest?.pinnedProviders) && manifest.pinnedProviders.some(
            (p) => p?.name === dep
              && typeof p.pin === "string" && p.pin === spec
              && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/.test(p.pin)
              && typeof p.rfc === "string" && p.rfc.trim().length > 0,
          );
        }
      } catch {
        declared = false;
      }
      if (!(exactPinned && declared)) {
        violations.push({
          ruleId: "PLUG-DEP-02",
          message: `plugin depends on scopeless package "${dep}" — shared capability belongs in the SDK, never a utility package (exact-pinned external providers require a pinnedProviders manifest declaration)`,
          severity: "blocking",
          file: pkgPath,
        });
      }
    }
  }
  return violations;
}
