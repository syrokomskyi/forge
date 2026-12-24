/*
<MODULE_CONTRACT>
<purpose>Exclusive file locks for flow commands (RFC-1487): O_EXCL lock files
carrying { pid, host, at, bootId? }, wait-with-progress while a live holder
exists, dead holders (dead pid on this host, or a foreign boot id) and stale
locks broken, always released in finally. Used for the short registry lock
(10 s) and the long integration lock (30 min).</purpose>
<non-goals>
  <item>No registry semantics — callers choose paths, budgets and diagnostics.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>Staleness reads the lock file's `at` timestamp, not mtime — a crashed holder's frozen content is authoritative.</item>
  <item>Timeout throws LockTimeoutError naming the file — commands map it to their own diagnostics (FLOW-07, FLOW-INT-08).</item>
  <item>Refused attempts render the holder via describeHeldLock — `stale` serves callers classifying a lock they never waited on.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
<item>RFC-1515: record rfc-1515 review r1 fixes, key decisions and corrected probe path</item>
<item>RFC-1597: atomic cut preflight + covers-resume + worktree-bound owner regen (RFC-1597)</item>
<item>RFC-1633: serialize evidence consults + bestEffort reader mode (RFC-1633)</item>
<item>RFC-1633: review round 1 — digest envInputs, package-wide bestEffort scan, holder command, serialized standalone preflight</item>
<item>RFC-0028: release-marked lock handoff without compare-delete</item>
  <history> RFC-0028, RFC-1487, RFC-1504, RFC-1515 </history>
</CHANGE_SUMMARY>
*/

import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { open, readFile as fsReadFile, rename, rm, writeFile } from "node:fs/promises";

import { claimLockBreak, currentBootId, holderIsDead, lockBreakInvalidationActive,
  lockHolderShapeValid, lockReleaseMarkerExists, lockReleasePath, markLockReleased,
  readMalformedLockIdentity } from "../core/lock-holder.ts";

let lockPlatformForTests: NodeJS.Platform | undefined;

/** Test-only platform seam for the RFC-0079 win32 break policy; production reads process.platform. */
export function setLockPlatformForTests(platform: NodeJS.Platform | undefined): void {
  lockPlatformForTests = platform;
}

function lockPlatform(): NodeJS.Platform {
  return lockPlatformForTests ?? process.platform;
}

export interface FlowLockOptions {
  /** Maximum time to wait for a live lock before throwing LockTimeoutError. */
  waitMs: number;
  /** A lock whose newest matching heartbeat (or acquisition `at` when no heartbeat exists) is older than this is broken with an onStale warning. */
  staleMs: number;
  /** Emit onProgress at this interval while waiting (0/undefined = silent). */
  progressEveryMs?: number;
  onProgress?: (message: string) => void;
  /** Called when a stale lock is broken — the caller logs the warning.
   * `reason` is "dead-holder" for an immediate dead-pid/boot-id break and
   * "stale-age" for the classic age break. */
  onStale?: (lock: {
    path: string;
    at: string;
    ageMs: number;
    reason: "dead-holder" | "stale-age";
    pid?: number;
    host?: string;
  }) => void;
  /** Injectable clock for tests. */
  now?: () => number;
  /** Injectable sleep for tests. */
  sleep?: (ms: number) => Promise<void>;
  /** RFC-0097: fired once after a contended acquisition clears — never for
   * a first-try acquisition. Carries the observed wait and the last holder
   * payload so callers can attribute the wait to a named phase. */
  onAcquired?: (info: {
    waitedMs: number;
    holder?: { pid: number; host?: string; at: string; bootId?: string; command?: string };
  }) => void;
  /** RFC-1633: extra fields merged into the written lock payload (e.g.
   * `command` on evidence-consult.lock) — readers ignore unknown keys. */
  extraContent?: Record<string, unknown>;
  /** RFC-0028: renew the holder timestamp while a legitimately long critical
   * section is alive. Without this, age-based stale breaking can void mutual
   * exclusion for a live holder performing expensive evidence reads. */
  heartbeatMs?: number;
}

