/*
<MODULE_CONTRACT>
<purpose>RFC-0074 AC-2/AC-9: audit the file-level posix test taxonomy. Unmarked portable tests must not construct verdict-boundary POSIX evidence machinery without an explicit portability justification; the committed first-sweep inventory must match the mechanical rename exactly.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0074: initial taxonomy audit and inventory exactness coverage.</item>
</CHANGE_SUMMARY>
*/

// @vitest-environment node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const packageRoot = path.join(repoRoot, "packages/forge");
const inventoryPath = path.join(repoRoot, "docs/rfcs/verification/rfc-0074-posix-inventory.yaml");
const justificationMarker = "portability-justification:";

type InventoryEntry = { path: string; renameTo: string };

function parseInventory(): InventoryEntry[] {
  const entries: InventoryEntry[] = [];
  let current: Partial<InventoryEntry> | null = null;
  for (const line of readFileSync(inventoryPath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("- path: ")) {
      if (current?.path && current.renameTo) entries.push(current as InventoryEntry);
      current = { path: JSON.parse(trimmed.slice("- path: ".length)) };
    } else if (current && trimmed.startsWith("renameTo: ")) {
      current.renameTo = JSON.parse(trimmed.slice("renameTo: ".length));
    }
  }
  if (current?.path && current.renameTo) entries.push(current as InventoryEntry);
  return entries;
}

function collectTests(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (["node_modules", "dist", ".git", ".coverage"].includes(entry)) continue;
    const abs = path.join(dir, entry);
    const st = statSync(abs);
    if (st.isDirectory()) out.push(...collectTests(abs));
    else if (entry.endsWith(".test.ts")) out.push(abs);
  }
  return out;
}

export function taxonomyViolations(source: string): string[] {
  const violations: string[] = [];
  if (/\bverifierGit\s*\(/.test(source)) violations.push("verifierGit construction");
  if (/\bverifierScratchGit\s*\(/.test(source)) violations.push("verifierScratchGit construction");
  if (/\bgitEvidence\s*\(/.test(source)) violations.push("gitEvidence construction");
  if (/^\s*import[\s\S]{0,300}?(verifier-git|evidence-lock|evidence-consult)/m.test(source)) violations.push("evidence-boundary import");
  if (source.includes("/dev/fd")) violations.push("/dev/fd reference");
  if (/expect\([\s\S]{0,160}\.mode[\s\S]{0,80}\)\.toBe\(0o/.test(source)) violations.push("chmod-as-semantics assertion");
  if (/chmod(Sync)?\([^)]*0o[46]00/.test(source)) violations.push("chmod non-executable semantics");
  if (/\b(?:test|it|describe)\.skipIf\([^\n]*win32/.test(source)) violations.push("in-file win32 skip");
  return violations;
}

describe("test taxonomy audit (RFC-0074)", () => {
  test("synthetic verdict-boundary literals are violations without justification", () => {
    expect(taxonomyViolations("verifierGit(repo, args)")).toContain("verifierGit construction");
    expect(taxonomyViolations("gitEvidence(repo, args)")).toContain("gitEvidence construction");
    expect(taxonomyViolations("const fd='/dev/fd/3'")).toContain("/dev/fd reference");
    expect(taxonomyViolations("expect(statSync(x).mode).toBe(0o755)")).toContain("chmod-as-semantics assertion");
    expect(taxonomyViolations("chmodSync(x, 0o600)")).toContain("chmod non-executable semantics");
    expect(taxonomyViolations('test.skipIf(process.platform === "win32")("x", () => {})')).toContain("in-file win32 skip");
  });

  test("the immutable committed first-sweep inventory exactly matches old absence/new presence", () => {
    const entries = parseInventory();
    expect(entries.length).toBe(163);
    const missingNew = entries.filter((entry) => !existsSync(path.join(repoRoot, entry.renameTo)));
    const survivingOld = entries.filter((entry) => existsSync(path.join(repoRoot, entry.path)));
    expect({ missingNew, survivingOld }).toEqual({ missingNew: [], survivingOld: [] });
  });

  test("unmarked real-tree tests carry no unexplained verdict-boundary literals", () => {
    const violations: string[] = [];
    const tests = collectTests(packageRoot);
    const posixCount = tests.filter((file) => file.endsWith(".posix.test.ts")).length;
    console.info(`test taxonomy: ${tests.length - posixCount} portable files, ${posixCount} posix-only excluded (*.posix.test.ts)`);
    for (const abs of tests) {
      if (abs.endsWith(".posix.test.ts")) continue;
      const source = readFileSync(abs, "utf8");
      const found = taxonomyViolations(source);
      if (found.length > 0 && !source.slice(0, 5000).includes(justificationMarker)) {
        violations.push(`${path.relative(repoRoot, abs)}: ${found.join(", ")}`);
      }
    }
    expect(violations).toEqual([]);
  });

  test("no stale pre-rename inventory path or basename remains outside the inventory artifact", () => {
    const entries = parseInventory();
    const tracked = execFileSync("git", ["ls-files"], { cwd: repoRoot, encoding: "utf8" }).trim().split("\n");
    const stale: string[] = [];
    const taxonomyAuthorities = new Set([
      "docs/rfcs/verification/rfc-0074-posix-inventory.yaml",
      // The generator is the machine-readable source that intentionally names
      // logical pre-rename paths; generated vitest output is run evidence, not
      // a source/docs reference surface.
      "scripts/generate-posix-test-inventory.mjs",
      "docs/rfcs/verification/rfc-0074-posix-taxonomy-current.yaml",
      "packages/forge/.vitest/json/output.json",
    ]);
    for (const file of tracked) {
      if (taxonomyAuthorities.has(file)) continue;
      // Persisted review reports are immutable evidence after their reviewed
      // candidate. Their historical file lists must not be rewritten for a
      // later mechanical taxonomy rename.
      if (file.startsWith("docs/reviews/")) continue;
      const abs = path.join(repoRoot, file);
      if (!existsSync(abs) || !statSync(abs).isFile()) continue;
      let text: string;
      try { text = readFileSync(abs, "utf8"); } catch { continue; }
      for (const entry of entries) {
        const basename = path.basename(entry.path).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        // A basename embedded in a longer filename (for example
        // docs-index-validate.test.ts) is not a reference to the renamed file.
        // Require a non-filename boundary while still catching prose/fixture
        // mentions that use the basename alone.
        const basenameReference = new RegExp(`(^|[^A-Za-z0-9_.-])${basename}([^A-Za-z0-9_.-]|$)`, "m");
        if (text.includes(entry.path) || basenameReference.test(text)) {
          stale.push(`${file}: ${entry.path}`);
          break;
        }
      }
    }
    expect(stale).toEqual([]);
  });
});
