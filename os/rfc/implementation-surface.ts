/*
<MODULE_CONTRACT>
<purpose>Shared RFC implementation-surface classification for review evidence
gates: decides which post-review paths carry implementation/contract semantics
and which are proven process or generated evidence.</purpose>
<non-goals><item>No git access and no review-verdict judgment — callers own evidence reading and closure semantics.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0029: implementation surface classifier for review freshness</item>
</CHANGE_SUMMARY>
*/

/**
 * Paths whose post-review mutation invalidates the reviewed implementation
 * candidate. Review/session/metrics/audit evidence itself is process metadata;
 * generated indexes are derived artifacts. Everything else — including the RFC
 * text, owner-facing documentation, skills, configuration, and source — can
 * carry contract semantics or behavioral meaning and therefore makes the prior review stale.
 */
export function implementationSurface(path: string): boolean {
  if (/^docs\/(reviews|sessions|metrics|audits)\//.test(path)) return false;
  // Only proven derived indexes/manifests and verification envelopes are
  // process artifacts. Unknown `.generated.*` files can carry contract
  // semantics and therefore remain implementation surface.
  if (/^docs\/rfcs\/(decision-log|dna-trace)\.generated\.(yaml|yml|json|md)$/.test(path)) return false;
  if (path === "docs/rfcs/index.yaml") return false;
  if (/^docs\/rfcs\/verification\/rfc-\d{4}\.generated\.yaml$/.test(path)) return false;
  if (/^docs\/(command-manifest|ecosystem)\.generated\.(yaml|yml|json)$/.test(path)) return false;
  return true;
}

/**
 * Stronger signal used only when inferring implementation work from an RFC
 * artifact plus accompanying files. The RFC document alone is authoring, not
 * implementation; once a review exists, however, implementationSurface above
 * still treats later RFC edits as semantic mutation.
 */
export function implementationSignalSurface(path: string): boolean {
  if (/^docs\/rfcs\/(?:archive\/(?:implemented|rejected|superseded)\/)?rfc-\d{4}-[^/]+\.md$/.test(path)) return false;
  return implementationSurface(path);
}
