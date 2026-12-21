/*
<MODULE_CONTRACT>
<purpose>
Plugin loader (Werkstatt RFC-1648) — discover, verify, register, activate.
Fail-closed at every phase: a plugin failing any phase is entirely absent —
partial activation is impossible. Strict forgeRange compatibility; plugin
dependencies resolve refuse-on-conflict (never silent dedupe, never multi-instance).
Public npm and project-local plugins are the same species — one code path.
</purpose>
<non-goals><item>No compile cache in v1 — plugins ship compiled dist or plain-JS.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>F-0065: export semverSatisfies so the cut preflight evaluates plugin ranges under the same deliberately minimal grammar the loader enforces</item><item>RFC-1648 (WP-5): initial loader.</item></CHANGE_SUMMARY>
*/

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { parse as parseYaml } from "yaml";

import { createPluginContext, type ContextHostServices } from "./context.ts";
import { businessDiscoverySync, physicalPath } from "../business/runtime.ts";
import { commandMetadataProblems } from "./command-metadata.ts";
import { LIFECYCLE_HOOKS, PluginLoadError, type CommandModule, type ContractNodeModule, type HookModule, type PluginContext, type PluginManifest } from "./types.ts";

/** The running core version — plugins' forgeRange is checked against this. */
export function coreVersion(): string {
  // The compiled artifact lives one level deeper than the source module
  // (dist/src/sdk/loader.js vs src/sdk/loader.ts) — probe both layouts.
  const here = import.meta.dirname ?? __dirname;
  for (const candidate of ["../../package.json", "../../../package.json"]) { // pkg-health-10: defensive probe — each candidate intentionally misses in one layout (src vs dist) and hits in the other; miss is the designed path
    try {
      const pkg = JSON.parse(readFileSync(join(here, candidate), "utf8")) as { name?: string; version?: string };
      if (pkg.name === "@warpgogol/forge" && typeof pkg.version === "string") {
        return pkg.version;
      }
    } catch {
      // try the next layout candidate
    }
  }
  return "10.0.0";
}

export function semverSatisfies(version: string, range: string): boolean {
  // REVIEW-RFC-0026 round-1 F-5: correct npm caret semantics — ^x.y.z admits
  // <(x+1).0.0 for x>0, <0.(y+1).0 for y>0, exactly 0.0.z otherwise. Anchored
  // parsing — trailing garbage and prerelease suffixes never silently strip.
  const parse = (v: string): [number, number, number] => {
    const m = v.match(/^(\d+)\.(\d+)\.(\d+)$/);
    if (!m) throw new Error(`unparseable version: ${v}`);
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  };
  const cmp = (a: [number, number, number], b: [number, number, number]): number => {
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
    return 0;
  };
  const v = parse(version);
  if (range.startsWith("^")) {
    const rp = parse(range.slice(1));
    if (cmp(v, rp) < 0) return false;
    if (rp[0] > 0) return v[0] === rp[0];
    if (rp[1] > 0) return v[0] === 0 && v[1] === rp[1];
    return cmp(v, rp) === 0;
  }
  if (/^>=\d+\.\d+\.\d+$/.test(range)) {
    return cmp(v, parse(range.slice(2))) >= 0;
  }
  const ep = parse(range);
  return cmp(v, ep) === 0;
}

const KNOWN_CAPABILITIES = new Set(["filesystem", "network", "processSpawn", "gitMutation", "envKeys", "forgeState", "primaryState", "cacheClone", "runtimeClosure"]);

export function verifyManifest(raw: unknown, pluginDir: string): PluginManifest {
  const m = raw as Partial<PluginManifest>;
  if (!m || typeof m !== "object") throw new PluginLoadError("manifest-invalid", "manifest is not an object");
  if (!m.id || typeof m.id !== "string") throw new PluginLoadError("manifest-invalid", "manifest.id missing");
  if (!m.version) throw new PluginLoadError("manifest-invalid", `manifest.version missing`, m.id);
  if (!m.forgeRange) throw new PluginLoadError("manifest-invalid", "manifest.forgeRange missing — strict compatibility is required", m.id);
  for (const key of Object.keys(m.capabilities ?? {})) {
    if (!KNOWN_CAPABILITIES.has(key)) {
      throw new PluginLoadError("capability-unknown", `unknown capability declared: ${key}`, m.id);
    }
  }
  const runtimeClosure = m.capabilities?.runtimeClosure;
  if (runtimeClosure !== undefined && runtimeClosure !== "none" && runtimeClosure !== "read") {
    throw new PluginLoadError("manifest-invalid", `capabilities.runtimeClosure must be none|read, got: ${JSON.stringify(runtimeClosure)}`, m.id);
  }
  // registers.hooks entries are module paths — validated at load, not here.
  // RFC-0026: registers.profiles — package-relative directory string or absent;
  // anything else fails the plugin load closed, same discipline as forgeRange.
  const profiles = m.registers?.profiles;
  if (profiles !== undefined) {
    if (typeof profiles !== "string" || profiles.length === 0 || profiles.startsWith("/") || profiles === ".." || profiles.startsWith("../") || profiles.includes("/../") || profiles.includes("\\") || profiles.endsWith("/..")) { // pkg-health-10: detection literal — traversal-sequence guard, not a path reference
      throw new PluginLoadError(
        "manifest-invalid",
        `registers.profiles must be a package-relative directory string, got: ${JSON.stringify(profiles)}`,
        m.id,
      );
    }
  }
  void pluginDir;
  return { schema: "forge:plugin-manifest/v1", ...m } as PluginManifest;
}

