/*
<MODULE_CONTRACT>
<purpose>Generated-artifact publication for one release tag (RFC-1491):
repo-extract the package line's extract repo at the tag, run the
extract-verify hook, push the destination once — reconciling with a single
ours-merge only on a non-fast-forward rejection, never force-pushing —
and return the RFC publications[] row for the journal.</purpose>
<non-goals>
  <item>No push orchestration — handlers/flow-push.ts owns preflight and the atomic push.</item>
  <item>No real repo-extract in tests — fixtures install a fake node_modules/.bin/repo-extract.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>Destination resolution is topology-aware: business mode resolves the declared export zone, while only legacy standalone mode mirrors the retired publish-forge.mjs dirname(primary) anchoring with destBase default "packages".</item>
  <item>Reconcile runs only on non-fast-forward (retired publish-forge.mjs regex) — auth/transient failures never trigger ours-merge.</item>
  <item>verifyLineAtRef extracts into an mkdtemp scratch via `--dest` — the configured destination stays untouched; spawn failure = verification failure.</item>
  <item>preflight-extract-gates reads CHANGELOG/package.json AT `ref` via `git show` — working-tree reads false-refuse legitimate publishes.</item>
  <item>preflight fails open on unreadable git objects — a preflight never blocks a publish it cannot judge.</item>
  <item>F-0056: when extract config declares ci.publish, a destination push is not a completed publication until the exact npm version document returns 200; polling is bounded and injectable for tests.</item>
  <item>The fixture scan enumerates `../` candidates AT `ref` via `git grep` — judged by the PKG-HEALTH-10 literal core (RFC-1517 r1).</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-0047: business-aware publication destination resolution and explicit --dest</item>
  <item>RFC-0047 review r3: clarify topology-aware destination comments</item>
  <item>RFC-0047 review r4: failed extraction rows retain the resolved destination</item>
  <item>RFC-1502: step 7 — remediation entries, docs, deviations, generated indexes</item>
  <item>RFC-1502: review r1 — fix-cut rollback on FLOW-CUT-12/13, populated steps[], hook validation, GIT_* env scrub</item>
  <item>RFC-1517: add preflight-extract-gates — FLOW-PUB-01 changelog check at ref plus shared PKG-HEALTH-10 fixture-path scan for RFC-1517</item>
  <item>ADR-0131: pkg-health-10 suppression on the line above the literal

literalEscapesInLine accepts a // pkg-health-10: comment directly above the literal (one-line reach); the publish at-ref scan fetches that line via git show only for candidate lines; bin/cli.ts drops its prettier-ignore lines.</item>
  <item>F-0056: exact-version npm registry visibility polling after destination publication.</item>
  <item>F-0070: destination pushes retry bounded transport transients and never retry refusal-class failures.</item>
  <item>RFC-1574: close review REVIEW-CODE-2026-11-12-05 findings

Step (3b) judges only paths the owner run changed, validates before staging, skips owners not runnable without an engine build, runs ecosystem.manifest.generate last; e2e log write guarded and run-stamped; Unhandled Errors rule out timeout-only; lost-run wait test; publish pre-filter comment. RFC-1574/1575/1576 record DEV-1..8.</item>
  <history>RFC-1491, RFC-1499, RFC-1502</history>
</CHANGE_SUMMARY>
*/

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import type { WorkspaceIO } from "../../src/types.ts";
import {
  fixtureScanSkipped,
  isShippedEntry,
  literalEscapesInLine,
  parseHealthScanConfig,
  type FixtureEscape,
} from "../core/handlers/package-health.ts";
import { parse as parseYaml } from "yaml";

import { git, gitCommit, gitWithTransportRetry } from "./git.ts";
import { runFlowScript, type FlowScriptResult } from "./scripts.ts";
import type { ReleaseLine } from "./release-lines.ts";
import { resolveExportDestination } from "../../src/business/export-lines.ts";

export interface PublicationRow {
  tag: string;
  line: string;
  status: "published" | "failed" | "skipped-baseline" | "pending";
  dest: string | null;
  verify: FlowScriptResult | null;
  reconciled: boolean;
  destHead: string | null;
  /** FLOW-PUSH-05 detail when status === "failed". */
  error?: string;
  /** F-0056: exact-version npm registry visibility evidence for ci.publish lines. */
  npmVisibility?: NpmRegistryVisibility;
}

