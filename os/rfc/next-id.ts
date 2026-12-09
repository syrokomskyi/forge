/*
<MODULE_CONTRACT>
<purpose>RFC-1536 (Q-2), RFC-0028: shared governance-id allocation. A session
worktree's rfc.create/adr.create snapshot lags develop — a parallel session
can land the same id first. Creation allocates, reserves, and materializes in
one fail-closed critical section. The shared reservation surface at
&lt;common-git-dir&gt;/forge/rfc-reservations.yaml is visible to every
checkout of the clone, so the next id is max(primary scan, worktree scan,
develop tip, reservations) + 1 and the claim is appended before the draft
file is written.</purpose>
<non-goals>
  <item>No cross-clone uniqueness — the reservation surface lives in the common git dir; sessions on different clones still collide (bounded consequence, RFC-1536 failure modes).</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>The reservation file is shared local state under the common git dir, never a tracked artifact.</item>
  <item>RFC/ADR creation must fail closed when shared surfaces are unreadable or reservation/materialization fails; a local-only fallback is informational, never a create authorization.</item>
  <item>Entries carry `kind` so the RFC and ADR namespaces share one file without sharing a number space (Q-2).</item>
  <item>An unwritable surface degrades to max(scans)+1 with a warning — draft creation never hard-fails on reservations.</item>
  <item>A reservation whose draft never lands stays a harmless gap; flow.integrate prunes only its own session's entries.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-0028: unique kind/id reservation identities</item>
  <item>RFC-0028: canonical originRef grammar for reservation routing evidence</item>
  <item>RFC-0028: strict malformed reservation routing evidence</item>
  <item>RFC-0028: no-live-age-break reservation serialization with heartbeat and fencing assertions</item>
  <item>RFC-0028: shared reservation-lock helper for crash-safe task transaction recovery</item>
  <item>RFC-0028: atomic validated reservations, tombstones, and revalidated materialization</item>
  <item>RFC-0028: roll back shared reservations when materialization fails</item>
  <item>RFC-0028: atomic reservation materialization hook and targeted pruning</item>
  <item>RFC-1536: shared governance-id allocation surface (Q-2: RFC + ADR kinds)</item>
  <item>RFC-1536: owning-checkout routing, FLOW-OPEN-01 dirty-primary warning, shared governance-id allocation (RFC+ADR)</item>
  <item>RFC-1536: type forge flow and rfc io against forge's own WorkspaceIO

The standalone forge extract has no @warpgogol/werkstatt-shared; the type-only import failed extract-verify (FLOW-CUT-13) for the 9.4.0 cut.</item>
  <item>RFC-1590: store append-only shared ledgers as one file per record</item>
</CHANGE_SUMMARY>
*/

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { parse as yamlParse, stringify as yamlStringify } from "yaml";
import type { WorkspaceIO } from "../../src/types.ts";

import { git, listLocalBranches, topLevel } from "../flow/git.ts";
import { withFlowLock } from "../flow/locks.ts";
import type { FlowLockLease } from "../flow/locks.ts";
import { commonGitDir } from "../flow/registry.ts";
import { primaryWorktree } from "../flow/worktree-path.ts";
import { LEGACY_FRICTION_FILE } from "../friction/store.ts";

export type GovernanceKind = "rfc" | "adr" | "friction" | "system-task";

export interface GovernanceIdAllocation {
  id: number;
  /** Which surface yielded the winning maximum. */
  source: "primary" | "develop" | "reservation" | "worktree";
  /** Non-empty when the reservation append failed and the run degraded. */
  warnings: string[];
}

export interface ReservationEntry {
  kind: GovernanceKind;
  id: number;
  /** Branch name when reserved inside a session worktree, else cwd's branch. */
  session: string | null;
  /** Optional logical routing key (for example friction:<product>:<id>). */
  originRef?: string;
  /** Active by default; pruned tombstones retain the numeric high-water mark without being routable. */
  state?: "active" | "pruned";
  at: string;
}

