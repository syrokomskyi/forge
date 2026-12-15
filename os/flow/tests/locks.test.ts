/*
<MODULE_CONTRACT>
<purpose>withFlowLock + holderIsDead lock-file tests on tmpdir locks (RFC-1504,
AC-1..AC-4): a lock whose pid does not exist on this host is broken without
waiting; a live pid waits to the age limit; a foreign host applies the age
rule only; a foreign boot id on this host is treated as dead. Uses injected
now/sleep — no real waits.</purpose>
<non-goals>
  <item>No real repository — lock files live under os.tmpdir().</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0028: lock heartbeat and no-live-age-break regression tests</item>
  <item>RFC-1504: step 1 — dead-holder lock tests</item>
  <item>RFC-1504: review fixes — legacy acquiredAt fallback, atomic break claim, verified stamp release, onStale warnings</item>
  <item>RFC-1515: close rfc-1515 review findings — delete tolerated paths before worktree remove, prune vanished registrations, verified branch -D, shared held-lock render, gated e2e throw, journal toleratedState, edge tests</item>
</CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir, hostname } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { afterEach, describe, expect, it } from "vitest";
import { rmrfSettled } from "./helpers.ts";

import { claimLockBreak, currentBootId, holderIsDead, lockBreakInvalidationPath, lockReleasePath } from "../../core/lock-holder.ts";
import { describeHeldLock, setLockPlatformForTests, withFlowLock, LockTimeoutError } from "../locks.ts";

const dirs: string[] = [];
afterEach(async () => {
  setLockPlatformForTests(undefined);
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

const deadPid = (): number => {
  const pid = spawnSync(process.execPath, ["-e", ""]).pid;
  if (pid === undefined) throw new Error("spawn failed — cannot produce a dead pid");
  return pid;
};
const livePid = (): number => process.pid;
const HOST = hostname();

function fakeClock(start = 0) {
  let t = start;
  const sleep = async (ms: number): Promise<void> => {
    t += ms;
  };
  return { now: () => t, sleep, advance: (ms: number) => (t += ms) };
}

function heartbeatFileFor(lockPath: string, token: string): string {
  return `${lockPath}.heartbeat.${createHash("sha256").update(token).digest("hex")}`;
}

async function waitForHeartbeatAt(
  file: string,
  predicate: (at: string) => boolean,
  timeoutMs = 2000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const at = (JSON.parse(await readFile(file, "utf8")) as { at: string }).at;
      if (predicate(at)) return at;
    } catch {
      // The first heartbeat may not have been published yet; keep polling.
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for heartbeat freshness in ${file}`);
}

const io = { readFile: (p: string) => readFile(p, "utf8") };

async function lockDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "flow-lock-"));
  dirs.push(dir);
  return dir;
}

interface StaleCall {
  path: string;
  at: string;
  ageMs: number;
  reason?: string;
  pid?: number;
  host?: string;
}

describe("holderIsDead (RFC-1504)", () => {
  it("dead pid on this host → dead (AC-1 basis)", () => {
    expect(holderIsDead({ pid: deadPid(), host: HOST })).toBe(true);
  });

  it("live pid on this host → alive", () => {
    expect(holderIsDead({ pid: livePid(), host: HOST })).toBe(false);
  });

  it("foreign host → never dead by pid (AC-3 basis)", () => {
    expect(holderIsDead({ pid: deadPid(), host: "other-host" })).toBe(false);
  });

  it("absent host → never dead by pid", () => {
    expect(holderIsDead({ pid: deadPid() })).toBe(false);
  });

  it("a pid we cannot signal (EPERM) counts as alive — fail closed", () => {
    // init (pid 1) on POSIX; the System process (pid 4) on Windows — each
    // survives or EPERMs a signal-0 on its own platform, never ESRCH.
    const unsignalablePid = process.platform === "win32" ? 4 : 1;
    expect(holderIsDead({ pid: unsignalablePid, host: HOST })).toBe(false);
  });

  it("different boot id on this host → dead even with a live pid (AC-4 basis)", () => {
    const boot = currentBootId();
    if (boot === undefined) return; // non-Linux — the boot rule cannot fire
    expect(holderIsDead({ pid: livePid(), host: HOST, bootId: "different-boot" })).toBe(true);
  });
});

describe("withFlowLock dead-holder recovery (RFC-1504)", () => {
  it("acquires a dead-holder lock without waiting (AC-1)", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "test.lock");
    const at = new Date().toISOString();
    await writeFile(lockPath, JSON.stringify({ pid: deadPid(), host: HOST, at }));

    const stale: StaleCall[] = [];
    const clock = fakeClock();
    const result = await withFlowLock(
      lockPath,
      {
        waitMs: 60_000,
        staleMs: 3_600_000,
        onStale: (l) => stale.push(l as StaleCall),
        now: clock.now,
        sleep: clock.sleep,
      },
      async () => "held",
      io,
    );
    expect(result).toBe("held");
    expect(stale).toHaveLength(1);
    expect(stale[0]?.reason).toBe("dead-holder");
    expect(stale[0]?.pid).toBeGreaterThan(0);
    // Release is marker-first: residue remains until the next contender
    // recycles it, so a paused release can never delete successor ownership.
    const released = JSON.parse(await readFile(lockPath, "utf8")) as { token: string };
    expect(await readFile(lockReleasePath(lockPath, released.token), "utf8")).toContain(released.token);
    await withFlowLock(lockPath, { waitMs: 500, staleMs: 3_600_000 }, async () => {
      const successor = JSON.parse(await readFile(lockPath, "utf8")) as { token: string };
      expect(successor.token).not.toBe(released.token);
    }, io);
  });

  it("waits to the age limit behind a live pid (AC-2)", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "test.lock");
    const at = new Date().toISOString();
    await writeFile(lockPath, JSON.stringify({ pid: livePid(), host: HOST, at }));

    const clock = fakeClock();
    const stale: StaleCall[] = [];
    await expect(
      withFlowLock(
        lockPath,
        {
          waitMs: 500,
          staleMs: 3_600_000,
          onStale: (l) => stale.push(l as StaleCall),
          now: clock.now,
          sleep: clock.sleep,
        },
        async () => "held",
        io,
      ),
    ).rejects.toBeInstanceOf(LockTimeoutError);
    expect(stale).toHaveLength(0);
    // The live lock file survives the refused wait.
    const held = JSON.parse(await readFile(lockPath, "utf8")) as { pid: number };
    expect(held.pid).toBe(livePid());
  });

  it("a foreign host applies only the age rule (AC-3)", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "test.lock");
    const at = new Date().toISOString();
    await writeFile(lockPath, JSON.stringify({ pid: deadPid(), host: "other-host", at }));

    const clock = fakeClock();
    const stale: StaleCall[] = [];
    await expect(
      withFlowLock(
        lockPath,
        {
          waitMs: 500,
          staleMs: 3_600_000,
          onStale: (l) => stale.push(l as StaleCall),
          now: clock.now,
          sleep: clock.sleep,
        },
        async () => "held",
        io,
      ),
    ).rejects.toBeInstanceOf(LockTimeoutError);
    expect(stale).toHaveLength(0); // dead pid on a foreign host is not broken
  });

  it("a different boot id on this host is broken without waiting (AC-4)", async () => {
    const boot = currentBootId();
    if (boot === undefined) return; // non-Linux platform — rule not applicable
    const dir = await lockDir();
    const lockPath = join(dir, "test.lock");
    const at = new Date().toISOString();
    await writeFile(
      lockPath,
      JSON.stringify({ pid: livePid(), host: HOST, at, bootId: "different-boot" }),
    );

    const stale: StaleCall[] = [];
    const result = await withFlowLock(
      lockPath,
      {
        waitMs: 500,
        staleMs: 3_600_000,
        onStale: (l) => stale.push(l as StaleCall),
      },
      async () => "held",
      io,
    );
    expect(result).toBe("held");
    expect(stale[0]?.reason).toBe("dead-holder");
  });

  it("writes bootId into fresh lock content when available", async () => {
    const boot = currentBootId();
    const dir = await lockDir();
    const lockPath = join(dir, "test.lock");
    let captured: { bootId?: string } | null = null;
    await withFlowLock(
      lockPath,
      { waitMs: 500, staleMs: 3_600_000 },
      async () => {
        captured = JSON.parse(await readFile(lockPath, "utf8")) as { bootId?: string };
      },
      io,
    );
    const content = captured as { bootId?: string } | null;
    if (boot === undefined) expect(content?.bootId).toBeUndefined();
    else expect(content?.bootId).toBe(boot);
  });
});

describe("describeHeldLock — RFC-1515 lock payload classification", () => {
  it("reports a live local holder with a numeric heldMs", () => {
    const at = new Date(Date.now() - 5_000).toISOString();
    const lock = describeHeldLock({ pid: livePid(), host: HOST, at }, 3_600_000);
    expect(lock.disposition).toBe("live");
    expect(lock.heldMs).toBeGreaterThanOrEqual(5_000);
    expect(lock.pid).toBe(process.pid);
    expect(lock.host).toBe(HOST);
    expect(lock.at).toBe(at);
  });

  it("reports a dead local pid as dead-holder even inside the stale budget", () => {
    const lock = describeHeldLock(
      { pid: deadPid(), host: HOST, at: new Date().toISOString() },
      3_600_000,
    );
    expect(lock.disposition).toBe("dead-holder");
  });

  it("reports a live holder beyond the stale budget as stale", () => {
    const at = new Date(Date.now() - 7_200_000).toISOString();
    const lock = describeHeldLock({ pid: livePid(), host: HOST, at }, 3_600_000);
    expect(lock.disposition).toBe("stale");
    expect(lock.heldMs).toBeGreaterThan(3_600_000);
  });

  it("degrades heldMs to null when the holder timestamp never parsed", () => {
    const lock = describeHeldLock({ pid: livePid(), host: HOST, at: "garbage" }, 3_600_000);
    expect(lock.heldMs).toBeNull();
    expect(lock.disposition).toBe("live");
  });

  it("lease fencing rejects ownership after a takeover even when pid and timestamp collide", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "fencing.lock");
    await withFlowLock(
      lockPath,
      { waitMs: 100, staleMs: 60_000 },
      async (lease) => {
        const held = JSON.parse(await readFile(lockPath, "utf8")) as { pid: number; at: string };
        await writeFile(
          lockPath,
          JSON.stringify({ pid: held.pid, host: hostname(), at: held.at, token: "successor-token" }),
        );
        await expect(lease.assertOwner()).rejects.toThrow("lock ownership");
      },
      io,
    );
  });


  it("stale-lock break claims compare the fencing token as well as pid and timestamp", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "token-break-claim.lock");
    const at = new Date().toISOString();
    await writeFile(lockPath, JSON.stringify({ pid: 424242, host: HOST, at, token: "successor-token" }));
    const refused = await claimLockBreak(lockPath, { pid: 424242, at, token: "observed-token" });
    expect(refused).toBeNull();
    expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({ token: "successor-token" });

    const claimed = await claimLockBreak(lockPath, { pid: 424242, at, token: "successor-token" });
    expect(claimed).not.toBeNull();
  });

  it("elects at most one breaker for a dead lock generation and preserves its successor", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "elected-break-claim.lock");
    const at = new Date().toISOString();
    const observed = { pid: 424242, at, token: "dead-token" };
    await writeFile(lockPath, JSON.stringify({ ...observed, host: HOST }));

    const claims = await Promise.all(Array.from({ length: 8 }, () => claimLockBreak(lockPath, observed)));
    const tombs = claims.filter((claim): claim is string => claim !== null);
    expect(tombs).toHaveLength(1);
    for (const tomb of tombs) await rm(tomb, { force: true });

    await writeFile(lockPath, JSON.stringify({ pid: livePid(), host: HOST, at, token: "successor-token" }));
    const retries = await Promise.all(Array.from({ length: 8 }, () => claimLockBreak(lockPath, observed)));
    expect(retries.every((claim) => claim === null)).toBe(true);
    expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({ token: "successor-token" });

    expect(
      (await readdir(dir)).some((name) => name.startsWith("elected-break-claim.lock.break.")),
    ).toBe(false);
  });

  it("a break-in-progress marker invalidates heartbeat publication for that token", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "heartbeat-invalidation.lock");
    await withFlowLock(
      lockPath,
      { waitMs: 100, staleMs: 60_000, heartbeatMs: 5 },
      async () => {
        const held = JSON.parse(await readFile(lockPath, "utf8")) as { token: string };
        const heartbeat = `${lockPath}.heartbeat.${createHash("sha256").update(held.token).digest("hex")}`;
        for (let i = 0; i < 20; i++) {
          try {
            await readFile(heartbeat);
            break;
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 5));
          }
        }
        await writeFile(lockBreakInvalidationPath(lockPath, held.token), "");
        for (let i = 0; i < 100; i++) {
          try {
            await readFile(heartbeat);
            await new Promise((resolve) => setTimeout(resolve, 5));
          } catch {
            return;
          }
        }
        throw new Error("heartbeat remained valid after break invalidation");
      },
      io,
    );
  });

  it("a contender paused before claiming cannot affect a successor after the prior election is collected", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "delayed-scan-election.lock");
    const at = new Date().toISOString();
    const observed = { pid: 424242, at, token: "dead-token" };
    await writeFile(lockPath, JSON.stringify({ ...observed, host: HOST }));

    let scannedResolve!: () => void;
    let releaseResolve!: () => void;
    const scanned = new Promise<void>((resolve) => {
      scannedResolve = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });
    const delayed = claimLockBreak(lockPath, observed, {
      afterClaimScan: async () => {
        scannedResolve();
        await release;
      },
    });
    await scanned;

    const winnerTomb = await claimLockBreak(lockPath, observed);
    expect(winnerTomb).not.toBeNull();
    if (winnerTomb !== null) await rm(winnerTomb, { force: true });
    const successor = {
      pid: livePid(),
      host: HOST,
      at: new Date().toISOString(),
      token: "successor-after-cleanup",
    };
    await writeFile(lockPath, JSON.stringify(successor));
    releaseResolve();
    expect(await delayed).toBeNull();
    expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({
      token: "successor-after-cleanup",
    });
    expect(
      (await readdir(dir)).some((name) => name.startsWith("delayed-scan-election.lock.break.")),
    ).toBe(false);
  });

  it("a heartbeat visible before final validation vetoes the elected break", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "heartbeat-final-validation.lock");
    const at = "2026-01-01T00:00:00.000Z";
    const heartbeatAt = "2026-01-01T00:00:01.000Z";
    const observed = { pid: 424242, at, token: "dead-token", heartbeatAt };
    await writeFile(lockPath, JSON.stringify({ pid: observed.pid, at, token: observed.token, host: HOST }));
    const generation = createHash("sha256").update(observed.token).digest("hex");
    await writeFile(`${lockPath}.heartbeat.${generation}`, JSON.stringify({ pid: observed.pid, token: observed.token, at: heartbeatAt }));

    const renewedAt = "2026-01-01T00:00:02.000Z";
    const tomb = await claimLockBreak(lockPath, observed, {
      afterInvalidation: async () => {
        await writeFile(`${lockPath}.heartbeat.${generation}`, JSON.stringify({ pid: observed.pid, token: observed.token, at: renewedAt }));
      },
    });
    expect(tomb).toBeNull();
    expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({ token: observed.token });
  });

  it("unreadable claim evidence blocks the election fail-closed", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "unreadable-claim.lock");
    const at = new Date().toISOString();
    const observed = { pid: 424242, at, token: "dead-token" };
    await writeFile(lockPath, JSON.stringify({ ...observed, host: HOST }));
    const generation = createHash("sha256")
      .update(JSON.stringify({ pid: observed.pid, at, token: observed.token, heartbeatAt: null }))
      .digest("hex")
      .slice(0, 24);
    await mkdir(`${lockPath}.break.${generation}`, { recursive: true });
    // A file where a claim directory must be makes readdir fail with ENOTDIR.
    // That ambiguity cannot be treated as an empty election without risking a
    // double winner.
    await writeFile(`${lockPath}.break.${generation}/claim-000001`, "not a directory");

    expect(await claimLockBreak(lockPath, observed)).toBeNull();
    expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({ token: observed.token });
  });

  it("a parseable but invalid heartbeat timestamp falls back to acquisition age", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "invalid-heartbeat-date.lock");
    const token = "foreign-token";
    await writeFile(lockPath, JSON.stringify({ pid: 424242, host: "foreign-host", at: "2020-01-01T00:00:00.000Z", token }));
    const generation = createHash("sha256").update(token).digest("hex");
    await writeFile(`${lockPath}.heartbeat.${generation}`, JSON.stringify({ pid: 424242, token, at: "garbage" }));

    let entered = false;
    await withFlowLock(
      lockPath,
      { waitMs: 1_000, staleMs: 10 },
      async () => {
        entered = true;
      },
      io,
    );
    expect(entered).toBe(true);
  });

  it("a future heartbeat cannot extend a foreign holder beyond its acquisition age", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "future-heartbeat-date.lock");
    const token = "foreign-future-token";
    await writeFile(
      lockPath,
      JSON.stringify({
        pid: 424242,
        host: "foreign-host",
        at: "2020-01-01T00:00:00.000Z",
        token,
      }),
    );
    const generation = createHash("sha256").update(token).digest("hex");
    await writeFile(
      `${lockPath}.heartbeat.${generation}`,
      JSON.stringify({ pid: 424242, token, at: "2099-01-01T00:00:00.000Z" }),
    );

    let entered = false;
    await withFlowLock(
      lockPath,
      { waitMs: 1_000, staleMs: 10 },
      async () => {
        entered = true;
      },
      io,
    );
    expect(entered).toBe(true);
  });

  it("an abandoned foreign-host election ticket blocks recovery fail-closed", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "foreign-ticket.lock");
    const at = new Date().toISOString();
    const observed = { pid: 424242, at, token: "dead-token" };
    await writeFile(lockPath, JSON.stringify({ ...observed, host: HOST }));
    const generation = createHash("sha256")
      .update(JSON.stringify({ pid: observed.pid, at, token: observed.token, heartbeatAt: null }))
      .digest("hex")
      .slice(0, 24);
    const ownHost = createHash("sha256").update(HOST).digest("hex").slice(0, 16);
    const foreignHost = ownHost === "0000000000000000" ? "1111111111111111" : "0000000000000000";
    const claim = join(`${lockPath}.break.${generation}`, "claim-000001");
    await mkdir(claim, { recursive: true });
    await mkdir(join(claim, `ticket-424243-${foreignHost}-0000000000000000-1-11111111-1111-4111-8111-111111111111`));

    expect(await claimLockBreak(lockPath, observed)).toBeNull();
    expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({ token: observed.token });
  });

  it("lease ownership survives a heartbeat timestamp renewal with the same token", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "heartbeat-identity.lock");
    await withFlowLock(
      lockPath,
      { waitMs: 100, staleMs: 60_000 },
      async (lease) => {
        const held = JSON.parse(await readFile(lockPath, "utf8")) as Record<string, unknown>;
        await writeFile(lockPath, JSON.stringify({ ...held, at: new Date(Date.now() + 5_000).toISOString() }));
        await expect(lease.assertOwner()).resolves.toBeUndefined();
      },
      io,
    );
  });

  it("revalidates heartbeat freshness in the break generation", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "heartbeat-generation.lock");
    const at = new Date().toISOString();
    const token = "heartbeat-token";
    const observed = { pid: 424242, at, token, heartbeatAt: "2026-01-01T00:00:00.000Z" };
    const beatPath = `${lockPath}.heartbeat.${createHash("sha256").update(token).digest("hex")}`;
    await writeFile(lockPath, JSON.stringify({ pid: 424242, host: HOST, at, token }));
    await writeFile(beatPath, JSON.stringify({ pid: 424242, token, at: "2026-01-01T00:00:01.000Z" }));
    await expect(claimLockBreak(lockPath, observed)).resolves.toBeNull();
    expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({ token });

    await writeFile(beatPath, JSON.stringify({ pid: 424242, token, at: observed.heartbeatAt }));
    await expect(claimLockBreak(lockPath, observed)).resolves.not.toBeNull();
  });

  it("recovers an empty, partial, or parseable-invalid lock publication without manual deletion", async () => {
    for (const bytes of ["", '{"pid":', '{"pid":0,"at":""}', '{"pid":99999999,"at":""}']) {
      const dir = await lockDir();
      const lockPath = join(dir, "malformed-publication.lock");
      await writeFile(lockPath, bytes);
      let entered = false;
      await withFlowLock(
        lockPath,
        { waitMs: 500, staleMs: Number.POSITIVE_INFINITY },
        async () => {
          entered = true;
        },
        io,
      );
      expect(entered).toBe(true);
      const held = JSON.parse(await readFile(lockPath, "utf8")) as { token: string };
      expect(await readFile(lockReleasePath(lockPath, held.token), "utf8")).toContain(held.token);
    }
  });

  it("an infinite stale budget refuses to age-break a live holder", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "no-age-break.lock");
    const at = new Date(Date.now() - 3_600_000).toISOString();
    const payload = JSON.stringify({ pid: livePid(), host: HOST, at, token: "live-holder" });
    await writeFile(lockPath, payload);
    const clock = fakeClock(Date.now());
    await expect(
      withFlowLock(
        lockPath,
        { waitMs: 100, staleMs: Number.POSITIVE_INFINITY, now: clock.now, sleep: clock.sleep },
        async () => undefined,
        io,
      ),
    ).rejects.toBeInstanceOf(LockTimeoutError);
    expect(await readFile(lockPath, "utf8")).toBe(payload);
  });

  it("ordinary acquire-release recycling keeps completed election residue bounded", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "recycle-residue.lock");
    for (let cycle = 0; cycle < 12; cycle += 1) {
      await withFlowLock(
        lockPath,
        { waitMs: 500, staleMs: Number.POSITIVE_INFINITY },
        async () => undefined,
        io,
      );
    }
    const residue = (await readdir(dir)).filter((name) =>
      name.startsWith("recycle-residue.lock.break."),
    );
    expect(residue).toEqual([]);
    expect((await readdir(dir)).filter((name) => name.startsWith("recycle-residue.lock.released.")))
      .toHaveLength(1);
  });

  it("heartbeat renews freshness in a token-scoped sidecar without rewriting lock identity", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "heartbeat.lock");
    let initialAt = "";
    let renewedAt = "";
    let lockAt = "";
    await withFlowLock(
      lockPath,
      { waitMs: 100, staleMs: 60, heartbeatMs: 10 },
      async () => {
        const held = JSON.parse(await readFile(lockPath, "utf8")) as { at: string; token: string };
        lockAt = held.at;
        const heartbeatFile = heartbeatFileFor(lockPath, held.token);
        initialAt = await waitForHeartbeatAt(heartbeatFile, (at) => at !== "");
        renewedAt = await waitForHeartbeatAt(heartbeatFile, (at) => Date.parse(at) > Date.parse(initialAt));
        expect((JSON.parse(await readFile(lockPath, "utf8")) as { at: string }).at).toBe(lockAt);
      },
      io,
    );
    expect(initialAt).not.toBe("");
    expect(renewedAt).not.toBe(initialAt);
    expect(Date.parse(renewedAt)).toBeGreaterThan(Date.parse(initialAt));
  });

  it("a malformed heartbeat sidecar is replaced by the next live heartbeat", async () => {
    const dir = await lockDir();
    const lockPath = join(dir, "heartbeat-recovery.lock");
    await withFlowLock(
      lockPath,
      { waitMs: 100, staleMs: 60, heartbeatMs: 10 },
      async () => {
        const held = JSON.parse(await readFile(lockPath, "utf8")) as { token: string };
        const heartbeatFile = heartbeatFileFor(lockPath, held.token);
        await new Promise((resolve) => setTimeout(resolve, 20));
        await writeFile(heartbeatFile, "not-json");
        await new Promise((resolve) => setTimeout(resolve, 30));
        const recovered = JSON.parse(await readFile(heartbeatFile, "utf8")) as { token?: string; at?: string };
        expect(recovered.token).toBe(held.token);
        expect(Date.parse(recovered.at ?? "")).not.toBeNaN();
        expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({ token: held.token });
      },
      io,
    );
  });

});

describe("withFlowLock win32 break policy (RFC-0079 R11)", () => {
  // The operator-approved threat model fixes the win32 consult-lock
  // redesign: no /proc boot id exists and pid reuse is rapid, so an alive
  // pid is indeterminate — wedged live holder or reuse impostor — and an
  // indeterminate lock is NEVER broken. The dead-pid break still fires
  // (ESRCH is death regardless of reuse); everything else degrades to
  // bounded-wait-then-refusal, the fail-closed direction.

  it("never breaks an alive-pid stale-aged lock — bounded wait then refusal", async () => {
    setLockPlatformForTests("win32");
    const dir = await lockDir();
    const lockPath = join(dir, "test.lock");
    const start = Date.now();
    const agedAt = new Date(start - 10 * 60_000).toISOString();
    await writeFile(lockPath, JSON.stringify({ pid: livePid(), host: HOST, at: agedAt }));

    const clock = fakeClock(start);
    const stale: StaleCall[] = [];
    await expect(
      withFlowLock(
        lockPath,
        {
          waitMs: 500,
          staleMs: 5 * 60_000,
          onStale: (l) => stale.push(l as StaleCall),
          now: clock.now,
          sleep: clock.sleep,
        },
        async () => "held",
        io,
      ),
    ).rejects.toBeInstanceOf(LockTimeoutError);
    // No stale-age break on win32 even though the age far exceeds staleMs —
    // the alive pid makes the holder indeterminate and indeterminate is live.
    expect(stale).toHaveLength(0);
    // And the lock file still carries the original holder — never broken.
    const current = JSON.parse(await readFile(lockPath, "utf8")) as { pid: number; at: string };
    expect(current.pid).toBe(livePid());
    expect(current.at).toBe(agedAt);
  });

  it("POSIX contrast: the same aged live-pid lock IS broken as stale-age", async () => {
    setLockPlatformForTests("linux");
    const dir = await lockDir();
    const lockPath = join(dir, "test.lock");
    const start = Date.now();
    const agedAt = new Date(start - 10 * 60_000).toISOString();
    await writeFile(lockPath, JSON.stringify({ pid: livePid(), host: HOST, at: agedAt }));

    const clock = fakeClock(start);
    const stale: StaleCall[] = [];
    const result = await withFlowLock(
      lockPath,
      {
        waitMs: 60_000,
        staleMs: 5 * 60_000,
        onStale: (l) => stale.push(l as StaleCall),
        now: clock.now,
        sleep: clock.sleep,
      },
      async () => "held",
      io,
    );
    expect(result).toBe("held");
    expect(stale).toHaveLength(1);
    expect(stale[0]?.reason).toBe("stale-age");
  });

  it("still breaks a dead-pid lock without waiting on win32", async () => {
    setLockPlatformForTests("win32");
    const dir = await lockDir();
    const lockPath = join(dir, "test.lock");
    const at = new Date().toISOString();
    await writeFile(lockPath, JSON.stringify({ pid: deadPid(), host: HOST, at }));

    const stale: StaleCall[] = [];
    const clock = fakeClock();
    const result = await withFlowLock(
      lockPath,
      {
        waitMs: 60_000,
        staleMs: 3_600_000,
        onStale: (l) => stale.push(l as StaleCall),
        now: clock.now,
        sleep: clock.sleep,
      },
      async () => "held",
      io,
    );
    expect(result).toBe("held");
    expect(stale).toHaveLength(1);
    expect(stale[0]?.reason).toBe("dead-holder");
  });
});