/** Legacy standalone compatibility helper — business callers receive the export-zone path from the shared topology-aware resolver. */
export async function resolveExtractDest(
  primary: string,
  io: WorkspaceIO,
  line: ReleaseLine,
): Promise<string | null> {
  return (await resolveExportDestination(primary, io, line)).dest;
}

/** The annotation's `level:` field — baseline tags are never published. */
export async function tagAnnotationLevel(
  repoRoot: string,
  io: WorkspaceIO,
  tag: string,
): Promise<string | null> {
  const result = await git(repoRoot, io, [
    "for-each-ref",
    `refs/tags/${tag}`,
    "--format=%(contents)",
  ]);
  if (result.exitCode !== 0) return null;
  return result.stdout.match(/^level:\s*(\S+)\s*$/m)?.[1] ?? null;
}

interface PreflightFailure {
  step: "preflight-extract-gates";
  ruleId: "FLOW-PUB-01" | "PKG-HEALTH-10";
  detail: string;
}

const REGEXP_META = /[.*+?^${}()|[\]\\]/g;

/**
 * Keep-a-Changelog emits both `## [v]` release headings AND bare `[v]: <url>`
 * link references at the file's foot — a substring `[v]` check passes a
 * changelog that only links the version. The gate therefore anchors on a
 * heading line (`## [v]` or `## v`); a missing file has no section.
 */
export function hasChangelogSection(changelog: string | null, version: string): boolean {
  if (changelog === null) return false;
  const v = version.replace(REGEXP_META, "\\$&");
  return new RegExp(`^#{1,6}\\s+(?:\\[${v}\\]|${v})(?=\\s|$)`, "m").test(changelog);
}

/**
 * RFC-1517 `preflight-extract-gates`: refuse publish-blocking defects that are
 * decidable on the source repository before any repo-extract spawn (F-0064,
 * F-0072). Both checks fail open on unreadable inputs — the post-extract
 * changelog gate in scripts/verify-extract.mjs stays as defense in depth.
 *
 * - changelog gate — the line's `CHANGELOG.md` AT `ref` must contain
 *   `[<version>]` for the package.json version AT `ref` (the working tree
 *   lags a just-created release commit; git object reads are the correct
 *   source). Refusal FLOW-PUB-01 names file, expected section, ordering rule.
 * - fixture-path scan — every file the extract ships (derived from the same
 *   extract.config.yaml keys repo-extract consumes) is scanned for `../`
 *   literals escaping the package root through the shared
 *   `scanFixturePathEscapes` literal core; each escape refuses PKG-HEALTH-10
 *   at file:line.
 */