const RESERVATIONS_RELATIVE = "forge/rfc-reservations.yaml";
const RESERVATIONS_LOCK_RELATIVE = "forge/rfc-reservations.lock";
// Reservation evidence favors correctness over availability: a live holder is
// never age-broken. Dead holders are still broken through pid/boot liveness;
// a suspended or foreign holder makes callers time out fail-closed instead of
// creating a second mutually exclusive critical section.
const RESERVATION_LOCK_OPTIONS = {
  waitMs: 5_000,
  staleMs: Number.POSITIVE_INFINITY,
  heartbeatMs: 5_000,
} as const;

export async function withGovernanceReservationLock<T>(
  io: WorkspaceIO,
  cwd: string,
  run: (lease: FlowLockLease, common: string) => Promise<T>,
): Promise<T> {
  const common = await commonGitDir(io, cwd);
  await mkdir(join(common, "forge"), { recursive: true });
  return withFlowLock(
    join(common, RESERVATIONS_LOCK_RELATIVE),
    RESERVATION_LOCK_OPTIONS,
    (lease) => run(lease, common),
    io,
  );
}

const KIND_DIR: Record<GovernanceKind, string> = {
  rfc: "docs/rfcs",
  adr: "docs/adrs",
  // RFC-1590: friction records are per-record files under docs/frictions/.
  friction: "docs/frictions",
  "system-task": "queue/tasks",
};

const KIND_ID_PATTERN: Record<GovernanceKind, RegExp> = {
  rfc: /^rfc-(\d{4})/,
  adr: /^adr-(\d{4})/,
  friction: /^F-(\d{4})/,
  "system-task": /^T-(\d{4})/,
};

function idPattern(kind: GovernanceKind): RegExp {
  return KIND_ID_PATTERN[kind];
}

/** RFC-1590: the unmigrated single-file registry still bounds the id
 * space — friction's next id must clear both the directory and the
 * legacy file. null for kinds without a legacy surface. */
const KIND_LEGACY_FILE: Partial<Record<GovernanceKind, string>> = {
  friction: LEGACY_FRICTION_FILE,
};

async function legacyFileMax(path: string): Promise<number> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return 0;
  }
  let max = 0;
  for (const m of text.matchAll(/^\s*-?\s*id:\s*F-(\d{4})/gm)) {
    max = Math.max(max, parseInt(m[1]!, 10));
  }
  return max;
}

/** Highest legacy-file id committed on the develop tip — `git show`
 * since the file lives in history, not the working copy. */
async function legacyFileMaxOnDevelop(
  cwd: string,
  kind: GovernanceKind,
  io: WorkspaceIO,
): Promise<number> {
  const rel = KIND_LEGACY_FILE[kind];
  if (rel === undefined) return 0;
  const r = await git(cwd, io, ["show", `develop:${rel}`]);
  if (r.exitCode !== 0) return 0;
  let max = 0;
  for (const m of r.stdout.matchAll(/^\s*-?\s*id:\s*F-(\d{4})/gm)) {
    max = Math.max(max, parseInt(m[1]!, 10));
  }
  return max;
}

async function scanDirMax(dir: string, pattern: RegExp, io: WorkspaceIO): Promise<number> {
  if (!(await io.exists(dir))) return 0;
  let max = 0;
  for (const file of await io.readdir(dir)) {
    const match = file.name.match(pattern);
    if (match) max = Math.max(max, parseInt(match[1]!, 10));
  }
  return max;
}

async function scanDirIds(dir: string, pattern: RegExp, io: WorkspaceIO): Promise<Set<number>> {
  const ids = new Set<number>();
  if (!(await io.exists(dir))) return ids;
  for (const file of await io.readdir(dir)) {
    const match = file.name.match(pattern);
    if (match) ids.add(parseInt(match[1]!, 10));
  }
  return ids;
}


/** Extract frontmatter `id` values matching `^PREFIX-(\\d+)$` from markdown
 * content. Filenames are not identity evidence for declared schemas — the
 * rulebook binds the frontmatter id, so allocation must see documents like
 * `notes.md` carrying `id: BRFC-0001`. */
