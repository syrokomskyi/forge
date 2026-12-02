/*
<MODULE_CONTRACT>
<purpose>RFC-0026: parse stack-profile references — filesystem path form, qualified plugin form (`<plugin>/<profile>[@version]`), and bare id form — into a typed discriminated union. Pure string parsing, no IO.</purpose>
<non-goals>
  <item>Do not resolve references against namespaces — that is the resolver in stack-profile.ts.</item>
  <item>Do not fetch — network resolution lives in fetch.ts.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0026 wave 2a: initial parser — three reference forms per the accepted design.</item>
</CHANGE_SUMMARY>
*/

/** A parsed profile reference — one per legal input form. */
export type ProfileRef =
  | { kind: "file"; path: string }
  | { kind: "qualified"; pluginId: string; profileId: string; versionPin: string | null }
  | { kind: "bare"; profileId: string };

export type ProfileRefParseResult = { ok: true; ref: ProfileRef } | { ok: false; reason: string };

const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/;
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;

/**
 * Parse a `--profile` reference string. Discriminators, in order:
 * 1. filesystem path form — starts with `./` or `/`, or ends with `.yaml`;
 * 2. qualified plugin form — exactly one `/` separating plugin and profile id,
 *    optional `@<semver>` version pin on the profile segment;
 * 3. bare id — a single segment.
 */
export function parseProfileRef(input: string): ProfileRefParseResult {
  if (typeof input !== "string" || input.trim().length === 0) {
    return { ok: false, reason: "empty profile reference" };
  }
  const raw = input.trim();

  if (raw.startsWith("./") || raw.startsWith("/") || raw.endsWith(".yaml")) {
    return { ok: true, ref: { kind: "file", path: raw } };
  }

  const segments = raw.split("/");
  if (segments.length > 2) {
    return { ok: false, reason: `malformed reference "${raw}" — at most one "/" separates plugin and profile id` };
  }

  // Version pin splits off the last segment; legal on the qualified form only.
  const last = segments[segments.length - 1];
  const atIdx = last.indexOf("@");
  let versionPin: string | null = null;
  let profileSegment = last;
  if (atIdx !== -1) {
    versionPin = last.slice(atIdx + 1);
    profileSegment = last.slice(0, atIdx);
    if (!VERSION_RE.test(versionPin)) {
      return { ok: false, reason: `malformed version pin "@${versionPin}" — expected exact semver (e.g. @1.4.0)` };
    }
    if (segments.length === 1) {
      return { ok: false, reason: `version pins require the qualified form <plugin>/<profile>@version, got "${raw}"` };
    }
  }

  if (!ID_RE.test(profileSegment)) {
    return { ok: false, reason: `malformed profile id "${profileSegment}"` };
  }

  if (segments.length === 2) {
    const pluginId = segments[0];
    if (!ID_RE.test(pluginId)) {
      return { ok: false, reason: `malformed plugin id "${pluginId}"` };
    }
    return { ok: true, ref: { kind: "qualified", pluginId, profileId: profileSegment, versionPin } };
  }

  return { ok: true, ref: { kind: "bare", profileId: profileSegment } };
}
