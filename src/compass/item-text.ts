/** Canonical comparison form; decoding is one pass and never rewrites source bytes. */
export function normalizeCompassItemText(text: string): string {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => entities[name]!).trim().replace(/\s+/g, " ");
}