export function frontmatterIdValues(content: string, idValuePattern: RegExp, evidenceLabel?: string): number[] {
  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) {
    // An opening frontmatter fence without a closing one is malformed evidence,
    // not absent evidence — a claimed id inside it cannot be interpreted, so
    // allocation fails closed rather than risking a duplicate identity.
    if (/^---\r?\n/.test(content)) {
      throw new Error(
        `governance id allocation: unterminated frontmatter${evidenceLabel ? ` in ${evidenceLabel}` : ""} — allocation cannot prove identity uniqueness over malformed evidence`,
      );
    }
    return [];
  }
  // Regex extraction cannot safely interpret YAML scalar shapes — inline
  // comments, quoting, and whitespace are YAML semantics, so the frontmatter
  // is parsed. Unparseable evidence fails CLOSED: allocation cannot prove
  // identity uniqueness over a corpus it cannot read.
  let fm: unknown;
  try {
    fm = yamlParse(fmMatch[1] ?? "");
  } catch (error) {
    throw new Error(
      `governance id allocation: unparseable frontmatter${evidenceLabel ? ` in ${evidenceLabel}` : ""} — allocation cannot prove identity uniqueness over uninterpretable evidence: ${(error as Error).message}`,
    );
  }
  if (fm === null || typeof fm !== "object") return [];
  const raw = (fm as Record<string, unknown>)["id"];
  if (raw === undefined || raw === null) return [];
  const m = String(raw).match(idValuePattern);
  return m ? [parseInt(m[1]!, 10)] : [];
}

/** Scan a directory of markdown files for frontmatter-carried ids. */
async function scanDirFrontmatterIds(dir: string, idValuePattern: RegExp, io: WorkspaceIO): Promise<number[]> {
  if (!(await io.exists(dir))) return [];
  const ids: number[] = [];
  const walk = async (current: string): Promise<void> => {
    for (const entry of await io.readdir(current)) {
      const entryPath = join(current, entry.name);
      if (entry.isDirectory) {
        await walk(entryPath);
        continue;
      }
      if (!entry.name.endsWith(".md")) continue;
      // Identity allocation fails CLOSED on unreadable evidence: a file that
      // cannot be inspected may carry allocated identity, and skipping it
      // silently could duplicate governance ids.
      const content = await io.readFile(entryPath);
      ids.push(...frontmatterIdValues(content, idValuePattern));
    }
  };
  await walk(dir);
  return ids;
}

/** Highest id of `kind` present on the develop tip — committed state even
 * when the primary working copy is stale. 0 when develop is absent. */
async function scanDevelopMax(cwd: string, kind: GovernanceKind, io: WorkspaceIO): Promise<number> {
  if (!(await listLocalBranches(cwd, io)).includes("develop")) return 0;
  const r = await git(cwd, io, ["ls-tree", "-r", "--name-only", "develop", "--", KIND_DIR[kind]]);
  if (r.exitCode !== 0) {
    throw new Error(`develop ${kind} evidence tree is unreadable: ${r.stderr.trim() || `git ls-tree exited ${r.exitCode}`}`);
  }
  const pattern = idPattern(kind);
  let max = 0;
  for (const line of r.stdout.split("\n")) {
    const match = (line.trim().split("/").pop() ?? "").match(pattern);
    if (match) max = Math.max(max, parseInt(match[1]!, 10));
  }
  return max;
}

