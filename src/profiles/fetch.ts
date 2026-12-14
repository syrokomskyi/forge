/*
<MODULE_CONTRACT>
<purpose>RFC-0026 wave 2b: fetch-on-bootstrap — read the npm packument once, select the highest plugin version whose peerDependencies["@warpgogol/forge"] admits the running CLI, fetch the tarball, verify dist.integrity, and extract atomically (temp-dir + rename) into the user-level integrity-keyed cache. Read-only extraction: no lifecycle scripts ever execute, only yaml documents under the declared profiles directory are consumed downstream.</purpose>
<non-goals>
  <item>Do not resolve references — resolve.ts owns that; this module only materializes plugin profile directories.</item>
  <item>Do not implement a general npm client — exactly the packument+tarball reads creation needs.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Residual closure: shared marker validation across all cache reads (scanFetchedCache included); offline cache hits re-prove peer compatibility against the running CLI (F-5); plugin.tgz exemption is the exact self-written path, never a nested namesake.</item>
  <item>RFC-0026 wave 2b: packument read, compatibility-filtered version selection, integrity-verified atomic extraction, offline mode.</item>
  <item>REVIEW-RFC-0026 F-3/F-4/F-5/F-6/F-9 hardening: tarball entry-type and traversal validation pre-extraction; mandatory dist.integrity with lossless hashed cache keys and marker-verified hits; correct 0.x caret semantics with fail-closed unsupported range grammar; absent peer ranges are incompatible, never silent admissions; only authoritative 404 legitimizes the bare-name fallback; cache hits serve their stored integrity in provenance.</item>
</CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import { mkdtempSync, existsSync, mkdirSync, renameSync, readFileSync, writeFileSync, rmSync, readdirSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { parse as parseYaml } from "yaml";

export type FetchRefusal =
  | { ruleId: "CREATE-PROFILE-03"; kind: "incompatible-plugin"; requiredCli: string; pluginId: string }
  | { ruleId: "CREATE-PROFILE-04"; kind: "fetch-failed"; cause: string; pluginId: string }
  | { ruleId: "CREATE-PROFILE-05"; kind: "offline-cache-miss"; pluginId: string };

export type FetchResult =
  | { ok: true; npmName: string; version: string; integrity: string; extractDir: string; profilesDir: string | null; fromCache: boolean }
  | { ok: false; refusal: FetchRefusal };

export interface FetchOptions {
  /** Registry base URL — defaults to npm_config_registry env or https://registry.npmjs.org. */
  registryBase?: string;
  /** Running CLI version — compatibility filter input. */
  cliVersion: string;
  /** Exact version pin from the reference, or null for compatibility-filtered selection. */
  versionPin: string | null;
  /** Offline mode — only integrity-keyed cache hits, no network. */
  offline?: boolean;
  /** Cache root override (tests) — default user-level cache home. */
  cacheRoot?: string;
  /** Injectable fetch for tests — defaults to global fetch. */
  fetchFn?: typeof fetch;
}

interface PackumentVersion {
  version: string;
  peerDependencies?: Record<string, string>;
  dist?: { tarball?: string; integrity?: string; shasum?: string };
}

/**
 * Minimal exact semver — caret ranges (with correct 0.x semantics), >= ranges,
 * exact pins, and disjunctions of those supported atoms. Unsupported range
 * grammar (intersections, wildcards, tildes, prereleases) fails CLOSED — an unevaluable compatibility claim is never a
 * compatibility admission (REVIEW-RFC-0026 F-5).
 */