export interface LoadedPlugin {
  manifest: PluginManifest;
  ctx: PluginContext;
  commands: CommandModule[];
  contractNodes: ContractNodeModule[];
  hooks: HookModule[];
  skillsDir: string | null;
  /** RFC-0026: absolute path of the plugin-shipped stack-profile directory, null when undeclared. */
  profilesDir: string | null;
  dir: string;
}

export interface LoadResult {
  ok: true;
  plugins: LoadedPlugin[];
}

/**
 * Resolve a plugin entry — npm package name or project-local path — to its
 * directory. One code path for both species: locality is discovery, never capability.
 */
export interface PluginResolutionOptions {
  /** Explicit npm-resolution roots for non-authoritative verifier execution.
      When supplied, project-local plugin entries are refused and business
      authority discovery is not consulted: the caller owns the closure. */
  resolutionRoots?: string[];
}

function resolveEntryInRoots(entry: string, resolutionRoots: string[]): string | null {
  for (const root of resolutionRoots) {
    const nm = join(root, "node_modules", entry);
    if (existsSync(nm)) return nm;
    const scopedNm = join(root, "node_modules", "@warpgogol", entry);
    if (existsSync(scopedNm)) return scopedNm;
  }
  return null;
}

interface PluginLocation {
  dir: string;
  /** Root whose node_modules is the trusted installation closure for npm species. */
  runtimeClosureRoot: string;
}

function resolvePluginLocation(entry: string, consumerRoot: string, options: PluginResolutionOptions = {}): PluginLocation {
  const localEntry = entry.startsWith("./") || entry.startsWith("packages/") || isAbsolute(entry);
  if (options.resolutionRoots !== undefined) {
    if (localEntry) {
      throw new PluginLoadError("manifest-invalid", `project-local plugin entries are not valid in an explicit verifier closure: ${entry}`, entry);
    }
    for (const root of options.resolutionRoots) {
      const explicit = resolveEntryInRoots(entry, [root]);
      if (explicit !== null) return { dir: explicit, runtimeClosureRoot: root };
    }
    throw new PluginLoadError("manifest-invalid", `plugin entry unresolvable in verifier closure: ${entry}`, entry);
  }

  // Discovery gates every species, local paths included — on unproven ground
  // the plugin entries are themselves unproven, so nothing resolves.
  const discoveryEarly = businessDiscoverySync(consumerRoot);
  if (!discoveryEarly.uncertain && localEntry) {
    const p = resolve(consumerRoot, entry);
    if (existsSync(join(p, "forge.plugin.yaml")) || existsSync(join(p, "package.json"))) {
      return { dir: p, runtimeClosureRoot: consumerRoot };
    }
  }
  // npm species: in a managed product the authority root's node_modules is the
  // only governed resolution closure. Product-local plugin development uses an
  // explicit project-local path entry above; npm fallback inside a product would
  // silently escape the pinned business runtime closure.
  // Fail-closed resolution: on unproven ground (uncertain, no proven root)
  // the consumer's own node_modules is not authority-free — resolution is
  // confined to nothing rather than escaping the pinned business closure.
  const discovery = discoveryEarly;
  const businessRoot = discovery.root;
  const unproven = discovery.uncertain;
  const resolutionRoots = unproven
    ? []
    : businessRoot !== null && businessRoot !== physicalPath(consumerRoot)
      ? [businessRoot]
      : [consumerRoot];
  for (const root of resolutionRoots) {
    const resolved = resolveEntryInRoots(entry, [root]);
    if (resolved !== null) return { dir: resolved, runtimeClosureRoot: root };
  }
  throw new PluginLoadError("manifest-invalid", `plugin entry unresolvable: ${entry}`, entry);
}

export function resolvePluginDir(entry: string, consumerRoot: string, options: PluginResolutionOptions = {}): string {
  return resolvePluginLocation(entry, consumerRoot, options).dir;
}