async function scanDevelopIds(cwd: string, kind: GovernanceKind, io: WorkspaceIO, patternOverride?: RegExp, frontmatterIdPattern?: RegExp): Promise<Set<number>> {
  const ids = new Set<number>();
  if (!(await listLocalBranches(cwd, io)).includes("develop")) return ids;
  const r = await git(cwd, io, ["ls-tree", "-r", "--name-only", "develop", "--", KIND_DIR[kind]]);
  if (r.exitCode !== 0) {
    throw new Error(`develop ${kind} evidence tree is unreadable: ${r.stderr.trim() || `git ls-tree exited ${r.exitCode}`}`);
  }
  const pattern = patternOverride ?? idPattern(kind);
  for (const line of r.stdout.split("\n")) {
    const relPath = line.trim();
    const match = (relPath.split("/").pop() ?? "").match(pattern);
    if (match) ids.add(parseInt(match[1]!, 10));
    // Declared-schema identity is frontmatter-carried: a document whose
    // filename does not encode its id is still allocated identity.
    if (frontmatterIdPattern !== undefined && relPath.endsWith(".md")) {
      const show = await git(cwd, io, ["show", `develop:${relPath}`]);
      if (show.exitCode !== 0) {
        // ls-tree already proved the path exists on develop — an unreadable
        // blob is uninterpretable shared evidence, and allocation fails closed
        // rather than risking a duplicate identity.
        throw new Error(
          `develop ${kind} evidence blob ${relPath} is unreadable: ${show.stderr.trim() || `git show exited ${show.exitCode}`} — allocation cannot prove identity uniqueness`,
        );
      }
      for (const id of frontmatterIdValues(show.stdout, frontmatterIdPattern)) ids.add(id);
    }
  }
  return ids;
}

const ORIGIN_REF_ATOM = "[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*";
const ORIGIN_REF_PATH = `${ORIGIN_REF_ATOM}(?:/${ORIGIN_REF_ATOM})*`;
const GENERIC_ORIGIN_REF_PATTERN = new RegExp(
  `^(?:operator|outbox|decision|scenario):${ORIGIN_REF_PATH}(?::${ORIGIN_REF_PATH})*$`,
);
const FRICTION_ORIGIN_REF_PATTERN = /^friction:[a-z0-9]+(?:-[a-z0-9]+)*:F-\d{4}$/;

function originRefValid(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== "string") return false;
  return GENERIC_ORIGIN_REF_PATTERN.test(value) || FRICTION_ORIGIN_REF_PATTERN.test(value);
}

function gitBranchNameValid(value: string): boolean {
  if (
    value.length === 0 ||
    value === "@" ||
    value.startsWith("-") ||
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.endsWith(".") ||
    value.includes("//") ||
    value.includes("..") ||
    value.includes("@{")
  ) {
    return false;
  }
  for (const component of value.split("/")) {
    if (component.length === 0 || component.startsWith(".") || component.endsWith(".lock")) return false;
  }
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 32 || code === 127 || [" ", "~", "^", ":", "?", "*", "[", "\\"].includes(char)) return false;
  }
  return true;
}

function reservationShapeValid(entry: unknown): entry is ReservationEntry {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return false;
  const record = entry as Record<string, unknown>;
  const allowedKeys = new Set(["kind", "id", "session", "at", "originRef", "state"]);
  return (
    Object.keys(record).every((key) => allowedKeys.has(key)) &&
    (record["kind"] === "rfc" || record["kind"] === "adr" || record["kind"] === "friction" || record["kind"] === "system-task") &&
    typeof record["id"] === "number" &&
    Number.isInteger(record["id"]) &&
    record["id"] > 0 &&
    (record["session"] === null ||
      (typeof record["session"] === "string" && gitBranchNameValid(record["session"]))) &&
    typeof record["at"] === "string" &&
    record["at"].trim() === record["at"] &&
    !Number.isNaN(Date.parse(record["at"])) &&
    originRefValid(record["originRef"]) &&
    (record["state"] === undefined || record["state"] === "active" || record["state"] === "pruned")
  );
}

