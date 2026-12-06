/*
<MODULE_CONTRACT>
<purpose>Liveness check for file-lock holders (RFC-1504): `holderIsDead`
decides whether the process that wrote a lock no longer exists — dead pids
are broken without waiting, foreign hosts keep the age rule, a foreign boot
id on this host means the holder died with the last boot. `currentBootId`
reads /proc/sys/kernel/random/boot_id when the platform has one.</purpose>
<non-goals>
  <item>No lock acquisition — os/flow/locks.ts and os/core/stamp-lock.ts own
  the O_EXCL path.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0028: token-scoped release markers without holder-side compare-delete</item>
  <item>RFC-0028: fail-closed election evidence reads and deterministic ordering hooks</item>
  <item>RFC-0028: permanent-sequence break election and live-breaker heartbeat invalidation</item>
  <item>RFC-0028: token-aware stale-lock break claims</item>
  <item>RFC-0028: collect completed election generations and avoid retries behind active tickets</item>
  <item>RFC-0028: monotonic-ticket stale-lock break election</item>
  <item>RFC-1504: step 2 — holderIsDead + currentBootId</item>
  <item>RFC-1504: steps 2-3 — holderIsDead, boot-id payload, dead-holder break in withFlowLock</item>
  <item>RFC-1504: review fixes — legacy acquiredAt fallback, atomic break claim, verified stamp release, onStale warnings</item>
</CHANGE_SUMMARY>
*/

import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm, rmdir, stat } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname } from "node:path";

export interface LockHolder {
  pid: number;
  host?: string;
  at?: string;
  token?: string;
  bootId?: string;
}

/** The machine's boot id, or undefined on platforms without one / on any read error. */
export function currentBootId(): string | undefined {
  try {
    const raw = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return raw.length > 0 ? raw : undefined;
  } catch {
    return undefined;
  }
}

/**
 * True when the recorded holder cannot exist anymore. A lock from another
 * host (or with no host at all) is never judged by pid — pid namespaces
 * differ, so the age rule stays the only breaker there. A same-host lock
 * carrying a bootId different from the current boot is dead by definition:
 * the machine restarted since it was written. Otherwise `kill(pid, 0)`
 * probes: ESRCH is dead, EPERM and success are alive; any other error is
 * treated as alive (fail closed).
 */
