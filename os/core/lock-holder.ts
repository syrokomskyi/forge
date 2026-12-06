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
  <item>RFC-0028: token-aware stale-lock break claims</item>
  <item>RFC-0028: monotonic-ticket stale-lock break election</item>
  <item>RFC-1504: step 2 — holderIsDead + currentBootId</item>
  <item>RFC-1504: steps 2-3 — holderIsDead, boot-id payload, dead-holder break in withFlowLock</item>
  <item>RFC-1504: review fixes — legacy acquiredAt fallback, atomic break claim, verified stamp release, onStale warnings</item>
</CHANGE_SUMMARY>
*/

import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, stat } from "node:fs/promises";
import { hostname } from "node:os";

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

export type LockBreakExpected = { pid: number; at: string; token?: string } | MalformedLockIdentity;

function isMalformedLockIdentity(expected: LockBreakExpected): expected is MalformedLockIdentity {
  return "kind" in expected && expected.kind === "malformed";
}

function malformedIdentityMatches(a: MalformedLockIdentity, b: MalformedLockIdentity): boolean {
  return a.sha256 === b.sha256 && a.size === b.size && a.ino === b.ino && a.ctimeMs === b.ctimeMs;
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
    if (parsed !== null && typeof parsed === "object" && typeof parsed["pid"] === "number") return null;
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
  environment: string;
  file: string;
}

function currentEnvironmentHash(): string {
  return createHash("sha256").update(`${hostname()}\0${currentBootId() ?? ""}`).digest("hex").slice(0, 16);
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
      : { pid: expected.pid, at: expected.at, token: expected.token ?? null };
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 24);
}

function parseBreakTicket(name: string): BreakTicket | null {
  const match = name.match(/^ticket-(\d{6,})-(\d+)-([0-9a-f]{16})-([0-9a-f-]{36})$/);
  if (match === null) return null;
  return {
    sequence: Number.parseInt(match[1]!, 10),
    pid: Number.parseInt(match[2]!, 10),
    environment: match[3]!,
    file: name,
  };
}

function breakTicketIsActive(ticket: BreakTicket, environment: string): boolean {
  if (ticket.environment !== environment) {
    // A foreign-host ticket cannot be pid-probed. Treating it as live is the
    // fail-closed direction: the lock may wait, but a successor generation is
    // never displaced on an unproven ownership claim.
    return true;
  }
  try {
    process.kill(ticket.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function touchExclusive(file: string): Promise<boolean> {
  try {
    const handle = await open(file, "wx");
    await handle.close();
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/**
 * Elect exactly one live breaker for one observed lock generation. Tickets
 * are immutable empty files whose complete identity is encoded in the name;
 * they are never deleted or reused, so the atomic create sequence gives a
 * stable order even when contenders overlap. A holder of ticket N only wins
 * when every lower ticket is done or its recorded process is dead. This is
 * the piece POSIX rename cannot provide by itself: a delayed loser never gets
 * permission to rename a successor lock.
 */
async function enterBreakElection(
  lockPath: string,
  expected: LockBreakExpected | null,
): Promise<{ won: boolean; ticketFile: string | null }> {
  const electionDir = `${lockPath}.break.${lockGenerationHash(expected)}`;
  await mkdir(electionDir, { recursive: true });
  const environment = currentEnvironmentHash();
  let sequence = 0;
  for (const name of await readdir(electionDir)) {
    const ticket = parseBreakTicket(name);
    if (ticket !== null) sequence = Math.max(sequence, ticket.sequence);
  }
  let ticketFile: string | null = null;
  for (;;) {
    sequence += 1;
    const candidate = `ticket-${String(sequence).padStart(6, "0")}-${process.pid}-${environment}-${randomUUID()}`;
    const file = `${electionDir}/${candidate}`;
    if (await touchExclusive(file)) {
      ticketFile = file;
      break;
    }
  }

  try {
    const entries = await readdir(electionDir);
    const tickets = entries
      .map(parseBreakTicket)
      .filter((ticket): ticket is BreakTicket => ticket !== null)
      .sort((a, b) => a.sequence - b.sequence);
    const self = parseBreakTicket(ticketFile.split("/").pop()!);
    if (self === null) throw new Error("break election ticket did not parse");
    let won = true;
    for (const ticket of tickets) {
      if (ticket.sequence >= self.sequence) break;
      let isDone = false;
      try {
        const handle = await open(`${electionDir}/${ticket.file}.done`, "r");
        await handle.close();
        isDone = true;
      } catch {
        isDone = false;
      }
      if (!isDone && breakTicketIsActive(ticket, environment)) {
        won = false;
        break;
      }
    }
    if (!won) {
      try {
        const handle = await open(`${ticketFile}.done`, "wx");
        await handle.close();
      } catch {
        // This unique ticket is already terminal; EEXIST is enough.
      }
    }
    return { won, ticketFile };
  } catch (error) {
    try {
      const handle = await open(`${ticketFile}.done`, "wx");
      await handle.close();
    } catch {
      // Best-effort retirement only; the ticket's pid eventually expires it.
    }
    throw error;
  }
}

async function finishBreakElection(ticketFile: string | null): Promise<void> {
  if (ticketFile === null) return;
  try {
    const handle = await open(`${ticketFile}.done`, "wx");
    await handle.close();
  } catch {
    // EEXIST is terminal enough; election files are generation-scoped evidence.
  }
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
): Promise<string | null> {
  const tombPath = `${lockPath}.tomb.${process.pid}.${Date.now()}`;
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
    return current["pid"] === expected.pid && at === expected.at && token === expected.token;
  };
  let election: { won: boolean; ticketFile: string | null } = { won: false, ticketFile: null };
  try {
    if (!(await matchesExpected())) return null;
    election = await enterBreakElection(lockPath, expected);
    if (!election.won) return null;
    if (!(await matchesExpected())) return null;
    await rename(lockPath, tombPath);
    return tombPath;
  } catch {
    return null;
  } finally {
    await finishBreakElection(election.ticketFile);
  }
}