/** Thrown when the wait budget elapses while a live lock is held. */
export class LockTimeoutError extends Error {
  readonly lockPath: string;
  /** RFC-0097: the wait budget actually consumed before the refusal. */
  readonly waitedMs: number;
  /** RFC-1515: last observed holder payload — absent when the lock file was
   * unreadable or vanished between polls ("holder unknown"). */
  readonly holder?: {
    pid: number;
    host?: string;
    at: string;
    bootId?: string;
    command?: string;
  };
  constructor(
    lockPath: string,
    waitedMs: number,
    holder?: { pid: number; host?: string; at: string; bootId?: string; command?: string },
  ) {
    super(`lock ${lockPath} still held after ${waitedMs} ms`);
    this.name = "LockTimeoutError";
    this.waitedMs = waitedMs;
    this.lockPath = lockPath;
    this.holder = holder;
  }
}

interface LockFileContent {
  pid: number;
  host: string;
  at: string;
  /** RFC-0028: unique acquisition token — pid reuse or equal timestamps cannot masquerade as the original holder. */
  token?: string;
  /** RFC-1504: machine boot id when the platform has one — written only when defined. */
  bootId?: string;
}

/** RFC-1515 AC-4: the holder payload a refused lock attempt renders. */
export interface HeldLockDiagnostic {
  pid: number;
  host?: string;
  at: string;
  /** RFC-1633: caller-supplied holder label when the lock file carries one. */
  command?: string;
  /** ms since the holder's `at` — null when the timestamp never parsed. */
  heldMs: number | null;
  disposition: "live" | "dead-holder" | "stale";
}

/**
 * Classify a refused attempt's last observed holder — `dead-holder` via the
 * RFC-1504 classifier (dead pid on this host, or a foreign boot id), `stale`
 * when the observed age exceeds the command's stale budget. The `stale` arm
 * is near-unreachable from `withFlowLock` (age-stale locks are broken before
 * the deadline check each poll) — it exists for callers classifying a lock
 * they never waited on.
 */
export function describeHeldLock(
  holder: { pid: number; host?: string; at: string; bootId?: string; command?: string },
  staleMs: number,
): HeldLockDiagnostic {
  const heldAtMs = Date.parse(holder.at);
  const heldMs = Number.isNaN(heldAtMs) ? null : Math.max(0, Date.now() - heldAtMs);
  return {
    pid: holder.pid,
    host: holder.host,
    at: holder.at,
    command: holder.command,
    heldMs,
    disposition: holderIsDead(holder, currentBootId())
      ? "dead-holder"
      : heldMs !== null && heldMs > staleMs
        ? "stale"
        : "live",
  };
}

/**
 * RFC-1597: inspect the current lock holder without waiting — null when the
 * file is absent or unreadable. Dry-run reporters use this so a non-mutating
 * evaluation can still name the live holder (`describeHeldLock` handles the
 * dead-pid/boot-id classification).
 */
