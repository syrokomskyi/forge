import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const packageRoot = join(__dirname, "..", "..", "..");
const repoRoot = join(packageRoot, "..", "..");
const frameDoc = join(packageRoot, "docs", "reference", "spec-driven-frame.md");

function collectMarkdown(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry.startsWith(".")) continue;
      collectMarkdown(full, out);
    } else if (entry.endsWith(".md")) out.push(full);
  }
  return out;
}

// A bare "probe" referring to sensing prototypes: the words "probe" near sensing
// context without the "sensing" qualifier. Outcome probes are a different class
// and legitimately use the word — this test only guards sensing usage.
const BARE_PROBE_PATTERN = /(?<!sensing )(?<!outcome )probe[sd]?\s+(?:of|for|against)\s+(?:the\s+)?(?:risk\s+)?seam/i;

describe("spec-frame vocabulary conformance (RFC-0064 AC-5)", () => {
  it("frame reference document exists", () => {
    expect(existsSync(frameDoc)).toBe(true);
  });

  it("frame reference uses the qualified term sensing probe", () => {
    const text = readFileSync(frameDoc, "utf8");
    expect(text).toContain("sensing probe");
  });

  it("no forge skill or reference document uses bare probe for seam sensing", () => {
    const offenders: string[] = [];
    const scanned = [
      ...collectMarkdown(join(packageRoot, "skills")),
      ...collectMarkdown(join(packageRoot, "docs", "reference")),
    ];
    for (const file of scanned) {
      const text = readFileSync(file, "utf8");
      if (BARE_PROBE_PATTERN.test(text)) offenders.push(relative(repoRoot, file));
    }
    expect(offenders).toEqual([]);
  });

  it("negative control: the anti-pattern is detectable", () => {
    expect(BARE_PROBE_PATTERN.test("build a probe for the seam first")).toBe(true);
    expect(BARE_PROBE_PATTERN.test("build a sensing probe for the seam first")).toBe(false);
    expect(BARE_PROBE_PATTERN.test("the outcome probe verifies deployed behavior")).toBe(false);
  });
});