async function preflightExtractGates(
  primary: string,
  io: WorkspaceIO,
  opts: { line: ReleaseLine; ref: string },
): Promise<PreflightFailure | null> {
  const { line, ref } = opts;
  const dir = line.paths[0];
  if (dir === undefined) return null;

  const configPath = join(primary, dir, "extract.config.yaml");
  let configRaw: string | null = null;
  try {
    configRaw = await io.readFile(configPath);
  } catch {
    configRaw = null;
  }
  const projectDirRel =
    configRaw?.match(/^projectDir:\s*(\S+)\s*$/m)?.[1]?.replace(/^["']|["']$/g, "") ?? dir;
  const projectRoot = resolve(primary, projectDirRel);

  // Changelog gate — read both files at `ref` so the checked content is
  // exactly what the extract will ship.
  const show = async (rel: string): Promise<string | null> => {
    const res = await git(primary, io, ["show", `${ref}:${rel}`]);
    return res.exitCode === 0 ? res.stdout : null;
  };
  const pkgJsonRaw = await show(`${projectDirRel}/package.json`);
  let version: string | null = null;
  if (pkgJsonRaw !== null) {
    try {
      const parsed = JSON.parse(pkgJsonRaw) as { version?: unknown };
      version = typeof parsed.version === "string" ? parsed.version : null;
    } catch {
      version = null;
    }
  }
  const changelogRaw = await show(`${projectDirRel}/CHANGELOG.md`);
  // Parity with the post-extract gate: an absent CHANGELOG.md is a parity-note
  // skip, not a refusal; an unreadable/non-string version cannot yield the
  // expected section, so the same blind spot the post-extract gate carries is
  // preserved rather than diverged.
  if (version !== null && changelogRaw !== null && !hasChangelogSection(changelogRaw, version)) {
    return {
      step: "preflight-extract-gates",
      ruleId: "FLOW-PUB-01",
      detail:
        `${projectDirRel}/CHANGELOG.md has no [${version}] release section; ` +
        `write the version section before publishing (packages/AGENTS.md publish-order rule). repo-extract was NOT spawned.`,
    };
  }

  // Fixture-path scan — enumerate `../` candidates AT `ref` via one
  // `git grep` (the extract materializes the ref's tree, so the scan sees
  // exactly what ships: untracked dist/ output and post-tag fixes are both
  // handled correctly). `-I` skips binary files; each matched path is then
  // judged by the same shipped-entry predicate + literal matcher
  // PKG-HEALTH-10 uses on the working tree.
  const scanCfg = parseHealthScanConfig(configRaw);
  const grep = await git(primary, io, [
    "grep",
    "-n",
    "-I",
    "--full-name",
    "-e",
    "\\.\\./",
    ref,
    "--",
    projectDirRel,
  ]);
  const escapes: FixtureEscape[] = [];
  const atRefLines = new Map<string, string[]>();
  if (grep.exitCode === 0) {
    for (const row of grep.stdout.split("\n")) {
      if (!row.startsWith(`${ref}:`)) continue;
      const rest = row.slice(ref.length + 1);
      const m = rest.match(/^(.+?):(\d+):(.*)$/);
      if (!m) continue;
      const [, relPath, lineNo, text] = m;
      const rel = relPath!.slice(projectDirRel.length + 1);
      const name = rel.split("/").pop()!;
      if (
        scanCfg.suppressions.has(rel) ||
        fixtureScanSkipped(rel) ||
        !isShippedEntry(rel, name, false, scanCfg)
      ) {
        continue;
      }
      const fileDir = dirname(join(projectRoot, rel));
      // Cheap pre-filter: most grep hits are suppressed or in-root on their own
      // line — only real candidates pay for the at-ref previous-line fetch.
      const sameLine = literalEscapesInLine(rel, text!, Number(lineNo), fileDir, projectRoot);
      if (sameLine.length === 0) continue;
      // ADR-0131: the suppression may sit on the line above — fetched from
      // the ref only for candidate lines (rare), cached per file.
      let lines = atRefLines.get(relPath!);
      if (lines === undefined) {
        const shown = await git(primary, io, ["show", `${ref}:${relPath}`]);
        lines = shown.exitCode === 0 ? shown.stdout.split("\n") : [];
        atRefLines.set(relPath!, lines);
      }
      escapes.push(
        ...literalEscapesInLine(
          rel,
          text!,
          Number(lineNo),
          fileDir,
          projectRoot,
          lines[Number(lineNo) - 2],
        ),
      );
    }
  }
  escapes.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  if (escapes.length > 0) {
    const listed = escapes
      .slice(0, 5)
      .map(
        (e) =>
          `${projectDirRel}/${e.file}:${e.line} fixture path "${e.literal}" ` +
          `resolves outside ${projectDirRel}`,
      )
      .join("; ");
    const more = escapes.length > 5 ? ` (+${escapes.length - 5} more)` : "";
    return {
      step: "preflight-extract-gates",
      ruleId: "PKG-HEALTH-10",
      detail:
        `${listed}${more}; shipped files must reference paths inside the package root (same-line "// pkg-health-10:" suppression or pkgHealth10Suppressions in extract.config.yaml for justified non-path literals). ` +
        `repo-extract was NOT spawned.`,
    };
  }
  return null;
}

export interface NpmVisibilityTarget {
  packageName: string;
  version: string;
  registry: string;
  url: string;
}

export interface NpmRegistryVisibility {
  packageName: string;
  version: string;
  registry: string;
  url: string;
  status: "visible" | "timeout";
  attempts: number;
  elapsedMs: number;
  detail: string;
}

export type NpmVisibilityFetch = (url: string) => Promise<{ status: number; body: string }>;

export interface NpmVisibilityExecution {
  timeoutMs?: number;
  intervalMs?: number;
  fetchImpl?: NpmVisibilityFetch;
  sleep?: (ms: number) => Promise<void>;
}

export const NPM_VISIBILITY_TIMEOUT_MS = 30 * 60 * 1000;
export const NPM_VISIBILITY_INTERVAL_MS = 15 * 1000;
const NPM_VISIBILITY_REQUEST_TIMEOUT_MS = 10 * 1000;

/** Exact registry document URL for one immutable package version. */
export function npmVersionDocumentUrl(registry: string, packageName: string, version: string): string {
  const base = registry.replace(/\/+$/, "");
  return `${base}/${encodeURIComponent(packageName)}/${encodeURIComponent(version)}`;
}

async function defaultNpmVisibilityFetch(url: string): Promise<{ status: number; body: string }> {
  const response = await fetch(url, { signal: AbortSignal.timeout(NPM_VISIBILITY_REQUEST_TIMEOUT_MS) });
  return { status: response.status, body: await response.text() };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

/**
 * Poll the exact npm version-document endpoint until it returns 200. Every
 * non-200/transport outcome is treated as processing lag until the bounded
 * timeout; success carries the processing latency that provenance publishes
 * otherwise hide (F-0056).
 */
export async function pollNpmVersionVisibility(
  target: NpmVisibilityTarget,
  opts: NpmVisibilityExecution = {},
): Promise<NpmRegistryVisibility> {
  const timeoutMs = opts.timeoutMs ?? NPM_VISIBILITY_TIMEOUT_MS;
  const intervalMs = opts.intervalMs ?? NPM_VISIBILITY_INTERVAL_MS;
  const fetchImpl = opts.fetchImpl ?? defaultNpmVisibilityFetch;
  const sleep = opts.sleep ?? defaultSleep;
  const started = Date.now();
  let attempts = 0;
  let detail = "not yet visible";

  for (;;) {
    attempts += 1;
    try {
      const response = await fetchImpl(target.url);
      if (response.status === 200) {
        return {
          ...target,
          status: "visible",
          attempts,
          elapsedMs: Date.now() - started,
          detail: `exact version document returned 200 after ${attempts} attempt(s)`,
        };
      }
      detail = `HTTP ${response.status}`;
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    }

    const elapsed = Date.now() - started;
    if (elapsed >= timeoutMs) {
      return {
        ...target,
        status: "timeout",
        attempts,
        elapsedMs: elapsed,
        detail: `exact version document was not visible within ${timeoutMs}ms (last: ${detail})`,
      };
    }
    await sleep(Math.min(intervalMs, Math.max(0, timeoutMs - elapsed)));
  }
}

type NpmVisibilityTargetResolution =
  | { kind: "not-required" }
  | { kind: "target"; target: NpmVisibilityTarget }
  | { kind: "invalid"; detail: string };

/**
 * Resolve the immutable npm artifact a ci.publish extraction is expected to
 * make installable. The package bytes are read at the publication ref; the
 * extract config is the working-tree config repo-extract itself consumes.
 */
export async function resolveNpmVisibilityTarget(
  primary: string,
  io: WorkspaceIO,
  line: ReleaseLine,
  ref: string,
): Promise<NpmVisibilityTargetResolution> {
  const dir = line.paths[0];
  if (dir === undefined) return { kind: "not-required" };
  const configPath = join(primary, dir, "extract.config.yaml");
  let configRaw: string;
  try {
    configRaw = await io.readFile(configPath);
  } catch (error) {
    return {
      kind: "invalid",
      detail: `extract config ${dir}/extract.config.yaml is unreadable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  let parsed: unknown;
  try {
    parsed = parseYaml(configRaw);
  } catch (error) {
    return {
      kind: "invalid",
      detail: `extract config ${dir}/extract.config.yaml is invalid YAML: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const config = parsed as { projectDir?: unknown; ci?: { publish?: unknown } } | null;
  if (config?.ci?.publish !== true) return { kind: "not-required" };
  const projectDirRel = typeof config.projectDir === "string" && config.projectDir.trim() !== "" ? config.projectDir : dir;
  const shown = await git(primary, io, ["show", `${ref}:${projectDirRel}/package.json`]);
  if (shown.exitCode !== 0) {
    return { kind: "invalid", detail: `${projectDirRel}/package.json is unreadable at ${ref}` };
  }
  let pkg: { name?: unknown; version?: unknown };
  try {
    pkg = JSON.parse(shown.stdout) as { name?: unknown; version?: unknown };
  } catch {
    return { kind: "invalid", detail: `${projectDirRel}/package.json at ${ref} is invalid JSON` };
  }
  if (typeof pkg.name !== "string" || pkg.name === "" || typeof pkg.version !== "string" || pkg.version === "") {
    return { kind: "invalid", detail: `${projectDirRel}/package.json at ${ref} lacks a package name/version` };
  }
  const registry = "https://registry.npmjs.org";
  return {
    kind: "target",
    target: {
      packageName: pkg.name,
      version: pkg.version,
      registry,
      url: npmVersionDocumentUrl(registry, pkg.name, pkg.version),
    },
  };
}

/**
 * Publish one package-line tag: extract at the tag ref, verify via the hook,
 * push the destination. A non-fast-forward rejection reconciles once with
 * fetch + ours-merge (local tree is the authoritative export), never force.
 */
export async function publishTag(
  primary: string,
  io: WorkspaceIO,
  opts: {
    line: ReleaseLine;
    tag: string;
    dependencyOverrides?: VerificationDependencyOverride[];
    npmVisibility?: NpmVisibilityExecution;
  },
): Promise<PublicationRow> {
  const { line, tag } = opts;
  const row: PublicationRow = {
    tag,
    line: line.id,
    status: "published",
    dest: null,
    verify: null,
    reconciled: false,
    destHead: null,
  };

  const dir = line.paths[0];
  if (dir === undefined) {
    row.status = "failed";
    row.error = `line ${line.id} has no package directory`;
    return row;
  }

  const level = await tagAnnotationLevel(primary, io, tag);
  if (level === "baseline") {
    row.status = "skipped-baseline";
    return row;
  }

  // 0. preflight-extract-gates (RFC-1517) — refuse source-derivable
  // publish-blocking defects before the repo-extract spawn.
  const preflight = await preflightExtractGates(primary, io, { line, ref: tag });
  if (preflight !== null) {
    row.status = "failed";
    row.error = `${preflight.step}: ${preflight.ruleId} — ${preflight.detail}`;
    return row;
  }

  // 1. Destination resolution precedes extraction: business topology owns an
  // explicit export-zone destination, while legacy standalone topology keeps
  // the extractor's historical no-`--dest` behavior.
  const resolution = await resolveExportDestination(primary, io, line);
  if (resolution.error !== undefined || resolution.dest === null) {
    row.status = "failed";
    row.error = resolution.error ?? `extract destination could not be resolved for ${tag}`;
    return row;
  }
  row.dest = resolution.dest;

  const visibilityTarget = await resolveNpmVisibilityTarget(primary, io, line, tag);
  if (visibilityTarget.kind === "invalid") {
    row.status = "failed";
    row.error = `npm visibility target invalid: ${visibilityTarget.detail}`;
    return row;
  }

  // 2. Extract — the binary lives in the adopting repository's own install.
  // node_modules/.bin/repo-extract is a POSIX sh shim even on Windows (the
  // package ships one file), so the extract runs through `sh` — same seam
  // flow scripts already use — rather than spawning the shim as an exec.
  const extractArgs = [
    join(primary, "node_modules", ".bin", "repo-extract"),
    "--config",
    `${dir}/extract.config.yaml`,
    "--ref",
    tag,
    "--no-push",
    ...(resolution.mode === "business" ? ["--dest", resolution.dest] : []),
  ];
  const extract = await io.exec(
    "sh",
    extractArgs,
    { cwd: primary },
  );
  if (extract.exitCode !== 0) {
    row.status = "failed";
    row.error = `repo-extract failed (exit ${extract.exitCode}): ${extract.stderr.trim().split("\n").slice(-1)[0] ?? ""}`;
    return row;
  }

  const dest = resolution.dest;
  if (!(await io.exists(join(dest, ".git")))) {
    row.status = "failed";
    row.error = `extract destination ${dest} is not a git repository`;
    return row;
  }

  // 3. Verify hook — absent script reports skipped, a failure stops here.
  // Stable dependency overrides apply only while the hook inspects the
  // export; the committed export bytes keep their in-flight dependency spec.
  const packageJsonPath = join(dest, "package.json");
  let packageJsonBefore: string | null = null;
  if (opts.dependencyOverrides !== undefined && opts.dependencyOverrides.length > 0) {
    try {
      if (await io.exists(packageJsonPath)) packageJsonBefore = await io.readFile(packageJsonPath);
      await applyVerificationDependencyOverrides(dest, io, opts.dependencyOverrides);
    } catch (error) {
      row.status = "failed";
      row.error = `stable dependency override failed: ${error instanceof Error ? error.message : String(error)}`;
      return row;
    }
  }
  let verify: FlowScriptResult;
  let restoreError: unknown = null;
  try {
    verify = await runFlowScript(io, "extract-verify", {
      primary,
      cwd: primary,
      env: {
        FORGE_FLOW_EXTRACT_DEST: dest,
        FORGE_FLOW_TAG: tag,
        FORGE_FLOW_LINE: line.id,
      },
    });
  } finally {
    if (packageJsonBefore !== null) {
      try {
        await io.writeFile(packageJsonPath, packageJsonBefore);
      } catch (error) {
        restoreError = error;
      }
    }
  }
  if (restoreError !== null) {
    row.status = "failed";
    row.error = `stable dependency override restore failed: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`;
    return row;
  }
  row.verify = verify;
  if (verify.status === "failed") {
    row.status = "failed";
    row.error = `extract-verify failed (exit ${verify.exitCode}): ${verify.stderrTail}`;
    return row;
  }

  // 4. Push the extract destination — `branch --show-current` first, the
  // rev-parse fallback keeps a detached export HEAD pushable.
  const branchShown = await git(dest, io, ["branch", "--show-current"]);
  const branch =
    branchShown.stdout.trim() ||
    (await git(dest, io, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  const firstPush = await gitWithTransportRetry(dest, io, ["push", "-u", "origin", branch]);
  if (firstPush.exitCode !== 0) {
    const out = `${firstPush.stdout}\n${firstPush.stderr}`;
    if (!/non-fast-forward|\(fetch first\)/i.test(out)) {
      row.status = "failed";
      row.error = `destination push failed after ${firstPush.transportAttempts} attempt(s): ${out.trim().split("\n").slice(-1)[0] ?? ""}`;
      return row;
    }
    // Reconcile once — the exported tree is authoritative; remote history
    // is preserved. Never force-push.
    row.reconciled = true;
    await git(dest, io, ["fetch", "origin"]);
    const merge = await gitCommit(
      dest,
      io,
      [
        "merge",
        "-s",
        "ours",
        "--allow-unrelated-histories",
        "-m",
        "merge: reconcile remote export history (local tree is authoritative export)",
        `origin/${branch}`,
      ],
      "publish",
    );
    if (merge.exitCode !== 0) {
      row.status = "failed";
      row.error = `reconcile merge failed: ${merge.stderr.trim().split("\n").slice(-1)[0] ?? ""}`;
      return row;
    }
    const retry = await gitWithTransportRetry(dest, io, ["push", "-u", "origin", branch]);
    if (retry.exitCode !== 0) {
      row.status = "failed";
      row.error = `destination push failed after reconcile and ${retry.transportAttempts} attempt(s): ${retry.stderr.trim().split("\n").slice(-1)[0] ?? ""}`;
      return row;
    }
  }

  row.destHead = (await git(dest, io, ["rev-parse", "HEAD"])).stdout.trim();

  if (visibilityTarget.kind === "target") {
    const visibility = await pollNpmVersionVisibility(visibilityTarget.target, opts.npmVisibility);
    row.npmVisibility = visibility;
    if (visibility.status !== "visible") {
      row.status = "failed";
      row.error =
        `npm registry visibility timeout for ${visibility.packageName}@${visibility.version}: ` +
        `${visibility.detail}; the export destination was pushed, but the package is not certified installable yet`;
    }
  }
  return row;
}

export interface VerificationDependencyOverride {
  /** npm package name a dependent line declares. */
  packageName: string;
  /** In-flight version extraction rewrites workspace dependencies to. */
  fromVersion: string;
  /** Already published version verification may resolve instead. */
  toVersion: string;
}

/**
 * Apply stable dependency overrides inside the throwaway verification copy.
 * Only exact/caret references to the in-flight version move; broader ranges
 * stay byte-identical. Returns the package names actually overridden.
 */
export async function applyVerificationDependencyOverrides(
  scratch: string,
  io: WorkspaceIO,
  overrides: VerificationDependencyOverride[],
): Promise<string[]> {
  if (overrides.length === 0) return [];
  const packageJsonPath = join(scratch, "package.json");
  if (!(await io.exists(packageJsonPath))) return [];
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(await io.readFile(packageJsonPath)) as Record<string, unknown>;
  } catch {
    return [];
  }
  const applied = new Set<string>();
  for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const deps = pkg[section];
    if (deps === null || typeof deps !== "object" || Array.isArray(deps)) continue;
    const record = deps as Record<string, unknown>;
    for (const override of overrides) {
      const spec = record[override.packageName];
      if (typeof spec !== "string") continue;
      const match = spec.match(/^(\^?)(\d+\.\d+\.\d+)$/);
      if (match === null || match[2] !== override.fromVersion) continue;
      record[override.packageName] = `${match[1]}${override.toVersion}`;
      applied.add(override.packageName);
    }
  }
  if (applied.size > 0) {
    await io.writeFile(packageJsonPath, `${JSON.stringify(pkg, null, 2)}\n`);
  }
  return [...applied].sort((a, b) => a.localeCompare(b));
}

export interface LineVerifyResult {
  ok: boolean;
  /** True when the line carries no extract.config.yaml — nothing to verify. */
  skipped: boolean;
  /** FLOW-CUT-13 detail when ok === false. */
  detail: string;
}

/**
 * Pre-tag extract verification (RFC-1502): extract the line at `ref` into a
 * scratch directory under os.tmpdir() — `--dest` redirects the output, the
 * configured destination is never written — then run the extract-verify
 * hook against the scratch. The scratch is always removed. A line without
 * an extract.config.yaml is skipped (nothing publishable to verify).
 */
export async function verifyLineAtRef(
  primary: string,
  io: WorkspaceIO,
  opts: { line: ReleaseLine; ref: string; dependencyOverrides?: VerificationDependencyOverride[] },
): Promise<LineVerifyResult> {
  const { line, ref } = opts;
  const dir = line.paths[0];
  if (dir === undefined || !(await io.exists(join(primary, dir, "extract.config.yaml")))) {
    return { ok: true, skipped: true, detail: "" };
  }
  // preflight-extract-gates (RFC-1517) — source-derivable refusals before
  // the scratch extract: changelog section at ref, fixture-path escapes.
  const preflight = await preflightExtractGates(primary, io, { line, ref });
  if (preflight !== null) {
    return {
      ok: false,
      skipped: false,
      detail: `${preflight.step}: ${preflight.ruleId} — ${preflight.detail}`,
    };
  }
  const scratch = await mkdtemp(join(tmpdir(), "flow-extract-"));
  try {
    const extractBin = join(primary, "node_modules", ".bin", "repo-extract");
    let extract;
    try {
      // The .bin shim is a POSIX sh script — exec it through sh so the
      // verification extract works on Windows runners as well as POSIX.
      extract = await io.exec(
        "sh",
        [
          extractBin,
          "--config",
          `${dir}/extract.config.yaml`,
          "--ref",
          ref,
          "--dest",
          scratch,
          "--no-push",
        ],
        { cwd: primary },
      );
    } catch (error) {
      return {
        ok: false,
        skipped: false,
        detail: `repo-extract could not run at ${extractBin}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (extract.exitCode !== 0) {
      const last =
        extract.stderr
          .trim()
          .split("\n")
          .filter((l) => l.length > 0)
          .slice(-1)[0] ?? "";
      return {
        ok: false,
        skipped: false,
        detail: `repo-extract failed (exit ${extract.exitCode}): ${last}`,
      };
    }
    if (opts.dependencyOverrides !== undefined && opts.dependencyOverrides.length > 0) {
      try {
        await applyVerificationDependencyOverrides(scratch, io, opts.dependencyOverrides);
      } catch (error) {
        return {
          ok: false,
          skipped: false,
          detail: `stable dependency override failed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    const verify = await runFlowScript(io, "extract-verify", {
      primary,
      cwd: primary,
      env: {
        FORGE_FLOW_EXTRACT_DEST: scratch,
        FORGE_FLOW_REF: ref,
        FORGE_FLOW_LINE: line.id,
      },
    });
    if (verify.status === "failed") {
      return {
        ok: false,
        skipped: false,
        detail: `extract-verify failed (exit ${verify.exitCode}): ${verify.stderrTail}`,
      };
    }
    return { ok: true, skipped: false, detail: "" };
  } finally {
    // Scratch removal is best-effort — a removal failure must not mask a
    // computed verification result (nor crash the cut after ok was decided).
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}
