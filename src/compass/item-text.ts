/*
<MODULE_CONTRACT>
<purpose>Normalize escaped Compass item text for comparisons without changing authored source bytes.</purpose>
<non-goals><item>No general HTML parsing or source rewriting.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0327: compare XML-escaped and literal Compass items consistently.</item></CHANGE_SUMMARY>
*/
/** Canonical comparison form; decoding is one pass and never rewrites source bytes. */
export function normalizeCompassItemText(text: string): string {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => entities[name]!).trim().replace(/\s+/g, " ");
}