export function semverSatisfies(version: string, range: string): boolean {
  const parse = (v: string): [number, number, number] | null => {
    const core = v.split(/[-+]/)[0];
    if (!/^\d+\.\d+\.\d+$/.test(core)) return null;
    const [maj, min, pat] = core.split(".").map((x) => Number.parseInt(x ?? "0", 10) || 0);
    return [maj, min, pat];
  };
  const cmp = (a: [number, number, number], b: [number, number, number]): number => {
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
    return 0;
  };
  const atomSatisfies = (
    versionParts: [number, number, number],
    atom: string,
  ): boolean | null => {
    const [maj, min, pat] = versionParts;
    if (atom.startsWith("^")) {
      const rp = parse(atom.slice(1));
      if (!rp) return null;
      // npm caret semantics: ^x.y.z admits <(x+1).0.0 for x>0; ^0.y.z admits
      // <0.(y+1).0 for y>0; ^0.0.z admits exactly 0.0.z.
      if (cmp([maj, min, pat], rp) < 0) return false;
      if (rp[0] > 0) return maj === rp[0];
      if (rp[1] > 0) return maj === 0 && min === rp[1];
      return maj === 0 && min === 0 && pat === rp[2];
    }
    if (/^>=\d+\.\d+\.\d+$/.test(atom)) {
      const rp = parse(atom.slice(2));
      if (!rp) return null;
      return cmp([maj, min, pat], rp) >= 0;
    }
    if (/^\d+\.\d+\.\d+$/.test(atom)) {
      const ep = parse(atom);
      if (!ep) return null;
      return cmp([maj, min, pat], ep) === 0;
    }
    return null;
  };
  const vParsed = parse(version);
  if (!vParsed) return false;
  const r = range.trim();
  // npm peer ranges in the first-party plugin line use a simple disjunction
  // across supported atoms (`^10.1.0 || ^11.0.0`). Admit exactly that shape:
  // every alternative must independently parse through the supported grammar;
  // intersections, wildcards, tildes, and prerelease grammar still fail closed.
  if (r.includes("||")) {
    const alternatives = r.split("||").map((part) => part.trim());
    if (alternatives.length < 2 || alternatives.some((part) => part.length === 0)) return false;
    let admitted = false;
    for (const alternative of alternatives) {
      const result = atomSatisfies(vParsed, alternative);
      if (result === null) return false;
      admitted ||= result;
    }
    return admitted;
  }
  return atomSatisfies(vParsed, r) ?? false;
}

function compareSemver(a: string, b: string): number {
  const pa = a.split(/[-+]/)[0].split(".").map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[-+]/)[0].split(".").map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

export function defaultCacheRoot(): string {
  const xdg = process.env.XDG_CACHE_HOME;
  return path.join(xdg && xdg.length > 0 ? xdg : path.join(homedir(), ".cache"), "forge", "plugin-profiles");
}

function integrityOf(buf: Buffer): string {
  return `sha512-${createHash("sha512").update(buf).digest("base64")}`;
}

/**
 * Fetch a plugin's profile surface by bootstrap. npm name resolution mirrors
 * the workspace loader: scoped `@warpgogol/<id>` first, bare `<id>` on 404.
 */

/** REVIEW-RFC-0026 residual: response bodies are attacker-sized. Real packuments
 * run a few MiB at most; real plugin tarballs hundreds of KiB. Caps are enforced
 * DURING the read — checking after arrayBuffer() would already have paid the memory. */
export const MAX_PACKUMENT_BYTES = 32 * 1024 * 1024;
export const MAX_TARBALL_BYTES = 64 * 1024 * 1024;

async function readBodyCapped(res: Response, capBytes: number): Promise<{ ok: true; buf: Buffer } | { ok: false; cause: string }> {
  const lenHeader = res.headers?.get?.("content-length");
  if (lenHeader != null && Number(lenHeader) > capBytes) {
    return { ok: false, cause: `content-length ${lenHeader} exceeds the ${capBytes}-byte cap` };
  }
  const body = (res as { body?: { getReader?: () => { read: () => Promise<{ done: boolean; value?: Uint8Array }>; cancel: () => Promise<void> } } }).body;
  if (!body?.getReader) {
    // Test doubles and exotic runtimes without web streams: fall back to a
    // post-hoc cap — still honest for real servers, never a bypass for real bytes.
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > capBytes) return { ok: false, cause: `body ${buf.byteLength} bytes exceeds the ${capBytes}-byte cap` };
    return { ok: true, buf };
  }
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value?.byteLength ?? 0;
    if (total > capBytes) {
      await reader.cancel();
      return { ok: false, cause: `body exceeds the ${capBytes}-byte cap mid-stream` };
    }
    if (value) chunks.push(Buffer.from(value));
  }
  return { ok: true, buf: Buffer.concat(chunks) };
}

