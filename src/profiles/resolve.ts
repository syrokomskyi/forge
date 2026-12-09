/*
<MODULE_CONTRACT>
<purpose>RFC-0026: resolve parsed profile references against profile namespaces — core dir plus plugin-shipped profile directories. Pure resolution over provided namespaces: ambiguity detection (CREATE-PROFILE-02), unknown and removed ids (CREATE-PROFILE-01), and the needsFetch seam that lets create.ts perform fetch-on-bootstrap (wave 2b) and re-resolve.</purpose>
<non-goals>
  <item>Do not fetch from npm — the fetch seam only REPORTS that a fetch is needed.</item>
  <item>Do not scaffold — create.ts owns scaffolding.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>F-8 residual closure: exact version pins are enforced against locally resolved plugin versions — pin-mismatch refuses CREATE-PROFILE-03, never silently ignored.</item>
  <item>RFC-0026 wave 2a: namespaces, resolution order, ambiguity + removed-id refusals.</item>
</CHANGE_SUMMARY>
*/

import * as fs from "../utils/sync-fs.ts";
import { businessDiscoverySync, physicalPath } from "../business/runtime.ts";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { loadStackProfile, type StackProfile } from "./stack-profile.ts";
import type { ProfileRef } from "./profile-ref.ts";

/**
 * Non-enumerable trust marker: the namespace scan records the directory a
 * profile was loaded from. Never forgeable through yaml parsing.
 */
export const PROFILE_TEMPLATE_DIR: unique symbol = Symbol.for("forge.profileTemplateDir");

/** One namespace of profiles: core or a named plugin. */
export interface ProfileNamespace {
  /** "core" or the plugin id (npm name minus scope, e.g. "forge-astro"). */
  owner: string;
  /** Absolute directory the profiles were read from. */
  dir: string;
  /** Installed plugin package version when known — exact-pin enforcement input (F-8). */
  ownerVersion?: string;
  profiles: StackProfile[];
}

/** RFC-0026 triage: removed v9-era profile ids and their recorded reasons. */
export const REMOVED_PROFILES: Record<string, string> = {
  knowledge:
    "removed in the v10 triage — @warpgogol/werkstatt-knowledge has no v10 successor; resurrection path: a plugin claims the knowledge domain and ships its own profile (docs/reference/stack-profiles.md)",
  "godot-game":
    "removed in the v10 triage — no v10 plugin home exists for the Godot stack; resurrection path: a godot plugin ships forge-godot/godot-game (docs/reference/stack-profiles.md)",
  "phaser-game":
    "removed in the v10 triage — no v10 plugin home exists for the Phaser stack; resurrection path: a phaser plugin ships forge-phaser/phaser-game (docs/reference/stack-profiles.md)",
  "site-workshop":
    "removed in the v10 triage — werkstatt-studio private machinery, never belonged in the public CLI artifact (docs/reference/stack-profiles.md)",
};

export type ProfileResolution =
  | { ok: true; owner: string; profile: StackProfile }
  | { ok: false; ruleId: "CREATE-PROFILE-01"; kind: "unknown-profile"; id: string; removalReason: string | null }
  | { ok: false; ruleId: "CREATE-PROFILE-02"; kind: "ambiguous-bare-id"; id: string; collisions: string[] }
  | { ok: false; ruleId: "CREATE-PROFILE-03"; kind: "pin-mismatch"; id: string; pin: string; installed: string | null }
  | { ok: false; needsFetch: true; pluginId: string; profileId: string; versionPin: string | null };

/** Load every yaml profile in a namespace directory. Missing dir yields an empty namespace. */
export function scanNamespace(owner: string, dir: string): ProfileNamespace {
  const profiles: StackProfile[] = [];
  if (fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir)) {
      if (entry.endsWith(".yaml") && !entry.startsWith(".")) {
        const profile = loadStackProfile(path.join(dir, entry));
        // Plugin-shipped templates travel with the profile: the scan records
        // the namespace dir in a non-enumerable symbol so agents-generate can
        // resolve the relative rootAgentsMdTemplate there. The marker cannot
        // be forged through yaml parsing — loadStackProfile never copies
        // symbol-keyed properties — which keeps the absolute-path rejection
        // in selectRootTemplate intact against consumer-authored profiles.
        Object.defineProperty(profile, PROFILE_TEMPLATE_DIR, {
          value: dir,
          enumerable: false,
          configurable: true,
        });
        profiles.push(profile);
      }
    }
  }
  return { owner, dir, profiles };
}

/**
 * Resolve a parsed reference against namespaces. Order per RFC-0026:
 * qualified plugin form first (workspace-resolvable only — absence yields
 * needsFetch, never a scan of other namespaces), then bare-id scan across
 * core first then plugin namespaces in declaration order. Removed ids refuse
 * as CREATE-PROFILE-01 with the recorded removal reason.
 */
