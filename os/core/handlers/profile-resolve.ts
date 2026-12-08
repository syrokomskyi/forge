/*
<MODULE_CONTRACT>
<purpose>Shared active profile resolution for lifecycle commands (forge.dev, forge.build, forge.validate). Reads forge.yaml, resolves the active profile id, loads the profile YAML, and returns the StackProfile or null.</purpose>
<non-goals>
  <item>Do not implement command-specific logic — this is shared resolution only.</item>
  <item>Do not import from @warpgogol/* — this module is portable.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0674: initial shared profile resolution for lifecycle commands.</item>
</CHANGE_SUMMARY>
*/

import * as fs from "../../../src/utils/sync-fs.ts";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { resolveForgeRoot } from "../../../src/config/forge-config.ts";
import { loadStackProfile, type StackProfile } from "../../../src/profiles/stack-profile.ts";
import { parseProfileRef } from "../../../src/profiles/profile-ref.ts";
import {
  resolveProfileRef,
  scanNamespace,
  scanWorkspaceNamespaces,
  type ProfileNamespace,
} from "../../../src/profiles/resolve.ts";
import type { ForgeCommandInput, ForgeRuntimeContext } from "../../../src/types.ts";

export interface ResolvedProfile {
  profile: StackProfile;
  profilePath: string;
}

function readForgeYamlMap(workspaceRoot: string): Record<string, unknown> | undefined {
  const configPath = path.join(workspaceRoot, "forge.yaml");
  if (!fs.existsSync(configPath)) return undefined;
  try {
    return parseYaml(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function readProfileIdFromForgeYaml(workspaceRoot: string): string | undefined {
  const parsed = readForgeYamlMap(workspaceRoot);
  if (!parsed) return undefined;
  if (typeof parsed["profile"] === "string") return parsed["profile"];

  // Managed products adopted into a business control plane carry their chosen
  // lifecycle profile in business.profile. The top-level profile field is not
  // required there — central authority must not force duplicate standalone-project metadata.
  const business = parsed["business"] as Record<string, unknown> | undefined;
  if (business?.["role"] === "managed-product" && typeof business["profile"] === "string") {
    return business["profile"];
  }

  const project = parsed["project"] as Record<string, unknown> | undefined;
  if (project && Array.isArray(project["stack"]) && project["stack"].length > 0) {
    return project["stack"][0] as string;
  }
  return undefined;
}

function readPluginEntries(workspaceRoot: string): string[] {
  const parsed = readForgeYamlMap(workspaceRoot);
  const plugins = parsed?.["plugins"];
  return Array.isArray(plugins) ? plugins.filter((entry): entry is string => typeof entry === "string") : [];
}

function findProfilePath(namespace: ProfileNamespace, profile: StackProfile): string {
  try {
    for (const entry of fs.readdirSync(namespace.dir)) {
      if (!entry.endsWith(".yaml") || entry.startsWith(".")) continue;
      const candidate = path.join(namespace.dir, entry);
      try {
        if (loadStackProfile(candidate).id === profile.id) return candidate;
      } catch {
        // Invalid sibling profile — profile.validate owns reporting it.
      }
    }
  } catch {
    // Missing/unreadable namespace dir — fall back to the conventional path.
  }
  return path.join(namespace.dir, `${profile.id}.yaml`);
}

export interface LifecycleFlags {
  dryRun: boolean;
  profileIdOverride?: string;
}

export function resolveLifecycleFlags(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): LifecycleFlags {
  return {
    dryRun: context.dryRun || input.flags["dry-run"] === true,
    profileIdOverride:
      typeof input.flags["profile"] === "string" ? (input.flags["profile"] as string) : undefined,
  };
}

export function resolveActiveProfile(
  workspaceRoot: string,
  forgeRoot?: string,
  profileIdOverride?: string,
): ResolvedProfile | null {
  const root = forgeRoot ?? resolveForgeRoot(workspaceRoot);

  let profileId: string | undefined = profileIdOverride;

  if (!profileId) {
    profileId = readProfileIdFromForgeYaml(workspaceRoot);
  }

  if (!profileId) {
    return null;
  }

  const parsedRef = parseProfileRef(profileId);
  if (parsedRef.ok && parsedRef.ref.kind === "file") {
    const profilePath = path.resolve(workspaceRoot, parsedRef.ref.path);
    if (!fs.existsSync(profilePath)) return null;
    return { profile: loadStackProfile(profilePath), profilePath };
  }

  if (!parsedRef.ok) return null;

  // Runtime resolution scans the core profile catalog plus profile namespaces
  // contributed by the workspace's activated plugins. Managed products resolve
  // npm plugin paths through the business authority closure while forgeRoot
  // remains the central runtime package — authority and data stay in the right places.
  const coreNamespace = scanNamespace("core", path.join(root, "profiles"));
  const namespaces = [coreNamespace, ...scanWorkspaceNamespaces(workspaceRoot, readPluginEntries(workspaceRoot))];
  const resolution = resolveProfileRef(parsedRef.ref, namespaces);
  if (!resolution.ok) return null;
  const namespace =
    resolution.owner === "core"
      ? coreNamespace
      : namespaces.find((candidate) => candidate.owner === resolution.owner);
  const profilePath = namespace
    ? findProfilePath(namespace, resolution.profile)
    : path.join(root, "profiles", `${profileId}.yaml`);
  return { profile: resolution.profile, profilePath };
}
