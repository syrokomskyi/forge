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
import { mkdir, open, readdir, readFile, rename, rmdir, stat } from "node:fs/promises";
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

export type LockBreakExpected = { pid: number; at: string; token?: string; heartbeatAt?: string } | MalformedLockIdentity;

function isMalformedLockIdentity(expected: LockBreakExpected): expected is MalformedLockIdentity {
  return "kind" in expected && expected.kind === "malformed";
}

function malformedIdentityMatches(a: MalformedLockIdentity, b: MalformedLockIdentity): boolean {
  return a.sha256 === b.sha256 && a.size === b.size && a.ino === b.ino && a.ctimeMs === b.ctimeMs;
}

export function lockHolderShapeValid(parsed: Record<string, unknown>): boolean {
  const at = typeof parsed["at"] === "string" ? parsed["at"] : typeof parsed["acquiredAt"] === "string" ? parsed["acquiredAt"] : "";
  return (
    Number.isSafeInteger(parsed["pid"]) &&
    (parsed["pid"] as number) > 0 &&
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

function parseBreakTicket(name: string): BreakTicket | null {
  const match = name.match(/^ticket-(\d{6,})-(\d+)-([0-9a-f]{16})-([0-9a-f]{16})-(\d+)-([0-9a-f-]{36})$/);
  if (match === null) return null;
  return {
    sequence: Number.parseInt(match[1]!, 10),
    pid: Number.parseInt(match[2]!, 10),
    host: match[3]!,
    boot: match[4]!,
    startTicks: Number.parseInt(match[5]!, 10),
    file: name,
  };
}

function parseBreakClaim(name: string): number | null {
  const match = name.match(/^claim-(\d{6,})$/);
  return match === null ? null : Number.parseInt(match[1]!, 10);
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

/**
 * Elect exactly one live breaker for one observed lock generation. Sequence
 * ownership itself is atomic: contenders first mkdir the canonical
 * claim-<sequence> directory, and exactly one mkdir can win that sequence.
 * The winner then renames its empty claim into an identity-carrying ticket.
 * Higher contenders remove only the exact empty claim path; if the creator
 * wins the rename race the cleanup path no longer exists, and if cleanup wins
 * the creator's rename fails and it never participates. Final tickets are
 * immutable and carry host/boot/pid-start evidence so reboots and PID reuse
 * do not resurrect an abandoned winner.
 */
async function enterBreakElection(
  lockPath: string,
  expected: LockBreakExpected | null,
): Promise<{ won: boolean; ticketFile: string | null }> {
  const electionDir = `${lockPath}.break.${lockGenerationHash(expected)}`;
  await mkdir(electionDir, { recursive: true });
  const environment = currentEnvironmentParts();
  let sequence = 0;
  for (const name of await readdir(electionDir)) {
    sequence = Math.max(sequence, parseBreakTicket(name)?.sequence ?? 0, parseBreakClaim(name) ?? 0);
  }
  let claimFile: string | null = null;
  for (;;) {
    sequence += 1;
    const candidate = `${electionDir}/claim-${String(sequence).padStart(6, "0")}`;
    try {
      await mkdir(candidate);
      claimFile = candidate;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }

  const startTicks = processStartTicks(process.pid) ?? 0;
  const ticketName = `ticket-${String(sequence).padStart(6, "0")}-${process.pid}-${environment.host}-${environment.boot}-${startTicks}-${randomUUID()}`;
  const ticketFile = `${electionDir}/${ticketName}`;
  try {
    await rename(claimFile, ticketFile);
  } catch {
    // The empty claim was cleaned before publication. This contender never
    // became a ticket holder; retrying allocates a fresh later sequence.
    return { won: false, ticketFile: null };
  }

  try {
    const entries = await readdir(electionDir);
    const tickets = entries
      .map(parseBreakTicket)
      .filter((ticket): ticket is BreakTicket => ticket !== null)
      .sort((a, b) => a.sequence - b.sequence);
    const self = parseBreakTicket(ticketName);
    if (self === null) throw new Error("break election ticket did not parse");
    let won = true;
    for (const name of entries) {
      const claimSequence = parseBreakClaim(name);
      if (claimSequence !== null && claimSequence < self.sequence) {
        try {
          await rmdir(`${electionDir}/${name}`);
        } catch {
          // Either the claim owner won the publication race or the path is not
          // safely removable. Both cases fail closed for this attempt.
          won = false;
          break;
        }
      }
    }
    if (won) {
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
      // Best-effort retirement only; the ticket's pid/boot evidence expires it.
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
    let heartbeatAt: string | undefined;
    if (token !== undefined) {
      try {
        const generation = createHash("sha256").update(token).digest("hex");
        const beat = JSON.parse(await readFile(`${lockPath}.heartbeat.${generation}`, "utf8")) as Record<string, unknown>;
        if (beat["pid"] === current["pid"] && beat["token"] === token && typeof beat["at"] === "string") heartbeatAt = beat["at"];
      } catch {
        heartbeatAt = undefined;
      }
    }
    // The successful final check is the break attempt's linearization point:
    // a heartbeat publication ordered after it is too late, and the displaced
    // holder is fenced by token loss before it may mutate shared evidence.
    return current["pid"] === expected.pid && at === expected.at && token === expected.token && heartbeatAt === expected.heartbeatAt;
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
