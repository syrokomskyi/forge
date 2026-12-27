/*
<MODULE_CONTRACT>
<purpose>RFC-0107 extraction: the stamp-ceremony certification canonicalizer,
shared between the freshness exemption lattice and the implementation-surface
content hash so the two can never drift into separate canonicalizers.</purpose>
<non-goals><item>No git access and no freshness judgment — pure text projection.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0029: certification projection for the stamp-ceremony exemption (originally inline in implement-stamp-deviations.ts)</item>
  <item>RFC-0107: extracted to a shared module — consumed by the exemption lattice and the surface hash alike</item>
</CHANGE_SUMMARY>
*/

/**
 * Erase certification metadata from an RFC document: the frontmatter
 * status/implementedAt/updatedAt lines and acceptance-checkbox state inside
 * the Acceptance criteria section (outside fenced examples). The projection
 * is the definition of "certification metadata, not contract content" —
 * two documents whose projections are equal differ only in stamp ceremony.
 */
export function certificationProjection(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let inFrontmatter = false;
  let frontmatterDone = false;
  let inAcceptance = false;
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!frontmatterDone && i === 0 && line === "---") {
      inFrontmatter = true;
      out.push(line);
      continue;
    }
    if (inFrontmatter && line === "---") {
      inFrontmatter = false;
      frontmatterDone = true;
      out.push(line);
      continue;
    }
    if (/^##\s+/.test(line) && !/^## Acceptance criteria\s*$/.test(line)) inAcceptance = false;
    if (/^## Acceptance criteria\s*$/.test(line)) inAcceptance = true;
    if (inAcceptance && /^```/.test(line)) inFence = !inFence;
    if (inFrontmatter && /^(status|implementedAt|updatedAt):/.test(line)) continue;
    if (inAcceptance && !inFence) {
      const checkbox = /^(\s*- )\[[ xX]\](\s+.*)$/.exec(line);
      if (checkbox) {
        out.push(`${checkbox[1]}[ ]${checkbox[2]}`);
        continue;
      }
    }
    out.push(line);
  }
  return out.join("\n");
}