export async function fetchPluginProfiles(pluginId: string, opts: FetchOptions): Promise<FetchResult> {
  const registry = (opts.registryBase ?? process.env.npm_config_registry ?? "https://registry.npmjs.org").replace(/\/+$/, "");
  const cacheRoot = opts.cacheRoot ?? defaultCacheRoot();
  const fetcher = opts.fetchFn ?? fetch;

  const candidates = [`@warpgogol/${pluginId}`, pluginId];
  let npmName: string | null = null;
  let packument: { versions?: Record<string, PackumentVersion> } | null = null;
  let lastError = "";

  if (!opts.offline) {
    for (const candidate of candidates) {
      try {
        const res = await fetcher(`${registry}/${encodeURIComponent(candidate).replace("%40", "@")}`, {
          headers: { accept: "application/json" },
        });
        if (res.status === 404) {
          lastError = `packument not found: ${candidate}`;
          continue;
        }
        if (!res.ok) {
          // REVIEW-RFC-0026 F-6: only an authoritative 404 legitimizes the
          // bare-name fallback — every other failure is terminal, never a
          // namespace-substitution path.
          return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: `packument read failed: ${candidate} — HTTP ${res.status}`, pluginId } };
        }
        const packed = await readBodyCapped(res, MAX_PACKUMENT_BYTES);
        if (!packed.ok) {
          return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: `packument read failed: ${candidate} — ${packed.cause}`, pluginId } };
        }
        packument = JSON.parse(packed.buf.toString("utf8")) as typeof packument;
        npmName = candidate;
        break;
      } catch (err) {
        return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: `packument read failed: ${candidate} — ${(err as Error).message}`, pluginId } };
      }
    }
    if (!packument || !npmName) {
      // Offline-cache fallback is legal even when the network failed: a cache hit needs no network.
      const hit = findCacheHit(cacheRoot, pluginId, opts.versionPin, opts.cliVersion);
      if (hit) return hit;
      return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: lastError || "no candidate resolved", pluginId } };
    }
  }

  // Offline mode: cache-only, keyed by pluginId directory scan.
  if (opts.offline) {
    const hit = findCacheHit(cacheRoot, pluginId, opts.versionPin, opts.cliVersion);
    if (hit) return hit;
    return { ok: false, refusal: { ruleId: "CREATE-PROFILE-05", kind: "offline-cache-miss", pluginId } };
  }

  const versions = Object.values(packument!.versions ?? {});
  if (versions.length === 0) {
    return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: "packument carries no versions", pluginId } };
  }

  // Version selection: pinned exact version, else highest whose peer range admits the CLI.
  let selected: PackumentVersion | null = null;
  if (opts.versionPin) {
    selected = versions.find((v) => v.version === opts.versionPin) ?? null;
    if (!selected) {
      return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: `pinned version ${opts.versionPin} not published`, pluginId } };
    }
    const range = selected.peerDependencies?.["@warpgogol/forge"];
    if (!range || !semverSatisfies(opts.cliVersion, range)) {
      return { ok: false, refusal: { ruleId: "CREATE-PROFILE-03", kind: "incompatible-plugin", requiredCli: range ?? "unverifiable — no @warpgogol/forge peer range declared", pluginId } };
    }
  } else {
    const sorted = [...versions].sort((a, b) => compareSemver(b.version, a.version));
    for (const v of sorted) {
      const range = v.peerDependencies?.["@warpgogol/forge"];
      // REVIEW-RFC-0026 F-5: a version without a forge peer range makes no
      // compatibility claim — silence is not compatibility; fail closed.
      if (range && semverSatisfies(opts.cliVersion, range)) {
        selected = v;
        break;
      }
    }
    if (!selected) {
      const newest = sorted[0];
      const range = newest?.peerDependencies?.["@warpgogol/forge"] ?? "unknown";
      return { ok: false, refusal: { ruleId: "CREATE-PROFILE-03", kind: "incompatible-plugin", requiredCli: range, pluginId } };
    }
  }

  const tarballUrl = selected.dist?.tarball;
  if (!tarballUrl) {
    return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: `version ${selected.version} carries no dist.tarball`, pluginId } };
  }

  // REVIEW-RFC-0026 F-4: integrity is mandatory — a version without
  // dist.integrity can never enter the cache or the consumer's project.
  const declaredIntegrity = selected.dist?.integrity ?? "";
  if (!declaredIntegrity) {
    return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: `version ${selected.version} declares no dist.integrity — unverifiable bytes refused`, pluginId } };
  }
  // Lossless cache key: sha256 of the exact integrity string — the lossy
  // character-replacement encoding could collide distinct integrities.
  const integrityKey = createHash("sha256").update(declaredIntegrity).digest("hex").slice(0, 32);
  const cacheKey = `${encodeURIComponent(npmName!)}/${selected.version}/${integrityKey}`;
  const finalDir = path.join(cacheRoot, cacheKey);
  if (existsSync(path.join(finalDir, ".complete"))) {
    // F-4: a cache hit is verified bytes only when its completion marker
    // attests EXACTLY the packument-declared integrity.
    try {
      if (readFileSync(path.join(finalDir, ".complete"), "utf8") !== declaredIntegrity) {
        rmSync(finalDir, { recursive: true, force: true });
      } else {
        return materialize(npmName!, selected.version, declaredIntegrity, finalDir, true);
      }
    } catch {
      rmSync(finalDir, { recursive: true, force: true });
    }
  }

  // Fetch + verify + atomic extract.
  let tarball: Buffer;
  try {
    const res = await fetcher(tarballUrl);
    if (!res.ok) {
      return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: `tarball HTTP ${res.status}`, pluginId } };
    }
    const capped = await readBodyCapped(res, MAX_TARBALL_BYTES);
    if (!capped.ok) {
      return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: `tarball — ${capped.cause}`, pluginId } };
    }
    tarball = capped.buf;
  } catch (err) {
    return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: `tarball fetch — ${(err as Error).message}`, pluginId } };
  }

  if (integrityOf(tarball) !== declaredIntegrity) {
    return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: "tarball integrity mismatch — refusing to use unverified bytes", pluginId } };
  }

  // Atomic extraction: staging dir INSIDE the cache root so the final rename
  // never crosses filesystems (EXDEV — /tmp is commonly a different mount than
  // ~/.cache); temp dir, verify shape, rename into the integrity-keyed final path.
  mkdirSync(cacheRoot, { recursive: true });
  const tmp = mkdtempSync(path.join(cacheRoot, ".staging-"));
  try {
    writeFileSync(path.join(tmp, "plugin.tgz"), tarball);
    // REVIEW-RFC-0026 F-3: inspect entries BEFORE extraction — reject any
    // entry that is not a regular file or directory, or whose name escapes
    // the extraction root (absolute, drive-letter, .. traversal). GNU tar
    // reports entry types in its verbose listing.
    const listing = execFileSync("tar", ["--force-local", "-tzvf", path.join(tmp, "plugin.tgz")], { stdio: "pipe", encoding: "utf8" }) as string;
    for (const line of listing.split("\n")) {
      if (!line.trim()) continue;
      const typeChar = line[0];
      if (typeChar !== "-" && typeChar !== "d") {
        return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: `tarball carries a non-file entry (type "${typeChar}") — symlink/link/device entries are refused`, pluginId } };
      }
      const name = line.split(/\s+/).slice(5).join(" ");
      const normalized = path.posix.normalize(name);
      if (path.posix.isAbsolute(name) || /^[A-Za-z]:/.test(name) || normalized.startsWith("..") || normalized.includes("/../")) { // pkg-health-10: detection literal — the guard refuses traversal sequences, not a path reference
        return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: `tarball entry escapes the extraction root: ${name}`, pluginId } };
      }
    }
    execFileSync("tar", ["--force-local", "-xzf", path.join(tmp, "plugin.tgz"), "-C", tmp], { stdio: "pipe" });
    // REVIEW-RFC-0026 round-1 F-3: the verbose-listing scan is defense-in-depth
    // only — archive-controlled metadata can desynchronize it. The reliable
    // check is post-extraction: lstat every node and refuse any non-regular,
    // non-directory entry (symlink, fifo, device) regardless of how the
    // archive described it.
    const rejectNonRegular = (dir: string): string | null => {
      for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        const st = lstatSync(full);
        if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) return full;
        if (st.isDirectory()) {
          const nested = rejectNonRegular(full);
          if (nested) return nested;
        }
      }
      return null;
    };
    {
      const bad = rejectNonRegular(tmp);
      // Residual closure: the exemption names EXACTLY the archive this module
      // wrote (tmp/plugin.tgz) — never a nested namesake. A tarball-carrying
      // symlink at package/plugin.tgz would otherwise ride the exemption into
      // the integrity-keyed cache.
      if (bad && bad !== path.join(tmp, "plugin.tgz")) {
        return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: `extracted tree carries a non-regular entry at ${bad} — symlink/device entries are refused`, pluginId } };
      }
    }
    const extractedRoot = path.join(tmp, "package");
    if (!existsSync(path.join(extractedRoot, "forge.plugin.yaml"))) {
      return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: "tarball carries no forge.plugin.yaml — not a forge plugin", pluginId } };
    }
    mkdirSync(path.dirname(finalDir), { recursive: true });
    writeFileSync(path.join(extractedRoot, ".complete"), declaredIntegrity);
    if (existsSync(finalDir)) rmSync(finalDir, { recursive: true, force: true });
    renameSync(extractedRoot, finalDir);
  } catch (err) {
    return { ok: false, refusal: { ruleId: "CREATE-PROFILE-04", kind: "fetch-failed", cause: `extraction — ${(err as Error).message}`, pluginId } };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  return materialize(npmName!, selected.version, declaredIntegrity, finalDir, false);
}