export function holderIsDead(lock: LockHolder, bootId: string | undefined = currentBootId()): boolean {
  if (lock.host === undefined || lock.host !== hostname()) return false;
  if (lock.bootId !== undefined && bootId !== undefined && lock.bootId !== bootId) return true;
  try {
    process.kill(lock.pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

export interface MalformedLockIdentity {
  kind: "malformed";
  sha256: string;
  size: number;
  ino: number;
  ctimeMs: number;
}

export type LockBreakExpected = { pid: number; at: string; token?: string; heartbeatAt?: string } | MalformedLockIdentity;

function isMalformedLockIdentity(expected: LockBreakExpected): expected is MalformedLockIdentity {
  return "kind" in expected && expected.kind === "malformed";
}

function malformedIdentityMatches(a: MalformedLockIdentity, b: MalformedLockIdentity): boolean {
  return a.sha256 === b.sha256 && a.size === b.size && a.ino === b.ino && a.ctimeMs === b.ctimeMs;
}

function plausiblePid(pid: unknown): pid is number {
  // Linux caps pid_max at 2^22; larger positive integers cannot name a holder
  // on the systems this filesystem protocol runs on. Non-Linux platforms keep
  // the conservative positive-safe-integer floor rather than inventing a port.
  if (!Number.isSafeInteger(pid) || (pid as number) <= 0) return false;
  return process.platform !== "linux" || (pid as number) <= 4_194_304;
}

export function lockHolderShapeValid(parsed: Record<string, unknown>): boolean {
  const at = typeof parsed["at"] === "string" ? parsed["at"] : typeof parsed["acquiredAt"] === "string" ? parsed["acquiredAt"] : "";
  return (
    plausiblePid(parsed["pid"]) &&
    at.trim() !== "" &&
    !Number.isNaN(Date.parse(at)) &&
    (parsed["host"] === undefined || (typeof parsed["host"] === "string" && parsed["host"].length > 0)) &&
    (parsed["token"] === undefined || (typeof parsed["token"] === "string" && parsed["token"].length > 0)) &&
    (parsed["bootId"] === undefined || (typeof parsed["bootId"] === "string" && parsed["bootId"].length > 0))
  );
}

/**
 * Identity of a lock-path publication that never became a parseable holder.
 * Content hash alone is insufficient — an empty successor-in-publication can
 * have the same bytes — so inode/ctime/size ride along as filesystem evidence.
 * Current acquisitions verify their payload before they are considered held,
 * therefore renaming this generation before publication completes cannot
 * displace a logical owner.
 */
export async function readMalformedLockIdentity(
  lockPath: string,
  readFileImpl: (path: string) => Promise<string> = async (path) => readFile(path, "utf8"),
): Promise<MalformedLockIdentity | null> {
  let raw: string;
  try {
    raw = await readFileImpl(lockPath);
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed !== null && typeof parsed === "object" && lockHolderShapeValid(parsed)) return null;
  } catch {
    // Parse failure is exactly the malformed-publication case.
  }
  try {
    const meta = await stat(lockPath);
    if (!meta.isFile()) return null;
    return {
      kind: "malformed",
      sha256: createHash("sha256").update(raw).digest("hex"),
      size: meta.size,
      ino: meta.ino,
      ctimeMs: meta.ctimeMs,
    };
  } catch {
    return null;
  }
}

interface BreakTicket {
  sequence: number;
  pid: number;
  host: string;
  boot: string;
  startTicks: number;
  file: string;
}

function currentEnvironmentParts(): { host: string; boot: string } {
  return {
    host: createHash("sha256").update(hostname()).digest("hex").slice(0, 16),
    boot: createHash("sha256").update(currentBootId() ?? "").digest("hex").slice(0, 16),
  };
}

function processStartTicks(pid: number): number | null {
  try {
    const raw = readFileSync(`/proc/${pid}/stat`, "utf8");
    const close = raw.lastIndexOf(")");
    if (close < 0) return null;
    const fields = raw.slice(close + 2).split(" ");
    const start = Number.parseInt(fields[19] ?? "", 10);
    return Number.isSafeInteger(start) && start > 0 ? start : null;
  } catch {
    return null;
  }
}

function lockGenerationHash(expected: LockBreakExpected | null): string {
  const identity = expected === null
    ? null
    : isMalformedLockIdentity(expected)
      ? {
          kind: expected.kind,
          sha256: expected.sha256,
          size: expected.size,
          ino: expected.ino,
          ctimeMs: expected.ctimeMs,
        }
      : { pid: expected.pid, at: expected.at, token: expected.token ?? null, heartbeatAt: expected.heartbeatAt ?? null };
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 24);
}

function breakTicketIsActive(ticket: BreakTicket, environment: { host: string; boot: string }): boolean {
  if (ticket.host !== environment.host) {
    // A foreign-host ticket cannot be pid-probed. Treating it as live is the
    // fail-closed direction on shared filesystems.
    return true;
  }
  if (ticket.boot !== environment.boot) return false;
  try {
    process.kill(ticket.pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
  // PID reuse must not resurrect an abandoned ticket. On Linux compare the
  // process start tick encoded at creation; when /proc cannot prove it, keep
  // the fail-closed live answer rather than breaking a possibly live winner.
  if (ticket.startTicks > 0) {
    const currentStart = processStartTicks(ticket.pid);
    if (currentStart !== null && currentStart !== ticket.startTicks) return false;
  }
  return true;
}

/** Generation-scoped release marker. The holder creates it only after its
 * critical section has completed; because the holder never unlinks the shared
 * lock path, a paused release cannot remove successor ownership evidence. */
export function lockReleasePath(lockPath: string, token: string): string {
  return `${lockPath}.released.${createHash("sha256").update(token).digest("hex")}`;
}

export async function lockReleaseMarkerExists(lockPath: string, token: string): Promise<boolean> {
  try {
    await readFile(lockReleasePath(lockPath, token), "utf8");
    return true;
  } catch {
    return false;
  }
}

/** Publish release evidence best-effort. A pre-existing marker is terminal;
 * a publication failure leaves the ordinary stale/dead recovery path in charge. */
export async function markLockReleased(lockPath: string, held: { pid: number; token: string }, at: string): Promise<void> {
  try {
    const marker = await open(lockReleasePath(lockPath, held.token), "wx");
    try {
      await marker.writeFile(JSON.stringify({ pid: held.pid, token: held.token, at }));
    } finally {
      await marker.close();
    }
  } catch {
    // EEXIST is terminal enough; other failures deliberately leave stale recovery.
  }
}

export interface LockBreakTestHooks {
  /** Runs after the initial election scan and before atomic sequence allocation. */
  afterClaimScan?: () => Promise<void>;
  /** Runs after the winner creates its heartbeat-invalidation marker and before final generation validation. */
  afterInvalidation?: () => Promise<void>;
}

/**
 * Elect exactly one live breaker for one observed lock generation. A
 * canonical `claim-<sequence>` directory is the atomic sequence reservation
 * and is never renamed during publication. The whole election directory is
 * collected only after its observed lock generation is broken or replaced,
 * bounding ordinary recycle residue without making a live election reusable.
 * Inside its owned claim the contender atomically renames a unique pending
 * directory to its identity ticket. Cleanup only removes exact empty pending
 * or unpublished-claim paths; if publication wins the race the cleanup path
 * is gone, and if cleanup wins publication fails and that contender never
 * participates. Final tickets carry host/boot/pid-start evidence so reboots
 * and PID reuse do not resurrect an abandoned winner.
 */
async function enterBreakElection(
  lockPath: string,
  expected: LockBreakExpected | null,
  hooks?: LockBreakTestHooks,
): Promise<{ won: boolean; ticketFile: string | null }> {
  const electionDir = `${lockPath}.break.${lockGenerationHash(expected)}`;
  await mkdir(electionDir, { recursive: true });
  const environment = currentEnvironmentParts();
  const claimSequence = (name: string): number | null => {
    const match = name.match(/^claim-(\d{6,})$/);
    return match === null ? null : Number.parseInt(match[1]!, 10);
  };
  const ticketInClaim = (name: string): Omit<BreakTicket, "sequence" | "file"> | null => {
    const match = name.match(/^ticket-(\d+)-([0-9a-f]{16})-([0-9a-f]{16})-(\d+)-([0-9a-f-]{36})$/);
    if (match === null) return null;
    return {
      pid: Number.parseInt(match[1]!, 10),
      host: match[2]!,
      boot: match[3]!,
      startTicks: Number.parseInt(match[4]!, 10),
    };
  };
  const listClaims = async (): Promise<Array<{ sequence: number; dir: string; entries: string[] }>> => {
    const claims: Array<{ sequence: number; dir: string; entries: string[] }> = [];
    for (const name of await readdir(electionDir)) {
      const sequence = claimSequence(name);
      if (sequence === null) continue;
      const dir = `${electionDir}/${name}`;
      try {
        claims.push({ sequence, dir, entries: await readdir(dir) });
      } catch (error) {
        // A concurrently removed unpublished claim is not election evidence;
        // every other read failure stays fail-closed instead of erasing a
        // possibly live lower sequence from the election proof.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return claims.sort((a, b) => a.sequence - b.sequence);
  };

  let sequence = 0;
  const existingClaims = await listClaims();
  for (const claim of existingClaims) {
    sequence = Math.max(sequence, claim.sequence);
    if (claim.entries.includes("done")) continue;
    const ticketNames = claim.entries.map(ticketInClaim).filter((ticket) => ticket !== null);
    if (
      ticketNames.some((ticket) =>
        breakTicketIsActive({ sequence: claim.sequence, ...ticket, file: claim.dir }, environment),
      )
    ) {
      // A newer retry cannot outrank an already published ticket. Avoid
      // growing one terminal claim directory per attempt behind a foreign or
      // paused breaker; the active ticket remains the serialization witness.
      return { won: false, ticketFile: null };
    }
  }
  await hooks?.afterClaimScan?.();
  let claimDir: string | null = null;
  for (;;) {
    sequence += 1;
    const candidate = `${electionDir}/claim-${String(sequence).padStart(6, "0")}`;
    try {
      await mkdir(candidate);
      claimDir = candidate;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }

  const startTicks = processStartTicks(process.pid) ?? 0;
  const pending = `${claimDir}/pending-${randomUUID()}`;
  const ticketName = `ticket-${process.pid}-${environment.host}-${environment.boot}-${startTicks}-${randomUUID()}`;
  try {
    await mkdir(pending);
    await rename(pending, `${claimDir}/${ticketName}`);
  } catch {
    // Exact-path cleanup won the publication race, or the unpublished claim
    // was removed. This process never became a ticket holder.
    return { won: false, ticketFile: null };
  }

  const donePath = `${claimDir}/done`;
  try {
    const claims = await listClaims();
    const selfMeta = ticketInClaim(ticketName);
    if (selfMeta === null) throw new Error("break election ticket did not parse");
    let won = true;
    for (const claim of claims) {
      if (claim.sequence >= sequence) break;
      if (claim.entries.includes("done")) continue;
      const ticketNames = claim.entries.map(ticketInClaim).filter((ticket) => ticket !== null);
      if (ticketNames.length > 0) {
        if (breakTicketIsActive({ sequence: claim.sequence, ...ticketNames[0]!, file: claim.dir }, environment)) {
          won = false;
          break;
        }
        continue;
      }
      // Unpublished lower claims cannot have won yet. Remove only exact empty
      // pending paths and then the exact empty claim; if either race is lost,
      // fail closed and let a later retry re-read the now-published ticket.
      let unpublished = true;
      for (const entry of claim.entries) {
        if (!entry.startsWith("pending-")) continue;
        try {
          await rmdir(`${claim.dir}/${entry}`);
        } catch {
          unpublished = false;
        }
      }
      if (!unpublished) {
        won = false;
        break;
      }
      try {
        await rmdir(claim.dir);
      } catch {
        won = false;
        break;
      }
    }
    if (!won) {
      try {
        const handle = await open(donePath, "wx");
        await handle.close();
      } catch {
        // This unique claim is already terminal; EEXIST is enough.
      }
    }
    return { won, ticketFile: claimDir };
  } catch (error) {
    try {
      const handle = await open(donePath, "wx");
      await handle.close();
    } catch {
      // Best-effort retirement only; ticket pid/boot evidence expires it.
    }
    throw error;
  }
}

async function finishBreakElection(ticketFile: string | null): Promise<void> {
  if (ticketFile === null) return;
  try {
    const handle = await open(`${ticketFile}/done`, "wx");
    await handle.close();
  } catch {
    // EEXIST is terminal enough; election files are generation-scoped evidence.
  }
}

function breakInvalidationName(lockPath: string, token: string, uuid: string = "*"): string {
  const environment = currentEnvironmentParts();
  const startTicks = processStartTicks(process.pid) ?? 0;
  return `${lockPath}.break-in-progress.${createHash("sha256").update(token).digest("hex")}.${process.pid}_${environment.host}_${environment.boot}_${startTicks}_${uuid}`;
}

function parseBreakInvalidationName(name: string, lockPath: string, token: string): { pid: number; host: string; boot: string; startTicks: number } | null {
  const prefix = `${lockPath.split("/").pop()}.break-in-progress.${createHash("sha256").update(token).digest("hex")}.`;
  if (!name.startsWith(prefix)) return null;
  const match = name.slice(prefix.length).match(/^(\d+)_([0-9a-f]{16})_([0-9a-f]{16})_(\d+)_([0-9a-f-]{36})$/);
  if (match === null) return null;
  return {
    pid: Number.parseInt(match[1]!, 10),
    host: match[2]!,
    boot: match[3]!,
    startTicks: Number.parseInt(match[4]!, 10),
  };
}

export function lockBreakInvalidationPath(lockPath: string, token: string): string {
  return breakInvalidationName(lockPath, token, randomUUID());
}

/** True when a live same-environment breaker owns a token-scoped invalidation
 * marker. Dead/rebooted/PID-reused markers are ignored so a crashed breaker
 * cannot suppress heartbeats forever; foreign-host markers stay fail-closed. */
export async function lockBreakInvalidationActive(lockPath: string, token: string): Promise<boolean> {
  const base = lockPath.split("/").pop()!;
  let entries: string[];
  try {
    entries = await readdir(dirname(lockPath));
  } catch {
    return true;
  }
  const environment = currentEnvironmentParts();
  for (const name of entries) {
    if (!name.startsWith(`${base}.break-in-progress.`)) continue;
    const parsed = parseBreakInvalidationName(name, lockPath, token);
    if (parsed === null) continue;
    if (breakTicketIsActive({ sequence: 0, ...parsed, file: name }, environment)) return true;
  }
  return false;
}

/**
 * Claim the right to remove a stale/dead lock file for exactly one live
 * contender. The observed payload is first verified, then a monotonic-ticket
 * election authorizes at most one live breaker for that lock generation, then
 * the payload is verified again immediately before the rename. Returns the
 * tombstone path for the caller to unlink, or null when this contender did
 * not win the generation or the lock changed hands — in those cases a fresh
 * holder must not be touched.
 */
export async function claimLockBreak(
  lockPath: string,
  expected: LockBreakExpected | null,
  hooks?: LockBreakTestHooks,
): Promise<string | null> {
  const tombPath = `${lockPath}.tomb.${process.pid}.${Date.now()}`;
  const electionDir = `${lockPath}.break.${lockGenerationHash(expected)}`;
  const matchesExpected = async (): Promise<boolean> => {
    if (expected === null) {
      await readFile(lockPath, "utf8");
      return true;
    }
    if (isMalformedLockIdentity(expected)) {
      const current = await readMalformedLockIdentity(lockPath);
      return current !== null && malformedIdentityMatches(current, expected);
    }
    const current = JSON.parse(await readFile(lockPath, "utf8")) as Record<string, unknown>;
    const at = typeof current["at"] === "string" ? current["at"]
      : typeof current["acquiredAt"] === "string" ? current["acquiredAt"]
      : "";
    const token = typeof current["token"] === "string" ? current["token"] : undefined;
    let heartbeatAt: string | undefined;
    if (token !== undefined) {
      try {
        const generation = createHash("sha256").update(token).digest("hex");
        const beat = JSON.parse(await readFile(`${lockPath}.heartbeat.${generation}`, "utf8")) as Record<string, unknown>;
        if (
          beat["pid"] === current["pid"] &&
          beat["token"] === token &&
          typeof beat["at"] === "string" &&
          !Number.isNaN(Date.parse(beat["at"])) &&
          Date.parse(beat["at"]) <= Date.now()
        ) heartbeatAt = beat["at"];
      } catch {
        heartbeatAt = undefined;
      }
    }
    // The elected winner's token-scoped invalidation marker is the ordering
    // barrier: a heartbeat ordered after it cannot become a valid renewal, and
    // the displaced holder is fenced by token loss before it may mutate shared
    // evidence.
    return current["pid"] === expected.pid && at === expected.at && token === expected.token && heartbeatAt === expected.heartbeatAt;
  };
  const sameAcquisition = async (): Promise<boolean> => {
    if (expected === null) {
      try {
        await readFile(lockPath, "utf8");
        return true;
      } catch {
        return false;
      }
    }
    if (isMalformedLockIdentity(expected)) {
      const current = await readMalformedLockIdentity(lockPath);
      return current !== null && malformedIdentityMatches(current, expected);
    }
    try {
      const current = JSON.parse(await readFile(lockPath, "utf8")) as Record<string, unknown>;
      const at = typeof current["at"] === "string"
        ? current["at"]
        : typeof current["acquiredAt"] === "string"
          ? current["acquiredAt"]
          : "";
      return current["pid"] === expected.pid &&
        at === expected.at &&
        (typeof current["token"] === "string" ? current["token"] : undefined) === expected.token;
    } catch {
      return false;
    }
  };
  let election: { won: boolean; ticketFile: string | null } = { won: false, ticketFile: null };
  let invalidationPath: string | null = null;
  let breakCompleted = false;
  let observedGenerationReplaced = false;
  try {
    if (!(await matchesExpected())) return null;
    election = await enterBreakElection(lockPath, expected, hooks);
    if (!election.won) return null;
    if (expected !== null && !isMalformedLockIdentity(expected) && expected.token !== undefined) {
      // Heartbeat publication is ordered against this token-scoped invalidation
      // marker. Once the elected winner creates it, a heartbeat that has not
      // already been published cannot become a valid renewal for this lock
      // generation; a failed pre-rename validation removes the marker again.
      invalidationPath = lockBreakInvalidationPath(lockPath, expected.token);
      try {
        const handle = await open(invalidationPath, "wx");
        await handle.close();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      await hooks?.afterInvalidation?.();
    }
    if (!(await matchesExpected())) {
      observedGenerationReplaced = !(await sameAcquisition());
      return null;
    }
    await rename(lockPath, tombPath);
    breakCompleted = true;
    return tombPath;
  } catch {
    return null;
  } finally {
    if (invalidationPath !== null) await rm(invalidationPath, { force: true });
    await finishBreakElection(election.ticketFile);
    if (breakCompleted || observedGenerationReplaced) {
      try {
        await rm(electionDir, { recursive: true, force: true });
      } catch {
        // Election-residue collection is best-effort. A losing contender can
        // still be publishing or retiring its claim while the winner recycles
        // the completed generation; that race must not invalidate an already
        // correct break or surface as a consult failure.
      }
    }
  }
}