export function resolveProfileRef(ref: ProfileRef, namespaces: ProfileNamespace[]): ProfileResolution {
  if (ref.kind === "file") {
    // File form: the caller loads the file directly — resolution is trivially the file itself.
    const profile = loadStackProfile(ref.path);
    return { ok: true, owner: "file", profile };
  }

  if (ref.kind === "qualified") {
    const ns = namespaces.find((n) => n.owner === ref.pluginId);
    if (!ns) {
      return { ok: false, needsFetch: true, pluginId: ref.pluginId, profileId: ref.profileId, versionPin: ref.versionPin };
    }
    // REVIEW-RFC-0026 F-8 residual closure: a version pin is never silently
    // dropped when the plugin resolves locally. The pin is an exact-version
    // claim about the bytes the operator asked for — an installed version
    // differing from it (or an unreadable one, fail-closed) refuses.
    if (ref.versionPin) {
      if (!ns.ownerVersion || ns.ownerVersion !== ref.versionPin) {
        return {
          ok: false,
          ruleId: "CREATE-PROFILE-03",
          kind: "pin-mismatch",
          id: `${ref.pluginId}/${ref.profileId}`,
          pin: ref.versionPin,
          installed: ns.ownerVersion ?? null,
        };
      }
    }
    const profile = ns.profiles.find((p) => p.id === ref.profileId);
    if (!profile) {
      return refuseUnknown(ref.profileId);
    }
    return { ok: true, owner: ns.owner, profile };
  }

  // Bare form: scan core first, then plugins; collect every match.
  const ordered = [...namespaces.filter((n) => n.owner === "core"), ...namespaces.filter((n) => n.owner !== "core")];
  const matches: Array<{ owner: string; profile: StackProfile }> = [];
  for (const ns of ordered) {
    for (const p of ns.profiles) {
      if (p.id === ref.profileId) matches.push({ owner: ns.owner, profile: p });
    }
  }
  if (matches.length === 0) return refuseUnknown(ref.profileId);
  const distinctOwners = new Set(matches.map((m) => m.owner));
  if (distinctOwners.size > 1) {
    return {
      ok: false,
      ruleId: "CREATE-PROFILE-02",
      kind: "ambiguous-bare-id",
      id: ref.profileId,
      collisions: matches.map((m) => `${m.owner}/${m.profile.id}`),
    };
  }
  return { ok: true, owner: matches[0].owner, profile: matches[0].profile };
}


/**
 * Scan the profile namespaces of a workspace's activated plugins (wave 6).
 * `pluginEntries` are forge.yaml `plugins[]` strings — npm names or local
 * paths. Each resolvable plugin carrying `registers.profiles` in its manifest
 * contributes a namespace. Unresolvable or profile-less entries are skipped —
 * runtime resolution never fetches and never blocks on a missing plugin.
 */
export function scanWorkspaceNamespaces(workspaceRoot: string, pluginEntries: string[]): ProfileNamespace[] {
  const namespaces: ProfileNamespace[] = [];
  for (const rawEntry of pluginEntries) {
    if (typeof rawEntry !== "string" || rawEntry.length === 0) continue;
    try {
      const dir = probePluginDir(rawEntry, workspaceRoot);
      if (!dir) continue;
      const manifestPath = path.join(dir, "forge.plugin.yaml");
      if (!fs.existsSync(manifestPath)) continue;
      const manifest = parseYaml(fs.readFileSync(manifestPath, "utf8")) as {
        id?: string;
        registers?: { profiles?: string };
      };
      if (typeof manifest?.registers?.profiles !== "string") continue;
      const owner = typeof manifest.id === "string" ? manifest.id : rawEntry.replace(/^@warpgogol\//, "");
      const scanned = scanNamespace(owner, path.join(dir, manifest.registers.profiles.replace(/\/+$/, "")));
      // F-8: record the installed plugin version for exact-pin enforcement —
      // unreadable or absent stays undefined, which fails closed at resolution.
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as { version?: string };
        if (typeof pkg.version === "string") scanned.ownerVersion = pkg.version;
      } catch {
        // No readable version — pin enforcement fails closed at resolution time.
      }
      namespaces.push(scanned);
    } catch {
      // Unresolvable or malformed plugin — runtime resolution skips it.
    }
  }
  return namespaces;
}

/** Minimal plugin-dir probe mirroring sdk/loader.ts resolvePluginDir without the sdk dependency chain. */
function probePluginDir(entry: string, consumerRoot: string): string | null {
  // Discovery gates every species, local paths included: on unproven ground
  // the plugin entries themselves are unproven, so nothing resolves — a
  // malformed intermediate declaration must not pick which plugin tree runs.
  const discovery = businessDiscoverySync(consumerRoot);
  const businessRoot = discovery.root;
  const unproven = discovery.uncertain;
  if (!unproven && (entry.startsWith("./") || entry.startsWith("packages/") || entry.startsWith("/"))) {
    const p = path.resolve(consumerRoot, entry);
    if (fs.existsSync(path.join(p, "forge.plugin.yaml")) || fs.existsSync(path.join(p, "package.json"))) return p;
  }
  const resolutionRoots = unproven
    ? []
    : businessRoot !== null && businessRoot !== physicalPath(consumerRoot)
      ? [businessRoot]
      : [consumerRoot];
  for (const root of resolutionRoots) {
    const nm = path.join(root, "node_modules", entry);
    if (fs.existsSync(nm)) return nm;
    const scopedNm = path.join(root, "node_modules", "@warpgogol", entry);
    if (fs.existsSync(scopedNm)) return scopedNm;
  }
  return null;
}

function refuseUnknown(id: string): ProfileResolution {
  return {
    ok: false,
    ruleId: "CREATE-PROFILE-01",
    kind: "unknown-profile",
    id,
    removalReason: REMOVED_PROFILES[id] ?? null,
  };
}