function materialize(
  npmName: string,
  version: string,
  integrity: string,
  finalDir: string,
  fromCache: boolean,
): FetchResult {
  let profilesDir: string | null = null;
  try {
    const manifest = parseYaml(readFileSync(path.join(finalDir, "forge.plugin.yaml"), "utf8")) as { registers?: { profiles?: string } };
    if (typeof manifest?.registers?.profiles === "string" && manifest.registers.profiles.length > 0) {
      profilesDir = path.join(finalDir, manifest.registers.profiles.replace(/\/+$/, ""));
    }
  } catch {
    // A manifest that does not parse yields no profiles — the plugin is useless for creation but the bytes are cached honestly.
  }
  return { ok: true, npmName, version, integrity, extractDir: finalDir, profilesDir, fromCache };
}


/**
 * REVIEW-RFC-0026 residual closure: one marker validation shared by every
 * cache-reading path. Returns the attested integrity ONLY when the marker is
 * well-formed SRI AND consistent with the integrity-keyed directory name —
 * a marker failing either check attests nothing and the entry is invisible.
 */
function validatedMarkerIntegrity(finalDir: string, keyDir: string): string | null {
  let integrity = "";
  try {
    integrity = readFileSync(path.join(finalDir, ".complete"), "utf8").trim();
  } catch {
    return null;
  }
  if (!/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(integrity)) return null;
  if (createHash("sha256").update(integrity).digest("hex").slice(0, 32) !== keyDir) return null;
  return integrity;
}