export async function readReservations(commonGitDir: string): Promise<ReservationEntry[]> {
  const file = join(commonGitDir, RESERVATIONS_RELATIVE);
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`shared governance reservation ledger is unreadable: ${(error as Error).message}`);
  }
  let parsed: unknown;
  try {
    parsed = yamlParse(raw);
  } catch (error) {
    throw new Error(`shared governance reservation ledger is malformed YAML: ${(error as Error).message}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("shared governance reservation ledger fails the reservation schema");
  }
  const rootKeys = Object.keys(parsed as Record<string, unknown>);
  const rows = (parsed as { reservations?: unknown }).reservations;
  const identities = new Set<string>();
  if (
    rootKeys.length !== 1 ||
    rootKeys[0] !== "reservations" ||
    !Array.isArray(rows) ||
    rows.some((entry) => {
      if (!reservationShapeValid(entry)) return true;
      const identity = `${entry.kind}:${entry.id}`;
      if (identities.has(identity)) return true;
      identities.add(identity);
      return false;
    })
  ) {
    throw new Error("shared governance reservation ledger fails the reservation schema");
  }
  return rows as ReservationEntry[];
}

async function writeReservations(file: string, reservations: ReservationEntry[]): Promise<void> {
  const identities = new Set<string>();
  if (reservations.some((entry) => {
    if (!reservationShapeValid(entry)) return true;
    const identity = `${entry.kind}:${entry.id}`;
    if (identities.has(identity)) return true;
    identities.add(identity);
    return false;
  })) {
    throw new Error("refusing to write shared governance reservation ledger: reservation schema violation");
  }
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, yamlStringify({ reservations }), "utf8");
  await rename(temporary, file);
}

export function reservationIsActive(entry: ReservationEntry): boolean {
  return entry.state !== "pruned";
}

/**
 * Append a reservation under a lock, pruning entries whose id already landed
 * in `landedIds` (consumed — the draft is on disk/on develop). System-task
 * entries carrying an originRef are retained until explicit session pruning so
 * the ledger critical section can reject duplicate logical routing claims.
 * A lost-prune race is harmless: stale entries only raise the next id, never collide.
 */
export async function appendReservation(
  io: WorkspaceIO,
  cwd: string,
  entry: Omit<ReservationEntry, "at">,
  landedIds: ReadonlySet<number>,
): Promise<{ warnings: string[] }> {
  const warnings: string[] = [];
  if (!reservationShapeValid({ ...entry, at: new Date().toISOString() })) {
    warnings.push("reservation skipped — proposed reservation fails the reservation schema");
    return { warnings };
  }
  try {
    const common = await commonGitDir(io, cwd);
    const file = join(common, RESERVATIONS_RELATIVE);
    const lock = join(common, RESERVATIONS_LOCK_RELATIVE);
    // The lock file lives inside forge/ — create it before open("wx") or a
    // fresh repo fails the reservation with ENOENT (F-0269).
    await mkdir(join(common, "forge"), { recursive: true });
    await withFlowLock(
      lock,
      RESERVATION_LOCK_OPTIONS,
      async (lease) => {
        const existing = await readReservations(common);
        const kept = existing.filter((e) => !(e.kind === entry.kind && landedIds.has(e.id)));
        kept.push({ ...entry, at: new Date().toISOString() });
        await lease.assertOwner();
        await writeReservations(file, kept);
      },
      io,
    );
  } catch (error) {
    warnings.push(`reservation skipped — ${(error as Error).message}`);
  }
  return { warnings };
}

/**
 * Allocate the next governance id against every surface a session can see:
 * the primary checkout's docs dir, `develop`'s committed tree, the shared
 * reservation file, and the caller's own worktree scan (`worktreeMax`).
 */
export async function allocateNextGovernanceId(
  io: WorkspaceIO,
  cwd: string,
  kind: GovernanceKind,
  worktreeMax: number,
): Promise<GovernanceIdAllocation> {
  const warnings: string[] = [];
  let primaryMax = 0;
  let reservations: ReservationEntry[] = [];
  let developMax = 0;
  try {
    const repoRoot = await topLevel(cwd, io);
    const root = repoRoot ?? cwd;
    const primary = await primaryWorktree(io, root);
    primaryMax = await scanDirMax(join(primary, KIND_DIR[kind]), idPattern(kind), io);
    const legacyRel = KIND_LEGACY_FILE[kind];
    if (legacyRel !== undefined) {
      primaryMax = Math.max(primaryMax, await legacyFileMax(join(primary, legacyRel)));
    }
    developMax = Math.max(
      await scanDevelopMax(root, kind, io),
      await legacyFileMaxOnDevelop(root, kind, io),
    );
    const common = await commonGitDir(io, root);
    reservations = await readReservations(common);
  } catch (error) {
    warnings.push(
      `shared surfaces unreadable — falling back to worktree scan: ${(error as Error).message}`,
    );
  }

  const reservationMax = reservations
    .filter((e) => e.kind === kind)
    .reduce((max, e) => Math.max(max, e.id), 0);

  const candidates: Array<[number, GovernanceIdAllocation["source"]]> = [
    [primaryMax, "primary"],
    [developMax, "develop"],
    [reservationMax, "reservation"],
    [worktreeMax, "worktree"],
  ];
  const [maxId, source] = candidates.reduce((a, b) => (b[0] > a[0] ? b : a));
  return { id: maxId + 1, source, warnings };
}

/** RFC-1590: allocate AND reserve under one lock — the reservation write and
 * the id choice share the lock section so two concurrent callers can never
 * pick the same id before either records its claim. Used by `friction.add`
 * (AC-2); `rfc.create`/`adr.create` keep the two-step form because their
 * writes happen immediately after allocation inside the same session lock. */

export function preserveGovernanceReservationError(error: unknown): Error {
  let message = "materialization failed";
  try {
    message = error instanceof Error ? error.message : String(error);
  } catch {
  }
  const wrapped = new Error(message, { cause: error }) as Error & {
    preserveGovernanceReservation?: boolean;
  };
  wrapped.preserveGovernanceReservation = true;
  return wrapped;
}

export async function writeGovernanceFileExclusive(
  io: WorkspaceIO,
  targetPath: string,
  content: string,
): Promise<void> {
  try {
    await io.writeFileExclusive(targetPath, content);
  } catch (error) {
    throw preserveGovernanceReservationError(error);
  }
}

export async function reserveNextGovernanceId(
  io: WorkspaceIO,
  cwd: string,
  kind: GovernanceKind,
  worktreeMax: number,
  sessionBranch: string | null,
  originRef?: string,
  materialize?: (id: number) => Promise<void>,
  retireMatching?: (entry: ReservationEntry) => boolean,
  scanPatternOverride?: RegExp,
  frontmatterIdPatternOverride?: RegExp,
  idWidthLimit?: number,
): Promise<GovernanceIdAllocation> {
  if (originRef !== undefined && !originRefValid(originRef)) {
    throw new Error(`shared reservation originRef '${originRef}' is not a canonical routing key`);
  }
  let allocation: GovernanceIdAllocation = {
    id: worktreeMax + 1,
    source: "worktree",
    warnings: [],
  };
  const reservation = { state: "none" as "none" | "durable" | "rolled-back" };
  try {
    const common = await commonGitDir(io, cwd);
    const file = join(common, RESERVATIONS_RELATIVE);
    const lock = join(common, RESERVATIONS_LOCK_RELATIVE);
    // Same fresh-repo fix as appendReservation — the lock open needs forge/.
    await mkdir(join(common, "forge"), { recursive: true });
    await withFlowLock(
      lock,
      RESERVATION_LOCK_OPTIONS,
      async (lease) => {
        const warnings: string[] = [];
        let primaryMax = 0;
        let developMax = 0;
        const landedIds = new Set<number>();
        try {
          const repoRoot = await topLevel(cwd, io);
          const root = repoRoot ?? cwd;
          const primary = await primaryWorktree(io, root);
          const scanPattern = scanPatternOverride ?? idPattern(kind);
          const primaryIds = await scanDirIds(join(primary, KIND_DIR[kind]), scanPattern, io);
          if (frontmatterIdPatternOverride !== undefined) {
            for (const id of await scanDirFrontmatterIds(join(primary, KIND_DIR[kind]), frontmatterIdPatternOverride, io)) {
              primaryIds.add(id);
            }
          }
          for (const id of primaryIds) landedIds.add(id);
          primaryMax = Math.max(0, ...primaryIds);
          const legacyRel = KIND_LEGACY_FILE[kind];
          if (legacyRel !== undefined) {
            primaryMax = Math.max(primaryMax, await legacyFileMax(join(primary, legacyRel)));
          }
          const developIds = await scanDevelopIds(root, kind, io, scanPatternOverride, frontmatterIdPatternOverride);
          for (const id of developIds) landedIds.add(id);
          developMax = Math.max(
            developIds.size === 0 ? 0 : Math.max(...developIds),
            await legacyFileMaxOnDevelop(root, kind, io),
          );
        } catch (error) {
          warnings.push(
            `shared surfaces unreadable — falling back to worktree scan: ${(error as Error).message}`,
          );
        }
        if (warnings.length > 0) {
          allocation = { id: worktreeMax + 1, source: "worktree", warnings };
          return;
        }
        const readBack = await readReservations(common);
        const reservations = retireMatching === undefined
          ? readBack
          : readBack.map((entry) =>
            reservationIsActive(entry) && retireMatching(entry) ? { ...entry, state: "pruned" as const } : entry
          );
        // Prune entries already consumed by a landed record — a stale entry
        // only raises the next id (harmless), a consumed one does too but
        // is removable once its id is on a shared surface.
        const landedFloor = Math.max(primaryMax, developMax);
        const kept = reservations.filter((e) => {
          if (e.kind !== kind) return true;
          if (kind === "system-task") return e.originRef !== undefined || !landedIds.has(e.id);
          return e.id > landedFloor;
        });
        if (originRef !== undefined && kept.some((e) => reservationIsActive(e) && e.kind === kind && e.originRef === originRef)) {
          allocation = { id: worktreeMax + 1, source: "worktree", warnings: [`shared reservation ledger already carries an active ${kind} claim for ${originRef}`] };
          return;
        }
        const reservationMax = kept
          .filter((e) => e.kind === kind)
          .reduce((max, e) => Math.max(max, e.id), 0);
        const candidates: Array<[number, GovernanceIdAllocation["source"]]> = [
          [primaryMax, "primary"],
          [developMax, "develop"],
          [reservationMax, "reservation"],
          [worktreeMax, "worktree"],
        ];
        const [maxId, source] = candidates.reduce((a, b) => (b[0] > a[0] ? b : a));
        allocation = { id: maxId + 1, source, warnings };
        if (idWidthLimit !== undefined && String(allocation.id).length > idWidthLimit) {
          // Fixed-width identity space exhausted across EVERY shared surface
          // (primary, develop, reservations, worktree): refuse BEFORE the
          // claim becomes durable — nothing is burned, no reconciliation
          // residue, and the error names the real constraint.
          throw new Error(
            `declared id width ${idWidthLimit} is exhausted: next shared allocation would be ${allocation.id} — widen the declared rulebook idPattern deliberately rather than burning reservations`,
          );
        }
        kept.push({
          kind,
          id: allocation.id,
          session: sessionBranch,
          ...(originRef ? { originRef } : {}),
          at: new Date().toISOString(),
        });
        await mkdir(join(common, "forge"), { recursive: true });
        // Fencing: ownership is revalidated before writing the ledger. With
        // live-holder age-breaking disabled, a paused allocator cannot be
        // displaced into a second critical section; deadlock risk fails closed
        // as a timeout instead of duplicating governance evidence.
        await lease.assertOwner();
        await writeReservations(file, kept);
        reservation.state = "durable";
        if (materialize) {
          try {
            // The ledger claim is already durable; still refuse to mint a
            // payload if this lease was superseded while it was written.
            await lease.assertOwner();
            await materialize(allocation.id);
          } catch (error) {
            let message = "materialization failed";
            try {
              message = error instanceof Error ? error.message : String(error);
            } catch {
            }
            throw new Error(
              `materialization failed after the reservation became durable; reservation retained for reconciliation rather than releasing potentially duplicate governance evidence: ${message}`,
            );
          }
        }
      },
      io,
    );
  } catch (error) {
    allocation.warnings.push(
      `reservation or materialization failed closed — ${reservation.state === "durable" ? "allocation claim retained for reconciliation" : "no allocation consumed"}: ${(error as Error).message}`,
    );
  }
  return allocation;
}

export async function allocateNextRfcId(
  io: WorkspaceIO,
  workspaceRoot: string,
  worktreeMax: number,
): Promise<GovernanceIdAllocation> {
  return allocateNextGovernanceId(io, workspaceRoot, "rfc", worktreeMax);
}

export async function allocateNextAdrId(
  io: WorkspaceIO,
  workspaceRoot: string,
  worktreeMax: number,
): Promise<GovernanceIdAllocation> {
  return allocateNextGovernanceId(io, workspaceRoot, "adr", worktreeMax);
}

/**
 * Materialize an already reserved payload inside the reservation-ledger critical
 * section. The exact id + session + origin claim is re-read immediately before
 * the caller writes, so a concurrent prune/reallocation cannot make the payload
 * masquerade as still-owned routing evidence.
 */
export async function materializeReservedGovernanceId(
  io: WorkspaceIO,
  cwd: string,
  expected: Omit<ReservationEntry, "at" | "state">,
  materialize: () => Promise<void>,
): Promise<void> {
  if (!reservationShapeValid({ ...expected, at: new Date().toISOString() })) {
    throw new Error("shared reservation materialization identity fails the reservation schema");
  }
  const common = await commonGitDir(io, cwd);
  const lock = join(common, RESERVATIONS_LOCK_RELATIVE);
  await mkdir(join(common, "forge"), { recursive: true });
  await withFlowLock(
    lock,
    RESERVATION_LOCK_OPTIONS,
    async (lease) => {
      const matches = (await readReservations(common)).filter((entry) =>
        reservationIsActive(entry) &&
        entry.kind === expected.kind &&
        entry.id === expected.id &&
        entry.session === expected.session &&
        (entry.originRef ?? undefined) === (expected.originRef ?? undefined)
      );
      if (matches.length !== 1) {
        throw new Error(
          `shared reservation ${expected.kind}:${expected.id} for ${expected.originRef ?? "no-origin"} is not exactly active anymore ` +
          `(${matches.length} match(es)); refusing to materialize unowned payload evidence`,
        );
      }
      await lease.assertOwner();
      await materialize();
    },
    io,
  );
}

export async function pruneReservationsMatching(
  io: WorkspaceIO,
  cwd: string,
  predicate: (entry: ReservationEntry) => boolean,
): Promise<void> {
  const common = await commonGitDir(io, cwd);
  const file = join(common, RESERVATIONS_RELATIVE);
  const lock = join(common, RESERVATIONS_LOCK_RELATIVE);
  await withFlowLock(
    lock,
    RESERVATION_LOCK_OPTIONS,
    async () => {
      const kept = (await readReservations(common)).filter((entry) => !predicate(entry));
      await writeReservations(file, kept);
    },
    io,
  );
}

/** Prune a session's own reservations — flow.integrate calls this once its
 * session branch landed. System-task claims become non-routable tombstones so
 * an unlanded numeric task id is never reused as a supposedly fresh route;
 * landed tombstones are compacted by the next allocation high-water scan. */
export async function pruneReservationsForSession(
  io: WorkspaceIO,
  cwd: string,
  sessionBranch: string,
): Promise<void> {
  try {
    const common = await commonGitDir(io, cwd);
    const file = join(common, RESERVATIONS_RELATIVE);
    const lock = join(common, RESERVATIONS_LOCK_RELATIVE);
    await withFlowLock(
      lock,
      RESERVATION_LOCK_OPTIONS,
      async () => {
        const kept = (await readReservations(common))
          .map((e) =>
            e.session === sessionBranch && e.kind === "system-task" && reservationIsActive(e)
              ? { ...e, state: "pruned" as const }
              : e
          )
          .filter((e) => e.session !== sessionBranch || e.kind === "system-task");
        await writeReservations(file, kept);
      },
      io,
    );
  } catch {
    // Prune failure leaves harmless stale entries — never block integrate.
  }
}