export async function loadPlugin(entry: string, consumerRoot: string, host: ContextHostServices, options: PluginResolutionOptions = {}): Promise<LoadedPlugin> {
  const location = resolvePluginLocation(entry, consumerRoot, options);
  const dir = location.dir;
  const manifestPath = join(dir, "forge.plugin.yaml");
  if (!existsSync(manifestPath)) {
    throw new PluginLoadError("manifest-invalid", `forge.plugin.yaml missing in ${dir}`, entry);
  }
  const manifest = verifyManifest(parseYaml(readFileSync(manifestPath, "utf8")), dir);

  // Strict compatibility — fail-closed, no degraded modes.
  const core = coreVersion();
  if (!semverSatisfies(core, manifest.forgeRange)) {
    throw new PluginLoadError(
      "forgerange-violation",
      `plugin "${manifest.id}" requires forge ${manifest.forgeRange}, running core is ${core}`,
      manifest.id,
    );
  }

  const ctx = createPluginContext(manifest, {
    ...host,
    runtimeClosureRoot: join(location.runtimeClosureRoot, "node_modules"),
  });

  // Register command modules — fail-closed: any violation, the plugin is entirely absent.
  const commands: CommandModule[] = [];
  for (const modulePath of manifest.registers.commands ?? []) {
    const abs = join(dir, modulePath);
    if (!existsSync(abs)) {
      throw new PluginLoadError("registration-refused", `command module missing: ${modulePath}`, manifest.id);
    }
    const mod = (await import(pathToFileURL(abs).href)) as { default?: CommandModule; command?: CommandModule };
    const command = mod.default ?? mod.command;
    if (!command || typeof command.id !== "string" || typeof command.run !== "function") {
      throw new PluginLoadError("registration-refused", `command module ${modulePath} does not implement CommandModule`, manifest.id);
    }
    const metadataProblems = commandMetadataProblems(command);
    if (metadataProblems.length > 0) {
      throw new PluginLoadError(
        "registration-refused",
        `command module ${modulePath} declares invalid metadata: ${metadataProblems.join("; ")}`,
        manifest.id,
      );
    }
    commands.push(command);
  }

  // Register typed contract-node modules — same trusted closure and fail-closed
  // activation rule as commands. Executor references are namespaced by plugin id
  // here so two plugins cannot collide or impersonate one another's executor.
  const contractNodes: ContractNodeModule[] = [];
  for (const modulePath of manifest.registers.contractNodes ?? []) {
    const abs = join(dir, modulePath);
    if (!existsSync(abs)) {
      throw new PluginLoadError("registration-refused", `contract node module missing: ${modulePath}`, manifest.id);
    }
    const mod = (await import(pathToFileURL(abs).href)) as {
      node?: ContractNodeModule["node"];
      execute?: ContractNodeModule["execute"];
      default?: ContractNodeModule;
    };
    const exported = mod.default ?? { node: mod.node, execute: mod.execute } as ContractNodeModule;
    if (!exported.node || typeof exported.node !== "object" || typeof exported.execute !== "function") {
      throw new PluginLoadError("registration-refused", `contract node module ${modulePath} does not export node and execute`, manifest.id);
    }
    const executorRef = exported.node.executorRef.startsWith(`${manifest.id}.`)
      ? exported.node.executorRef
      : `${manifest.id}.${exported.node.executorRef}`;
    contractNodes.push({
      node: { ...exported.node, executorRef },
      execute: exported.execute,
    });
  }

  // Register lifecycle-hook modules — fail-closed: each module's declared hook
  // must be in the closed vocabulary; duplicates within one plugin refuse.
  const hooks: HookModule[] = [];
  const seenHooks = new Set<string>();
  for (const hookPath of manifest.registers.hooks ?? []) {
    const abs = join(dir, hookPath);
    if (!existsSync(abs)) {
      throw new PluginLoadError("registration-refused", `hook module missing: ${hookPath}`, manifest.id);
    }
    const mod = (await import(pathToFileURL(abs).href)) as { default?: HookModule; hook?: HookModule };
    const hookMod = mod.default ?? mod.hook;
    if (!hookMod || typeof hookMod.run !== "function" || !LIFECYCLE_HOOKS.includes(hookMod.hook)) {
      throw new PluginLoadError("registration-refused", `hook module ${hookPath} does not implement HookModule`, manifest.id);
    }
    if (seenHooks.has(hookMod.hook)) {
      throw new PluginLoadError("registration-refused", `duplicate hook implementation: ${hookMod.hook}`, manifest.id);
    }
    seenHooks.add(hookMod.hook);
    hooks.push(hookMod);
  }

  const skillsDir = manifest.registers.skills ? join(dir, manifest.registers.skills) : null;
  const profilesDir = manifest.registers.profiles ? join(dir, manifest.registers.profiles.replace(/\/+$/, "")) : null;
  return { manifest, ctx, commands, contractNodes, hooks, skillsDir, profilesDir, dir };
}

/** Plugin dependency resolution — refuse-on-conflict across the active set. */
export function checkPluginDependencyConflicts(manifests: PluginManifest[]): void {
  const versions = new Map<string, { version: string; requiredBy: Array<[string, string]> }>();
  for (const m of manifests) {
    versions.set(m.id, { version: m.version, requiredBy: [] });
  }
  for (const m of manifests) {
    for (const [depId, range] of Object.entries(m.pluginDependencies ?? {})) {
      const dep = versions.get(depId);
      if (!dep) {
        throw new PluginLoadError("dependency-conflict", `plugin "${m.id}" requires absent plugin "${depId}"`, m.id);
      }
      dep.requiredBy.push([m.id, range]);
      if (!semverSatisfies(dep.version, range)) {
        throw new PluginLoadError(
          "dependency-conflict",
          `plugin "${m.id}" requires ${depId} ${range}, active version is ${dep.version} — refuse-on-conflict`,
          m.id,
        );
      }
    }
  }
}