export async function inspectFlowLock(
  lockPath: string,
  readFile: (path: string) => Promise<string>,
  staleMs: number,
): Promise<HeldLockDiagnostic | null> {
  const holder = await readHolder(lockPath, readFile);
  if (holder?.token !== undefined && (await lockReleaseMarkerExists(lockPath, holder.token))) return null;
  return holder === null ? null : describeHeldLock(holder, staleMs);
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function tryAcquire(lockPath: string, content: LockFileContent): Promise<boolean> {
  const serialized = JSON.stringify(content);
  try {
    const handle = await open(lockPath, "wx");
    try {
      await handle.writeFile(serialized);
    } finally {
      await handle.close();
    }
    // A lock is not logically held until its complete immutable payload can be
    // read back. If a malformed-publication breaker removes the file while the
    // creator is still in the write/close window, the bytes land on an orphaned
    // inode and this verification refuses acquisition instead of admitting an
    // invisible holder.
    let published: string;
    try {
      published = await fsReadFile(lockPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
    return published === serialized;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/** Holder fields as written in a lock file; `at` is always present in files
 * this module parses ("" when the payload lacks it). */
interface HeldLock {
  pid: number;
  host?: string;
  at: string;
  token?: string;
  bootId?: string;
  /** Newest matching generation-scoped heartbeat timestamp; freshness metadata,
   * never part of the lock acquisition identity. */
  heartbeatAt?: string;
  /** RFC-1633: caller-supplied label (e.g. the consult kind) written via
   * extraContent — surfaced in timeout diagnostics. */
  command?: string;
}

function heartbeatPath(lockPath: string, token: string): string {
  // Lock contents are evidence, not trusted input: never concatenate a parsed
  // token into a path. Hashing keeps the sidecar generation-scoped while making
  // traversal, separators, oversized tokens, and sibling-file interception
  // impossible regardless of what a malformed lock payload contains.
  const generation = createHash("sha256").update(token).digest("hex");
  return `${lockPath}.heartbeat.${generation}`;
}

/**
 * Holder fields of the current lock file read through the injected io —
 * one parse per wait iteration feeds both the dead-holder and the age
 * checks; null when the file vanished or is unreadable. The immutable lock
 * payload carries acquisition identity; freshness comes from a matching
 * generation-scoped heartbeat file when one exists.
 */
async function readHolder(
  lockPath: string,
  readFile: (path: string) => Promise<string>,
  nowMs = Date.now(),
): Promise<HeldLock | null> {
  try {
    const parsed = JSON.parse(await readFile(lockPath)) as Record<string, unknown>;
    if (!lockHolderShapeValid(parsed)) return null;
    const token = typeof parsed["token"] === "string" ? parsed["token"] : undefined;
    let heartbeatAt: string | undefined;
    if (token !== undefined) {
      try {
        const beat = JSON.parse(await readFile(heartbeatPath(lockPath, token))) as Record<string, unknown>;
        if (
          beat["pid"] === parsed["pid"] &&
          beat["token"] === token &&
          typeof beat["at"] === "string" &&
          beat["at"].trim() !== "" &&
          !Number.isNaN(Date.parse(beat["at"])) &&
          Date.parse(beat["at"]) <= nowMs
        ) {
          heartbeatAt = beat["at"];
        }
      } catch {
        // A missing or malformed heartbeat is stale freshness evidence, never
        // lock-identity evidence; the next live heartbeat atomically replaces it.
      }
    }
    return {
      pid: parsed["pid"] as number,
      host: typeof parsed["host"] === "string" ? parsed["host"] : undefined,
      at: typeof parsed["at"] === "string" ? parsed["at"] : "",
      token,
      bootId: typeof parsed["bootId"] === "string" ? parsed["bootId"] : undefined,
      ...(heartbeatAt !== undefined ? { heartbeatAt } : {}),
      command: typeof parsed["command"] === "string" ? parsed["command"] : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Hold `lockPath` exclusively for the duration of `fn`. Waits while a live
 * holder exists, breaks a lock older than `staleMs` with an onStale warning,
 * throws LockTimeoutError when the budget elapses. The lock is always
 * released — a failed `fn` never leaks it.
 */
export interface FlowLockLease {
  /** Fail closed when the lock file no longer carries this acquisition's token. */
  assertOwner(): Promise<void>;
}

export async function withFlowLock<T>(
  lockPath: string,
  opts: FlowLockOptions,
  fn: (lease: FlowLockLease) => Promise<T>,
  io: { readFile: (path: string) => Promise<string> },
): Promise<T> {
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? defaultSleep;
  const deadline = now() + opts.waitMs;
  const waitStartedAt = now();
  let lastObservedHolder:
    | { pid: number; host?: string; at: string; bootId?: string; command?: string }
    | null = null;
  let nextProgress = now() + (opts.progressEveryMs ?? Number.POSITIVE_INFINITY);

  const ownBootId = currentBootId();
  const acquisitionToken = randomUUID();
  let heldPayload: { pid: number; at: string; token: string } | null = null;
  for (;;) {
    const at = new Date(now()).toISOString();
    const content: LockFileContent & Record<string, unknown> = {
      pid: process.pid,
      host: hostname(),
      at,
      token: acquisitionToken,
      ...(opts.extraContent ?? {}),
    };
    if (ownBootId !== undefined) content.bootId = ownBootId;
    const acquired = await tryAcquire(lockPath, content);
    if (acquired) {
      heldPayload = { pid: process.pid, at, token: acquisitionToken };
      if (lastObservedHolder !== null) {
        opts.onAcquired?.({
          waitedMs: now() - waitStartedAt,
          holder: lastObservedHolder,
        });
      }
      break;
    }

    // RFC-1504: a dead holder's lock is claimed and retried at once —
    // before the age rule, so a crashed process never makes anyone wait.
    const holder = await readHolder(lockPath, io.readFile, now());
    if (holder !== null) lastObservedHolder = holder;
    if (holder?.token !== undefined && (await lockReleaseMarkerExists(lockPath, holder.token))) {
      // Release is marker-first and the holder never deletes the shared path.
      // The marker proves the prior critical section is over; removing the
      // residue is therefore safe even while the prior process is still alive.
      const tomb = await claimLockBreak(lockPath, holder);
      if (tomb !== null) {
        await rm(tomb, { force: true });
        await rm(heartbeatPath(lockPath, holder.token), { force: true });
        await rm(`${heartbeatPath(lockPath, holder.token)}.tmp`, { force: true });
        await rm(lockReleasePath(lockPath, holder.token), { force: true });
      }
      continue;
    }
    const freshnessAt = holder?.heartbeatAt ?? holder?.at ?? "";
    const heldAtMs = holder !== null && freshnessAt.length > 0 ? Date.parse(freshnessAt) : NaN;
    const age = Number.isNaN(heldAtMs) ? null : now() - heldAtMs;
    if (holder !== null && holderIsDead(holder, ownBootId)) {
      opts.onStale?.({
        path: lockPath,
        at: holder.at,
        ageMs: age ?? 0,
        reason: "dead-holder",
        pid: holder.pid,
        host: holder.host,
      });
      const tomb = await claimLockBreak(lockPath, holder);
      if (tomb !== null) {
        await rm(tomb, { force: true });
        if (holder.token !== undefined) {
          await rm(heartbeatPath(lockPath, holder.token), { force: true });
          await rm(`${heartbeatPath(lockPath, holder.token)}.tmp`, { force: true });
        }
      }
      continue;
    }

    // RFC-0079 (R11): on win32 the stale-age break NEVER fires. Without a
    // /proc boot id, an alive pid cannot distinguish a wedged-but-live
    // holder from a pid-reuse impostor — both are indeterminate, and
    // breaking an indeterminate lock can void mutual exclusion for a
    // genuinely live holder. The dead-pid break above still fires (an
    // ESRCH pid is dead regardless of reuse), so the indeterminate case
    // degrades to bounded-wait-then-refusal below — the fail-closed
    // direction the operator-approved threat model fixes. POSIX keeps the
    // age break byte-identical: its pid+bootId liveness evidence is
    // strictly stronger.
    if (age !== null && age > opts.staleMs && lockPlatform() !== "win32") {
      opts.onStale?.({
        path: lockPath,
        at: holder?.at ?? new Date(now() - age).toISOString(),
        ageMs: age,
        reason: "stale-age",
        pid: holder?.pid,
        host: holder?.host,
      });
      const tomb = await claimLockBreak(lockPath, holder);
      if (tomb !== null) {
        await rm(tomb, { force: true });
        if (holder?.token !== undefined) {
          await rm(heartbeatPath(lockPath, holder.token), { force: true });
          await rm(`${heartbeatPath(lockPath, holder.token)}.tmp`, { force: true });
        }
      }
      continue;
    }
    if (holder === null) {
      // A crash or write failure in the tiny open("wx") publication window
      // leaves bytes that can never prove a holder. Since acquisition verifies
      // publication before a caller may enter its critical section, such a
      // file is never logical ownership evidence. Claim exactly that inode +
      // content generation through the same elected breaker protocol, then
      // retry acquisition instead of timing out forever.
      const malformed = await readMalformedLockIdentity(lockPath, io.readFile);
      if (malformed !== null) {
        const tomb = await claimLockBreak(lockPath, malformed);
        if (tomb !== null) {
          await rm(tomb, { force: true });
          continue;
        }
      }
    }

    if (now() >= deadline) {
      throw new LockTimeoutError(lockPath, now() - (deadline - opts.waitMs), holder ?? undefined);
    }
    if (opts.progressEveryMs && now() >= nextProgress) {
      opts.onProgress?.(`waiting for ${lockPath}`);
      nextProgress = now() + opts.progressEveryMs;
    }
    await sleep(Math.min(50, Math.max(1, deadline - now())));
  }

  let heartbeat: NodeJS.Timeout | null = null;
  let heartbeatInFlight: Promise<void> | null = null;
  if (opts.heartbeatMs !== undefined && opts.heartbeatMs > 0) {
    const writeHeartbeat = async (): Promise<void> => {
      try {
        const current = heldPayload;
        if (current === null) return;
        const parsed = JSON.parse(await io.readFile(lockPath)) as { pid?: number; token?: string };
        if (parsed.pid !== current.pid || parsed.token !== current.token) return;
        // The lock payload itself is immutable acquisition identity. Freshness
        // lives in a generation-scoped sidecar replaced by write-temp+rename,
        // so a failed heartbeat can lose one beat but cannot truncate or
        // permanently poison the lock. The token digest in the filename prevents
        // an old generation from overwriting a successor generation's heartbeat.
        const nextAt = new Date(now()).toISOString();
        const heartbeat = {
          pid: process.pid,
          host: hostname(),
          at: nextAt,
          token: current.token,
          ...(ownBootId !== undefined ? { bootId: ownBootId } : {}),
        };
        const file = heartbeatPath(lockPath, current.token);
        const invalidationExists = (): Promise<boolean> => lockBreakInvalidationActive(lockPath, current.token);
        if (await invalidationExists()) {
          await rm(file, { force: true });
          return;
        }
        const tmp = `${file}.tmp`;
        await writeFile(tmp, JSON.stringify(heartbeat));
        await rename(tmp, file);
        // The renewal is ordered by the elected breaker's token-scoped
        // invalidation marker, not merely by the sidecar bytes. If the marker
        // appeared before this publication finished, the renewal does not
        // count; removing it is best-effort because stale visibility can only
        // make a future breaker fail closed, never admit a second holder.
        const after = JSON.parse(await fsReadFile(lockPath, "utf8").catch(() => "{}")) as { pid?: number; token?: string };
        if (after.pid !== current.pid || after.token !== current.token || (await invalidationExists())) {
          await rm(file, { force: true });
        }
      } catch {
        // Heartbeat loss is not itself proof that mutual exclusion is gone.
        // The next tick retries; a genuinely stolen lock fails the identity
        // check and finally-release does not unlink it.
      }
    };
    heartbeat = setInterval(() => {
      if (heartbeatInFlight !== null) return;
      heartbeatInFlight = writeHeartbeat().finally(() => {
        heartbeatInFlight = null;
      });
    }, opts.heartbeatMs);
    heartbeat.unref();
  }

  const lease: FlowLockLease = {
    assertOwner: async () => {
      try {
        const parsed = JSON.parse(await io.readFile(lockPath)) as { pid?: number; at?: string; token?: string };
        const current = heldPayload;
        if (current !== null && parsed.pid === current.pid && parsed.token === current.token) return;
      } catch {
        // Fall through to the fail-closed ownership error.
      }
      throw new Error(`lock ownership for ${lockPath} was lost or could not be revalidated`);
    },
  };

  try {
    return await fn(lease);
  } finally {
    if (heartbeat !== null) clearInterval(heartbeat);
    // Release is best-effort by design and must never reject or mask the
    // critical section's outcome: by the time release runs, the mutation is
    // already decided, and callers such as updateRegistry would otherwise
    // observe a committed mutation as a rejection and skip post-commit
    // obligations (terminal lifecycle emission), losing evidence with no
    // retry path. Release never unlinks the shared lock path — it publishes
    // a token-scoped release marker and leaves residue collection to the next
    // contender — so a failed release degrades to slower contention recovery
    // through the stale-break takeover, never corruption.
    try {
      if (heartbeatInFlight !== null) await heartbeatInFlight;
    } catch {
      // A lost heartbeat write degrades to stale-break recovery.
    }
    // Plain filesystems have no compare-and-delete. Release therefore never
    // unlinks the shared lock path: it first publishes a token-scoped release
    // marker after the critical section, then leaves residue collection to the
    // next contender. Even if this process pauses or a stale-break takeover
    // happens afterward, no later step in this release can remove successor
    // ownership evidence.
    if (heldPayload !== null) {
      try {
        await markLockReleased(lockPath, heldPayload, new Date(now()).toISOString());
      } catch {
        // The release marker is a fast-handoff optimization; absence degrades
        // to stale-break recovery.
      }
      try {
        await rm(heartbeatPath(lockPath, heldPayload.token), { force: true });
        await rm(`${heartbeatPath(lockPath, heldPayload.token)}.tmp`, { force: true });
      } catch {
        // Heartbeat residue is token-scoped and collected by successors.
      }
    }
  }
}
