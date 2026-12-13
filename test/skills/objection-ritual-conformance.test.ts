/*
<MODULE_CONTRACT>
<purpose>Prove RFC-0068 objection-ritual conformance — anchor present in reference and referencing skills, normative phrases unforked.</purpose>
<non-goals><item>Do not test ritual content quality — existence, completeness, and single-wording discipline only.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
<item>RFC-0068: initial conformance coverage.</item>
</CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const packageRoot = join(__dirname, "..", "..");
const frameDoc = join(packageRoot, "docs", "reference", "spec-driven-frame.md");

const NORMATIVE_PHRASES = [
  "execution begins only after every objection has a recorded disposition",
  "an explicitly empty critique is lawful; silence is not",
];

function collectMarkdown(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) collectMarkdown(full, out);
    else if (entry.endsWith(".md")) out.push(full);
  }
  return out;
}

describe("objection ritual conformance (RFC-0068 AC-5)", () => {
  it("frame reference carries the ritual section and normative phrases", () => {
    const text = readFileSync(frameDoc, "utf8");
    expect(text).toContain("unified objection ritual");
    for (const phrase of NORMATIVE_PHRASES) expect(text).toContain(phrase);
  });

  it("fo-spec-ingest references the ritual at handoff points", () => {
    const skill = readFileSync(join(packageRoot, "skills", "fo", "fo-spec-ingest", "SKILL.md"), "utf8");
    expect(skill).toContain("objection ritual");
    expect(skill).toContain("spec-driven-frame.md");
  });

  it("normative phrases are not forked into skill files — single normative wording", () => {
    const offenders: string[] = [];
    for (const file of collectMarkdown(join(packageRoot, "skills"))) {
      const text = readFileSync(file, "utf8");
      for (const phrase of NORMATIVE_PHRASES) {
        if (text.includes(phrase)) offenders.push(`${file}: forks "${phrase.slice(0, 40)}…"`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("negative control: fork detection genuinely fires on a synthetic fork", () => {
    // Simulate what the scan does: a file containing a normative phrase must be flagged.
    const syntheticFork = `some skill text\n${NORMATIVE_PHRASES[0]}\nmore text`;
    const detected = NORMATIVE_PHRASES.some((phrase) => syntheticFork.includes(phrase));
    expect(detected).toBe(true);
    // And a paraphrase (genuine reference, not a fork) must NOT be flagged.
    const paraphrase = "execution starts after objections are resolved";
    expect(NORMATIVE_PHRASES.some((phrase) => paraphrase.includes(phrase))).toBe(false);
  });
});