/**
 * REVIEW-RFC-0026 F-5 residual closure: a cached entry is served only when
 * its cached package.json re-proves peer compatibility with the RUNNING CLI.
 * The online selection filtered compat at fetch time, but the CLI may have
 * moved since — silence is never a compatibility admission, cached either.
 */
function cachedEntryCompatible(finalDir: string, cliVersion: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(path.join(finalDir, "package.json"), "utf8")) as { peerDependencies?: Record<string, string> };
    const range = pkg.peerDependencies?.["@warpgogol/forge"];
    if (!range) return false;
    return semverSatisfies(cliVersion, range);
  } catch {
    return false;
  }
}

export interface CachedPluginEntry {
  npmName: string;
  version: string;
  extractDir: string;
  profilesDir: string | null;
}

/**
 * Enumerate every complete cache entry — the "all fetched plugin profile
 * namespaces" surface bare-id resolution scans (RFC-0026). Cheap readdir
 * walk; incomplete entries (crash-interrupted extractions) are invisible.
 */
export function scanFetchedCache(cacheRoot?: string): CachedPluginEntry[] {
  const root = cacheRoot ?? defaultCacheRoot();
  const out: CachedPluginEntry[] = [];
  if (!existsSync(root)) return out;
  for (const encodedName of require_readdirSafe(root)) {
    const nameDir = path.join(root, encodedName);
    for (const version of require_readdirSafe(nameDir)) {
      const versionDir = path.join(nameDir, version);
      for (const keyDir of require_readdirSafe(versionDir)) {
        const extractDir = path.join(versionDir, keyDir);
        if (!existsSync(path.join(extractDir, ".complete"))) continue;
        // Residual closure: the scan applies the same marker validation as
        // every other cache read — a malformed or key-inconsistent marker
        // attests nothing and the entry stays invisible.
        if (!validatedMarkerIntegrity(extractDir, keyDir)) continue;
        let profilesDir: string | null = null;
        try {
          const manifest = parseYaml(readFileSync(path.join(extractDir, "forge.plugin.yaml"), "utf8")) as { registers?: { profiles?: string } };
          if (typeof manifest?.registers?.profiles === "string" && manifest.registers.profiles.length > 0) {
            profilesDir = path.join(extractDir, manifest.registers.profiles.replace(/\/+$/, ""));
          }
        } catch {
          // Unparseable cached manifest — skip profile surface, keep the entry honest.
        }
        out.push({ npmName: decodeURIComponent(encodedName), version, extractDir, profilesDir });
      }
    }
  }
  return out;
}

