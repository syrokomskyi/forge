/* Shared RFC implementation-surface classification for review evidence gates. */

/**
 * Paths whose post-review mutation invalidates the reviewed implementation
 * candidate. Review/session/metrics/audit evidence itself is process metadata;
 * generated indexes are derived artifacts. Everything else — including the RFC
 * text, owner-facing documentation, skills, configuration, and source — can
 * carry contract semantics or behavioral meaning and therefore makes the prior review stale.
 */
export function implementationSurface(path: string): boolean {
  if (/^docs\/(reviews|sessions|metrics|audits)\//.test(path)) return false;
  if (/\.generated\.(yaml|yml|json|md)$/.test(path)) return false;
  return true;
}

/**
 * Stronger signal used only when inferring implementation work from an RFC
 * artifact plus accompanying files. The RFC document alone is authoring, not
 * implementation; once a review exists, however, implementationSurface above
 * still treats later RFC edits as semantic mutation.
 */
export function implementationSignalSurface(path: string): boolean {
  if (/^docs\/rfcs\/(?:archive\/)?rfc-\d{4}-[^/]+\.md$/.test(path)) return false;
  return implementationSurface(path);
}