/** Offline/cache-fallback hit scan: newest cached version of the plugin (optionally pinned). */
function findCacheHit(cacheRoot: string, pluginId: string, versionPin: string | null, cliVersion: string): FetchResult | null {
  for (const candidate of [`@warpgogol/${pluginId}`, pluginId]) {
    const base = path.join(cacheRoot, encodeURIComponent(candidate));
    if (!existsSync(base)) continue;
    const versions = require_readdirSafe(base).sort(compareSemver).reverse();
    for (const version of versions) {
      if (versionPin && version !== versionPin) continue;
      const versionDir = path.join(base, version);
      for (const keyDir of require_readdirSafe(versionDir)) {
        const finalDir = path.join(versionDir, keyDir);
        if (!existsSync(path.join(finalDir, ".complete"))) continue;
        const integrity = validatedMarkerIntegrity(finalDir, keyDir);
        if (!integrity) continue;
        // F-5 residual closure: the cache hit re-proves peer compatibility
        // against the running CLI — a version compatible at fetch time may be
        // incompatible now, and the offline path never silently relaxes the
        // online selection's compatibility discipline.
        if (!cachedEntryCompatible(finalDir, cliVersion)) continue;
        return materialize(candidate, version, integrity, finalDir, true);
      }
    }
  }
  return null;
}

function require_readdirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}
