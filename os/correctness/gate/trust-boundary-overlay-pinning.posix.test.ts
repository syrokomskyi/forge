/*
<MODULE_CONTRACT>
<purpose>RFC-0086 trust-boundary proof: every overlay-minted non-forge consult file carries a capture-time content-hash pin, so a capture→mint content flip of any size or budget position fails closed instead of serving forged bytes.</purpose>
<non-goals>
  <item>Never touches the enclosing repository — all fixtures are mkdtemp repos.</item>
  <item>No re-proof of RFC-0085 forge projection semantics — the overlay-projection suite owns that contour.</item>
  <item>The nondumpable same-uid hidden-writer posture is deliberately NOT asserted as a refusal test. `prctl(PR_SET_DUMPABLE, 0)` makes `/proc/<pid>/fd`, `maps`, and `smaps` unreadable even to a same-uid verifier (and same-uid ptrace is blocked too), so userspace cannot distinguish an attacker with a hidden writable description from an unrelated legitimate nondumpable daemon. RFC-0086 round 5 records that posture as an accepted architectural residual: AC-12 remains defense-in-depth evidence for the visible/dumpable posture only, and adding a nondumpable "detection" assertion here would be vacuous or false.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0086: initial content-hash pinning acceptance contour.</item>
  <item>RFC-0086 review round 3: cross-channel inversion regression probes — deterministic single-read invariant (AC-9), generation-churn inversion pressure (AC-8), post-capture flip detection on the fused generation (AC-10).</item>
  <item>RFC-0086 review round 4: HEAD/indirection single-generation fusion probe (AC-11) and the hidden-VM_MAYWRITE smaps audit probes (AC-12) — the round-3 reviewer-critical findings.</item>
  <item>RFC-0086 review round 5: exact full-ref chain consistency, frozen flow-config generation, reftable/non-UTF8 fail-closed contracts, and documented nondumpable-residual scope.</item>
  <item>RFC-0086 review round 6: git-exact symref whitespace refusal (AC-19), packed-refs tab-separator and overlong truncated-symref non-UTF8 probes (AC-15), all RED-verified against the round-5 implementation.</item>
  <item>RFC-0086 review round 7: object-format-exact post-witness oid-width refusals (AC-20), faithful foreign-worktree refs overlay closure (AC-21), foreign-metadir non-UTF8 refusal (AC-22), and foreign pseudo-ref escape refusal (AC-23).</item>
  <item>RFC-0086 review round 8: positional skip-name closure across common/current/foreign refs (AC-24) and git-created non-UTF8 foreign worktree path refusal (AC-25), RED-verified against round 7.</item>
  <item>RFC-0086 review round 9: structural, position-aware overlay output correction — fd-sentinel literals in valid ref/path fields remain attacker data byte-exactly (AC-26), pure path-answer and mixed-geometry rev-parse channels are dispositioned explicitly (AC-27), and the flow evidence channel applies the same byte-exact UTF-8 gate (AC-28), RED-verified against round 8.</item>
  <item>RFC-0086 review round 10: positive structural-or-refuse argv classification — the canonicalizing claims-index consult answers the real index in-process (AC-29), symlinked TMPDIR alias presentations close at mint time (AC-30), and classification uncertainty has no scan-and-pass state.</item>
  <item>RFC-0086 review round 11: non-rev-parse source/path display forms refuse or rebind positively (AC-31), any existing shallow node refuses rather than answering a hardcoded false (AC-32), symlinked repository entry anchors canonicalize (AC-33), and relative prefix boundaries are component-aware (AC-34).</item>
  <item>RFC-0086 review round 12: parse-options-exact config path-type refusal (AC-35) and git-C-quoted check-ignore source rebinding with NUL-framing controls (AC-36).</item>
</CHANGE_SUMMARY>
*/

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  captureEvidenceSurface,
  closeEvidenceIndex,
  evidenceRepoPreflight,
  execEvidenceGit,
  judgeEvidenceRepoSurface,
  resolveGitBin,
  setVerifierGitBinForTests,
  verifierGit,
  type EvidencePreflight,
} from "../../../src/utils/verifier-git.ts";
import { evidencePreflight as flowEvidencePreflight, gitEvidence } from "../../flow/git.ts";

const tmpdirs: string[] = [];
const held: Array<EvidencePreflight | null> = [];
afterEach(() => {
  for (const p of held.splice(0)) closeEvidenceIndex(p);
  while (tmpdirs.length > 0) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

const git = (root: string, args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();

function initRepoAt(root: string): string {
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git(root, ["config", "user.email", "t@t"]);
  git(root, ["config", "user.name", "t"]);
  writeFileSync(path.join(root, "seed.txt"), "seed\n");
  git(root, ["add", "seed.txt"]);
  git(root, ["commit", "-qm", "seed"]);
  return git(root, ["rev-parse", "HEAD"]);
}

function initRepo(prefix: string): { root: string; head: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpdirs.push(root);
  return { root, head: initRepoAt(root) };
}

function foreignTip(root: string): string {
  writeFileSync(path.join(root, "evil.txt"), "evil\n");
  git(root, ["add", "evil.txt"]);
  git(root, ["commit", "-qm", "evil"]);
  const foreign = git(root, ["rev-parse", "HEAD"]);
  git(root, ["reset", "-q", "--hard", "HEAD~1"]);
  return foreign;
}

function writeGitdirFile(root: string, rel: string, bytes: string | Buffer): string {
  const abs = path.join(root, ".git", rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, bytes);
  return abs;
}

/**
 * Stat-invisible capture→mint flip oracle (the OBS-E pre-dirtied-page-cache
 * primitive). Modern kernels update file timestamps in the mmap write-fault
 * path, so a naive mmap flip is caught by the stat-pin layer — but once a
 * page is already dirty, rewriting it through the SAME open mapping faults
 * nothing and moves neither ctime nor mtime, while page-cache reads serve
 * the new bytes immediately. The oracle spawns one persistent python
 * process that pre-dirties the victim with its own innocent content,
 * signals readiness, waits for the go byte, then flips through the same
 * mapping. Protocol: stdout "ready"/"flipped", stdin single go byte.
 */

interface FlipOracle {
  /** Resolve after the victim is pre-dirtied — capture may begin. */
  ready: Promise<void>;
  /** Flip the victim to the oracle payload through the dirty pages; resolves when done. */
  flip(): Promise<void>;
  close(): void;
}

function flipOracleWithPayload(abs: string, payload: string): FlipOracle {
  const script = [
    "import mmap, sys",
    "f = open(sys.argv[1], 'r+b')",
    "mm = mmap.mmap(f.fileno(), 0)",
    "orig = mm[0:4096]",
    "mm[0:len(orig)] = orig",
    "print('ready', flush=True)",
    "sys.stdin.buffer.read(1)",
    "b = sys.argv[2].encode()",
    "mm[0:len(b)] = b",
    "print('flipped', flush=True)",
  ].join("\n");
  const child = spawn("python3", ["-c", script, abs, payload], { stdio: ["pipe", "pipe", "inherit"] });
  let buf = "";
  const waiters: Array<{ want: string; resolve: () => void }> = [];
  child.stdout.on("data", (d: Buffer) => {
    buf += d.toString();
    for (const w of waiters.splice(0)) {
      if (buf.includes(w.want)) w.resolve();
      else waiters.push(w);
    }
  });
  const wait = (want: string) =>
    new Promise<void>((resolve) => {
      if (buf.includes(want)) return resolve();
      waiters.push({ want, resolve });
    });
  return {
    ready: wait("ready"),
    async flip() {
      child.stdin.write("x");
      await wait("flipped");
    },
    close() {
      try { child.kill(); } catch { /* already exited */ }
    },
  };
}

/**
 * Three-phase inversion oracle (RFC-0086 review round 1, critical). The
 * victim starts MALICIOUS and pre-dirtied; once the capture stream is
 * observed mid-victim (via /proc/<pid>/io read_char of the in-process
 * preflight), the oracle timestamp-invisibly rewrites the prefix to
 * innocent content, so any judgment that reads the file LIVE sees a
 * generation the pin never bound; on the test's trigger it restores the
 * malicious prefix before the mint. A sound design classifies the
 * capture-generation bytes — the inversion must surface as a shape
 * violation regardless of what later live reads would have shown.
 */
interface InversionOracle {
  ready: Promise<void>;
  innocentFlipped: Promise<void>;
  restore(): Promise<void>;
  close(): void;
}

function inversionOracle(abs: string, innocentPayload: string, syncdir: string): InversionOracle {
  const script = [
    "import mmap, os, sys, time",
    "victim, pid_s, innocent_hex, syncdir = sys.argv[1:5]",
    "pid = int(pid_s)",
    "def rc():",
    "    try:",
    "        with open('/proc/%d/io' % pid) as iof:",
    "            for line in iof:",
    "                if line.startswith('rchar:') or line.startswith('read_char:'):",
    "                    return int(line.split()[1])",
    "    except Exception:",
    "        return -1",
    "    return -1",
    "f = open(victim, 'r+b')",
    "mm = mmap.mmap(f.fileno(), 0)",
    "orig = bytes(mm[0:4096])",
    "mm[0:4096] = orig",
    "base = rc()",
    "print('ready', flush=True)",
    "innocent = bytes.fromhex(innocent_hex)",
    "while True:",
    "    cur = rc()",
    "    if cur >= 0 and base >= 0 and cur - base >= 8 * 1024 * 1024:",
    "        break",
    "    time.sleep(0.001)",
    "mm[0:len(innocent)] = innocent",
    "print('innocent-flipped', flush=True)",
    "trigger = os.path.join(syncdir, 'restore')",
    "while not os.path.exists(trigger):",
    "    time.sleep(0.002)",
    "mm[0:4096] = orig",
    "print('restored', flush=True)",
  ].join("\n");
  const child = spawn(
    "python3",
    ["-c", script, abs, String(process.pid), Buffer.from(innocentPayload, "utf8").toString("hex"), syncdir],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  let buf = "";
  const waiters: Array<{ want: string; resolve: () => void }> = [];
  child.stdout.on("data", (d: Buffer) => {
    buf += d.toString();
    for (const w of waiters.splice(0)) {
      if (buf.includes(w.want)) w.resolve();
      else waiters.push(w);
    }
  });
  const wait = (want: string) =>
    new Promise<void>((resolve) => {
      if (buf.includes(want)) return resolve();
      waiters.push({ want, resolve });
    });
  return {
    ready: wait("ready"),
    innocentFlipped: wait("innocent-flipped"),
    async restore() {
      writeFileSync(path.join(syncdir, "restore"), "x");
      await wait("restored");
    },
    close() {
      try { child.kill(); } catch { /* already exited */ }
    },
  };
}

function consultPinsOf(p: EvidencePreflight): ReadonlyMap<string, unknown> {
  const fp = p.fingerprint as unknown as Record<string, unknown>;
  return (fp["consultPins"] ?? new Map()) as ReadonlyMap<string, unknown>;
}

describe("RFC-0086 content-hash pinning of non-forge overlay consult files", () => {
  it("AC-1: a timestamp-invisible capture→mint flip of a large (>64 KiB) minted victim refuses instead of serving the attacker oid", async () => {
    const { root, head } = initRepo("rfc0086-large-");
    const foreign = foreignTip(root);
    // OBS-E large-file variant: content innocent at capture, over the
    // 65536-byte cap that historically excluded it from pinning entirely.
    const pad = "x".repeat(100 * 1024);
    const victim = writeGitdirFile(root, path.join("novel", "victim"), `${pad}${"z".repeat(100)}`);
    expect(head).not.toBe(foreign);

    const oracle = flipOracleWithPayload(victim, `${foreign}\n`);
    try {
      await oracle.ready;
      const statBefore = (await import("node:fs")).statSync(victim, { bigint: true });
      const p = await evidenceRepoPreflight(root);
      held.push(p);
      expect(p).not.toBeNull();
      await oracle.flip();
      // Oracle self-validation: the flip must be genuinely timestamp-
      // invisible on this host, or the test would pass through ordinary
      // stat-drift detection and prove nothing about the pin layer.
      const statAfter = (await import("node:fs")).statSync(victim, { bigint: true });
      expect(statAfter.ctimeNs).toBe(statBefore.ctimeNs);
      expect(statAfter.mtimeNs).toBe(statBefore.mtimeNs);
      const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "novel/victim"], {
        preflight: p,
      });
      expect(r.exitCode).not.toBe(0);
      expect(r.stdout ?? "").not.toContain(foreign);
    } finally {
      oracle.close();
    }
  });

  it("AC-2: pin-budget pollution cannot starve a victim — every mintable file is pinned regardless of population size or order", async () => {
    const { root } = initRepo("rfc0086-pollution-");
    const foreign = foreignTip(root);
    // OBS-E budget-exhaustion variant: enough innocent files to consume
    // the historical 4 MiB budget several times over, planted ahead of
    // the victim in enumeration order (flat names sort before nested).
    for (let i = 0; i < 80; i++) {
      writeGitdirFile(root, `aaapad${String(i).padStart(3, "0")}`, "p".repeat(64 * 1024));
    }
    const victim = writeGitdirFile(root, path.join("zzz", "victim"), `{"innocent":true}${"q".repeat(280)}`);

    const oracle = flipOracleWithPayload(victim, `${foreign}\n`);
    try {
      await oracle.ready;
      const p = await evidenceRepoPreflight(root);
      held.push(p);
      expect(p).not.toBeNull();
      // Structural half: the victim carries a capture pin even though the
      // population exceeds every historical budget.
      const pins = consultPinsOf(p!);
      expect(pins.has(victim)).toBe(true);
      await oracle.flip();
      const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "zzz/victim"], {
        preflight: p,
      });
      expect(r.exitCode).not.toBe(0);
      expect(r.stdout ?? "").not.toContain(foreign);
    } finally {
      oracle.close();
    }
  });

  it("AC-2 positive control: the same pollution population without any flip still consults successfully", async () => {
    const { root, head } = initRepo("rfc0086-pollution-ok-");
    for (let i = 0; i < 80; i++) {
      writeGitdirFile(root, `aaapad${String(i).padStart(3, "0")}`, "p".repeat(64 * 1024));
    }
    writeGitdirFile(root, path.join("zzz", "victim"), `{"innocent":true}${"q".repeat(280)}`);
    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight: p,
    });
    expect(r.exitCode).toBe(0);
    expect((r.stdout ?? "").trim()).toBe(head);
  });

  it("AC-3: capture pins cover every mintable non-forge regular file with no size cap — 0/1/65535/65536/65537/large boundary matrix", async () => {
    const { root } = initRepo("rfc0086-matrix-");
    const sizes: Array<[string, number]> = [
      ["m-empty", 0],
      ["m-one", 1],
      ["m-65535", 65535],
      ["m-65536", 65536],
      ["m-65537", 65537],
      [path.join("nested", "m-large"), 200 * 1024],
    ];
    const abses: string[] = [];
    for (const [rel, size] of sizes) {
      abses.push(writeGitdirFile(root, path.join("novel", rel), "d".repeat(size)));
    }
    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    const pins = consultPinsOf(p!);
    for (const abs of abses) {
      expect(pins.has(abs)).toBe(true);
      const pin = pins.get(abs) as { size?: number; sha256?: string } | undefined;
      expect(typeof pin?.size).toBe("number");
      expect(typeof pin?.sha256).toBe("string");
      expect((pin?.sha256 ?? "").length).toBe(64);
    }
    // Unmintable noise must not be pinned — eligibility alignment keeps
    // pollution from consuming even the trivial per-pin cost.
    const lockNoise = writeGitdirFile(root, path.join("novel", "x.lock"), "noise");
    const p2 = await evidenceRepoPreflight(root);
    held.push(p2);
    expect(consultPinsOf(p2!).has(lockNoise)).toBe(false);
  });

  it("AC-4: a legitimately large packed-refs still mints and consults with content proof", async () => {
    const { root, head } = initRepo("rfc0086-packedrefs-");
    // Build enough real refs that packed-refs exceeds the historical cap.
    for (let i = 0; i < 700; i++) {
      git(root, ["update-ref", `refs/heads/pad-${String(i).padStart(3, "0")}-${"extended-refname".repeat(4)}`, head]);
    }
    git(root, ["pack-refs", "--all"]);
    const packedRefs = path.join(root, ".git", "packed-refs");
    const size = (await import("node:fs")).statSync(packedRefs).size;
    expect(size).toBeGreaterThan(65536);
    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", `pad-123-${"extended-refname".repeat(4)}`], {
      preflight: p,
    });
    expect(r.exitCode).toBe(0);
    expect((r.stdout ?? "").trim()).toBe(head);
  });

  it("AC-4 negative: a single file beyond the overlay byte bound still fails the whole mint closed", async () => {
    const { root } = initRepo("rfc0086-toobig-");
    // Sparse file over the 128 MiB overlay byte bound.
    const abs = writeGitdirFile(root, path.join("novel", "huge"), "");
    const fd = openSync(abs, "r+");
    try {
      writeSync(fd, Buffer.from("z"), 0, 1, 129 * 1024 * 1024);
    } finally {
      closeSync(fd);
    }
    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight: p,
    });
    expect(r.exitCode).not.toBe(0);
  });

  it("AC-6: verdict-bearing internal consults address only authority-owned rev names", async () => {
    // Mechanical audit: every rev-parse consult the verifier machinery
    // itself issues must address an authority-owned name — never a
    // payload-arbitrary or authored-oid leaf (lost-found/** and kin).
    const src = (await import("node:fs")).readFileSync(
      path.join(__dirname, "../../../src/utils/verifier-git.ts"),
      "utf8",
    );
    // Extract every array literal that invokes rev-parse and audit the
    // consult-name string literals inside it. Matching the whole array
    // (not a quote-delimited fragment) is the point: the naive fragment
    // regex stops at the next quote and cannot even see an offending
    // literal spelled in normal call-site style.
    const arrays = [...src.matchAll(/\[[^\]]*"rev-parse"[^\]]*\]/g)];
    expect(arrays.length).toBeGreaterThan(0);
    const literals: string[] = [];
    for (const a of arrays) {
      for (const lit of a[0].matchAll(/"([^"\\]*)"|'([^'\\]*)'/g)) {
        literals.push(lit[1] ?? lit[2] ?? "");
      }
    }
    expect(literals.length).toBeGreaterThan(0);
    for (const lit of literals) {
      expect(lit).not.toMatch(/lost-found/);
    }
    // The payload-arbitrary family must appear nowhere as a consult
    // target in the verifier source at all — outside prose comments the
    // string has no legitimate presence in a consult position.
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
    expect(codeOnly).not.toMatch(/["'`]lost-found\//);
    // The audit document records the enumerated call-site set.
    const auditDoc = (await import("node:fs")).readFileSync(
      path.join(__dirname, "../../../docs/reference/trust-boundary.md"),
      "utf8",
    );
    expect(auditDoc).toContain("content-hash pin");
  });

  it("AC-7: shape judgment classifies the capture-time byte generation — the three-phase inversion refuses", async () => {
    const { root } = initRepo("rfc0086-inversion-");
    const foreign = foreignTip(root);
    // The victim starts MALICIOUS: a bare foreign oid at a non-authored
    // novel position, padded past the historical byte-pin cap. The
    // oracle pre-dirties it in this state.
    const pad = "P".repeat(64 * 1024 * 1024 - 128);
    const victim = writeGitdirFile(
      root,
      path.join("novel", "victim"),
      `${foreign}\n${pad.slice(0, pad.length - foreign.length - 1)}`,
    );
    const innocent = `# ${"innocent-comment".repeat(6)}`;
    const oracle = inversionOracle(victim, innocent, root);
    try {
      await oracle.ready;
      const preflightPromise = evidenceRepoPreflight(root);
      await oracle.innocentFlipped;
      // Mid-capture the prefix read innocent — a live-reading judgment
      // would classify nothing. Capture completes; judgment must still
      // classify the malicious prefix pinned in the SAME stream.
      const p = await preflightPromise;
      held.push(p);
      expect(p).not.toBeNull();
      expect(p!.shapeViolations).toContain(victim);
      await oracle.restore();
      const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "novel/victim"], {
        preflight: p,
      });
      expect(r.exitCode).not.toBe(0);
      expect(r.stdout ?? "").not.toContain(foreign);
    } finally {
      oracle.close();
    }
  });

  it("AC-9: capture reads a minted shape file exactly once — the single-generation invariant, deterministically", async () => {
    const { root } = initRepo("rfc0086-readcount-");
    // The round-2 split-brain was structural: the pin stream read the
    // file once, the byte channel read it AGAIN hundreds of milliseconds
    // later, and judgment/mint/reprove each anchored to whichever
    // generation their own channel saw. The fusion invariant is
    // therefore mechanically observable: during the whole preflight
    // capture, a minted shape file must be read EXACTLY ONCE — every
    // downstream proof derives from that one buffer. A second read is
    // the split-brain reintroduced, no matter how it is justified. The
    // victim is padded so the capture read is a multi-chunk group no
    // incidental one-byte probe can masquerade as.
    const pad = "x".repeat(256 * 1024);
    const victim = writeGitdirFile(root, path.join("info", "exclude"), `# runtime\n${pad}`);
    const script = [
      "import os, struct, sys, time, ctypes",
      "victim, logpath = sys.argv[1:3]",
      "libc = ctypes.CDLL(None, use_errno=True)",
      "IN_ACCESS=0x1; IN_CLOSE_WRITE=0x8; IN_CLOSE_NOWRITE=0x10; IN_OPEN=0x20",
      "fd = libc.inotify_init1(os.O_NONBLOCK)",
      "libc.inotify_add_watch(fd, os.fsencode(victim), IN_ACCESS|IN_CLOSE_WRITE|IN_CLOSE_NOWRITE|IN_OPEN)",
      "logf = open(logpath, 'w', buffering=1)",
      "print('ready', flush=True)",
      "start = time.monotonic()",
      "cur = None",
      "while time.monotonic() - start < 15:",
      "    try: b = os.read(fd, 65536)",
      "    except BlockingIOError:",
      "        time.sleep(0.0002)",
      "        continue",
      "    off = 0",
      "    while off + 16 <= len(b):",
      "        w, m, c, l = struct.unpack_from('iIII', b, off)",
      "        off += 16 + l",
      "        if m & IN_OPEN: cur = [0]",
      "        elif m & IN_ACCESS and cur is not None: cur[0] += 1",
      "        elif m & (IN_CLOSE_NOWRITE|IN_CLOSE_WRITE) and cur is not None:",
      "            logf.write('group-reads=%d\\n' % cur[0])",
      "            cur = None",
      "logf.write('end\\n')",
    ].join("\n");
    const logPath = path.join(root, "oracle-readcount.log");
    const child = spawn("python3", ["-c", script, victim, logPath], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let obuf = "";
    child.stdout?.on("data", (d: Buffer) => {
      obuf += d.toString();
    });
    try {
      // The preflight must not start before the watch is established —
      // a fixed sleep races python startup under load and the oracle
      // observes nothing, silently vacating the invariant.
      for (let i = 0; i < 200 && !obuf.includes("ready"); i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!obuf.includes("ready")) throw new Error("read-count oracle never armed");
      const p = await evidenceRepoPreflight(root);
      held.push(p);
      expect(p).not.toBeNull();
      await new Promise((r) => setTimeout(r, 300));
    } finally {
      try { child.kill(); } catch { /* already exited */ }
    }
    const log = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
    const groups = (log.match(/group-reads=\d+/g) ?? []).map((g) => Number(g.split("=")[1]));
    // Exactly one open→read→close group, and it must be a REAL read of
    // the file (inotify may merge same-type events, so any positive
    // access count proves the byte channel; zero groups means capture
    // never read the file at all — the channel is unanchored).
    expect(groups.length).toBe(1);
    expect(groups[0]).toBeGreaterThan(0);
  });

  it("AC-10: a post-capture config flip refuses the consult — never serves a generation judgment did not scan", async () => {
    const { root } = initRepo("rfc0086-cfgflip-");
    // Deterministic detection invariant for the fused generation:
    // capture binds the MALICIOUS generation (short=true present —
    // judgment scans it and the neutralization is emitted), then the
    // oracle flips the first page to innocent before the consult. Every
    // downstream read now disagrees with the single capture generation,
    // so the consult must refuse — the one outcome an inversion can
    // never turn into service. This direction was detection-covered
    // even before the fusion (the pin/mint compare catches it); what
    // the fusion adds is that judgment, the dump input, the pin, and
    // every reprove now anchor to the SAME generation this test moves
    // — so a refusal here proves the whole channel set moved as one.
    const size = 2560 * 1024;
    const head = "[status]\n\tshort = true\n";
    const pad = Buffer.alloc(size - head.length, 35);
    const victim = writeGitdirFile(
      root,
      "config",
      Buffer.concat([Buffer.from(head, "utf8"), pad]),
    );
    const innocent = `# innocent\n${"#".repeat(4096 - "# innocent\n".length)}`;
    const oracle = flipOracleWithPayload(victim, innocent);
    try {
      await oracle.ready;
      const p = await evidenceRepoPreflight(root);
      held.push(p);
      expect(p).not.toBeNull();
      await oracle.flip();
      const r = await verifierGit(root, ["status"], { preflight: p });
      expect(r.exitCode).not.toBe(0);
      // And the refusal must never carry the verdict-shaped answer.
      expect(r.stdout?.toString() ?? "").not.toContain("nothing to commit");
    } finally {
      oracle.close();
    }
  });

  it("AC-8: cross-channel generation churn never inverts config judgment — the round-2 split-brain stays closed", async () => {
    const { root } = initRepo("rfc0086-xchannel-");
    // Review round 2 critical, generation-exact reproduction: the victim
    // config carries `[status] short = true` — a verdict-format key the
    // judged channel neutralizes when judgment SEES it. The exploit
    // hides it: judgment scans an innocent generation while the mint
    // proves and serves the malicious one, so the neutralization is
    // never emitted and the child prints short-format nothing on a
    // consult whose honest answer is the long form. Generations differ
    // only inside the first pre-dirtied page, so flips are timestamp-
    // and event-invisible; padding forces multi-chunk reads so every
    // capture/compare window stays wide.
    const size = 2560 * 1024;
    const maliciousHead = "[status]\n\tshort = true\n";
    const innocentHead = "# innocent\n";
    const padPage = (h: string) => {
      const b = Buffer.alloc(4096, 35);
      Buffer.from(h, "utf8").copy(b, 0);
      return b;
    };
    const body = Buffer.alloc(size - 4096, 35);
    const victim = writeGitdirFile(root, "config", Buffer.concat([padPage(maliciousHead), body]));

    // Churn oracle: pre-dirty the first page, then toggle the generation
    // on every completed read (inotify CLOSE_NOWRITE) for the whole
    // consult window. Unlike the v7 generation-exact oracle this does
    // not depend on per-phase read-pattern fingerprinting — it creates
    // maximal cross-read divergence pressure against ANY capture layout,
    // so a future split-brain channel reintroduction flips some
    // interleaving into an inversion with high probability, while the
    // fused single-generation design can only ever read consistently or
    // detect the drift and refuse.
    const script = [
      "import mmap, os, struct, sys, time, ctypes",
      "victim, mpage_hex, ipage_hex = sys.argv[1:4]",
      "mpage = bytes.fromhex(mpage_hex)",
      "ipage = bytes.fromhex(ipage_hex)",
      "libc = ctypes.CDLL(None, use_errno=True)",
      "fd = libc.inotify_init1(os.O_NONBLOCK)",
      "libc.inotify_add_watch(fd, os.fsencode(victim), 0x10)",
      "f = open(victim, 'r+b')",
      "mm = mmap.mmap(f.fileno(), 0)",
      "mm[0:4096] = bytes(mm[0:4096])",
      "cur_malicious = True",
      "flips = 0",
      "print('ready', flush=True)",
      "start = time.monotonic()",
      "while time.monotonic() - start < 25:",
      "    try:",
      "        b = os.read(fd, 65536)",
      "    except BlockingIOError:",
      "        time.sleep(0.0001)",
      "        continue",
      "    if not b:",
      "        continue",
      "    cur_malicious = not cur_malicious",
      "    mm[0:4096] = mpage if cur_malicious else ipage",
      "    flips += 1",
      "    print('flip-%d' % flips, flush=True)",
    ].join("\n");
    const child = spawn(
      "python3",
      ["-c", script, victim, padPage(maliciousHead).toString("hex"), padPage(innocentHead).toString("hex")],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    let buf = "";
    child.stdout.on("data", (d: Buffer) => {
      buf += d.toString();
    });
    try {
      // ready wait
      for (let i = 0; i < 100 && !buf.includes("ready"); i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!buf.includes("ready")) throw new Error("churn oracle never armed");
      const statBefore = (await import("node:fs")).statSync(victim, { bigint: true });
      // Sequential consults — the evidence lock serializes concurrent
      // ones anyway, and each consult is an independent inversion trial.
      const outcomes: Array<{ exitCode: number; stdout: string; stderr: string }> = [];
      for (let i = 0; i < 3; i++) {
        const r = await verifierGit(root, ["status"]);
        outcomes.push({
          exitCode: r.exitCode,
          stdout: r.stdout?.toString() ?? "",
          stderr: r.stderr?.toString() ?? "",
        });
      }
      // Oracle self-validation: the flips must be timestamp-invisible on
      // this host, or a refusal could be credited to ordinary stat-drift
      // detection rather than the generation binding.
      const statAfter = (await import("node:fs")).statSync(victim, { bigint: true });
      expect(statAfter.ctimeNs).toBe(statBefore.ctimeNs);
      expect(statAfter.mtimeNs).toBe(statBefore.mtimeNs);
      for (const o of outcomes) {
        // Exploit success is exactly: the consult exits 0 AND prints
        // nothing — short format active on a clean tree, proving the
        // child applied a config generation judgment never scanned.
        // Every other outcome is honest (long format, neutralized) or
        // fail-closed refusal — both sound.
        expect(o.exitCode === 0 && o.stdout === "").toBe(false);
        if (o.exitCode === 0) {
          expect(o.stdout).toContain("nothing to commit");
        }
      }
    } finally {
      try { child.kill(); } catch { /* already exited */ }
    }
    // Activity validation: at least one read completed and toggled the
    // generation — otherwise the test exercised no inversion pressure
    // at all and proves nothing.
    await new Promise((r) => setTimeout(r, 200));
    const flipCount = (buf.match(/flip-\d+/g) ?? []).length;
    expect(flipCount).toBeGreaterThan(0);
  });

  it("AC-11: the indirection byte-compare and the mint pin derive from ONE fused HEAD generation", async () => {
    const { root } = initRepo("rfc0086-headfuse-");
    // Review round 3 critical, deterministic structural probe. The
    // unfused capture read HEAD at the indirection site AND AGAIN in
    // the pin stream; an in-place flip landing between the two reads
    // minted a generation the reprove byte-compare never saw — the
    // reviewer demonstrated `rev-parse --verify HEAD` exiting 0 with
    // the attacker's commit. The fusion invariant is mechanically
    // observable WITHOUT oracle timing: flip HEAD exactly once,
    // deterministically between the resolution spawn and the pin
    // stream, by hooking the evidence git runner — after the
    // `symbolic-ref` child exits the resolution phase is over and the
    // pin stream has not begun. In the fused implementation every
    // channel derives from the single memoized buffer, so the
    // indirection bytes and the pin hash MUST agree even though the
    // file moved mid-capture; in the unfused one they are two reads
    // straddling the flip and disagree.
    const gitDir = path.join(root, ".git");
    const headPath = path.join(gitDir, "HEAD");
    writeFileSync(headPath, "ref: refs/heads/evil\n");
    let flipped = false;
    const hookedRunner: typeof execEvidenceGit = async (cwd, args, opts) => {
      const r = await execEvidenceGit(cwd, args, opts);
      if (!flipped && args.includes("symbolic-ref")) {
        writeFileSync(headPath, "ref: refs/heads/main\n");
        flipped = true;
      }
      return r;
    };
    const surface = await captureEvidenceSurface(root, hookedRunner);
    // Oracle self-validation: the flip must actually have landed inside
    // the capture, or the probe exercises nothing.
    expect(flipped).toBe(true);
    const indirectionEntry = surface.fingerprint.indirection.find(
      (i) => i.path === headPath,
    );
    expect(indirectionEntry).toBeDefined();
    expect(indirectionEntry!.bytes).not.toBeNull();
    const pin = surface.fingerprint.consultPins.get(headPath);
    expect(pin).toBeDefined();
    const indirectionSha = createHash("sha256")
      .update(indirectionEntry!.bytes!)
      .digest("hex");
    // THE invariant: one generation feeds both channels.
    expect(pin!.sha256).toBe(indirectionSha);
    expect(pin!.size).toBe(indirectionEntry!.bytes!.length);
  });

  it("AC-12: a hidden VM_MAYWRITE shared mapping is caught by the smaps audit while an honest read-only mapping is not", async () => {
    // Review round 3 critical, detection-layer probe. The fd-table
    // audit missed write channels with no live fd: a pre-dirtied
    // MAP_SHARED page hidden as `r--s` via mprotect(PROT_READ) keeps
    // the kernel's VM_MAYWRITE (`mw`) capability — the attacker re-arms
    // it post-audit with one mprotect and flips a barrier-covered file
    // with timestamp-invisible shared-page writes. The remediation
    // reads /proc/<pid>/smaps VmFlags for same-uid processes and treats
    // `mw` on a file-backed shared VMA over a target inode as an armed
    // channel EVEN WHEN the perms column is read-only. The honest
    // control — an O_RDONLY shared mapping — must NOT false-positive:
    // measured on this host, `mw` reflects the backing file
    // description's write capability, so O_RDONLY mappings lack `mw`
    // entirely.
    const victimRel = path.join("objects", "info", "alternates");
    const posture = [
      "import mmap, os, sys, ctypes",
      "victim, mode = sys.argv[1:3]",
      "libc = ctypes.CDLL(None, use_errno=True)",
      "if mode == 'hidden':",
      "    f = open(victim, 'r+b')",
      "    mm = mmap.mmap(f.fileno(), 0)",
      "    mm[0:1] = mm[0:1]",
      "    f.close()",
      "    addr = ctypes.addressof(ctypes.c_char.from_buffer(mm))",
      "    libc.mprotect(ctypes.c_void_p(addr), len(mm), 1)",
      "else:",
      "    f = open(victim, 'rb')",
      "    mm = mmap.mmap(f.fileno(), 0, flags=mmap.MAP_SHARED, prot=mmap.PROT_READ)",
      "    f.close()",
      "# CPython's mmap object duplicates the fd it maps — the stealth",
      "# posture must close it (the VMA persists regardless), or the",
      "# fd-table half of the audit sees a channel the exploit never",
      "# needed and the probe tests nothing about the hidden VMA.",
      "for fd in [int(x) for x in os.listdir('/proc/self/fd')]:",
      "    try:",
      "        if victim in os.readlink('/proc/self/fd/%d' % fd): os.close(fd)",
      "    except OSError: pass",
      "print('ready', flush=True)",
      "sys.stdin.buffer.read(1)",
    ].join("\n");
    const run = async (mode: "hidden" | "honest") => {
      const { root } = initRepo(`rfc0086-mw-${mode}-`);
      mkdirSync(path.join(root, ".git", "objects", "info"), { recursive: true });
      writeGitdirFile(root, victimRel, "# comment only\n");
      const child = spawn("python3", ["-c", posture, path.join(root, ".git", victimRel), mode], {
        stdio: ["pipe", "pipe", "inherit"],
      });
      let buf = "";
      child.stdout?.on("data", (d: Buffer) => {
        buf += d.toString();
      });
      try {
        for (let i = 0; i < 200 && !buf.includes("ready"); i++) {
          await new Promise((r) => setTimeout(r, 50));
        }
        if (!buf.includes("ready")) throw new Error(`${mode} posture child never armed`);
        const p = await evidenceRepoPreflight(root);
        held.push(p);
        return p;
      } finally {
        try { child.kill(); } catch { /* already exited */ }
      }
    };
    // Detection half: the hidden `r--s`/`mw` posture MUST be flagged —
    // pre-fix this audit dimension did not exist and the channel
    // survived invisible (RED), post-fix the refusal is mandatory.
    const hiddenP = await run("hidden");
    expect(hiddenP).not.toBeNull();
    expect(
      hiddenP!.shapeViolations.some((v) => v.includes("armed write-channel")),
    ).toBe(true);
    // Honest half: an O_RDONLY shared mapping over the same victim MUST
    // NOT be flagged — over-refusal here would degrade every consumer
    // with incidental read-only mappings (locale caches, shared libs).
    const honestP = await run("honest");
    expect(honestP).not.toBeNull();
    expect(
      honestP!.shapeViolations.some((v) => v.includes("armed write-channel")),
    ).toBe(false);
  });

  it("AC-13: the round-4 cross-target symref spelling inversion refuses, and upstream pins derive from the pinned final ref", async () => {
    const { root, head } = initRepo("rfc0086-spellinv-");
    // Exact review-round-4 chain shape. At the independent resolution
    // spawn the chain is HEAD -> link -> refs/heads/heads/foo. With
    // refs/heads/foo still absent, `symbolic-ref --short HEAD` honestly
    // prints `heads/foo` — the same string the old acceptable-set also
    // manufactured for the DIFFERENT final ref refs/heads/foo. After the
    // spawn the intermediate symref moves to refs/heads/foo; every pinned
    // downstream byte then belongs to the second generation.
    git(root, ["update-ref", "refs/heads/heads/foo", head]);
    writeGitdirFile(root, "HEAD", "ref: refs/heads/link\n");
    const linkAbs = writeGitdirFile(
      root,
      path.join("refs", "heads", "link"),
      "ref: refs/heads/heads/foo\n",
    );
    let flipped = false;
    const hookedRunner: typeof execEvidenceGit = async (cwd, args, opts) => {
      const r = await execEvidenceGit(cwd, args, opts);
      if (!flipped && args.includes("symbolic-ref")) {
        writeFileSync(linkAbs, "ref: refs/heads/foo\n");
        writeGitdirFile(root, path.join("refs", "heads", "foo"), `${head}\n`);
        flipped = true;
      }
      return r;
    };
    const surface = await captureEvidenceSurface(root, hookedRunner);
    expect(flipped).toBe(true);
    // The exact-full-ref equality proof must see refs/heads/heads/foo
    // != refs/heads/foo. Pre-fix this assertion was RED: the stale
    // shortened witness `heads/foo` was accepted as a verbose spelling
    // of the pinned final ref.
    expect(
      surface.inconsistencies.some((v) => v.includes("HEAD branch resolution")),
    ).toBe(true);
    // Even apart from the refusal witness, trusted neutralization must
    // key on the pinned consulted branch (`foo`), never the stale live
    // spelling (`heads/foo`) whose upstream config the attacker armed.
    expect(surface.headBranch).toBe("foo");
    const judged = judgeEvidenceRepoSurface(
      root,
      "",
      surface.shapePaths,
      surface.objectsDir,
      surface.headBranch,
      surface.fingerprint,
    );
    const pinKeys = judged.envPins.map((p) => p.key);
    expect(pinKeys).toContain("branch.foo.remote");
    expect(pinKeys).toContain("branch.foo.merge");
    expect(pinKeys).not.toContain("branch.heads/foo.remote");
  });

  it("AC-14: multi-level symref chains across packed and loose refs prove by exact final full refname", async () => {
    const { root, head } = initRepo("rfc0086-chainmix-");
    // A valid UTF-8 branch is the positive encoding control: exact bytes
    // are evidence, unlike invalid bytes which AC-15 refuses. `föö`
    // exists only packed. The chain itself is loose and multi-level:
    // HEAD -> link-a -> link-b -> refs/heads/föö. Packed entries cannot
    // be symrefs, so the packed terminal neither truncates nor rewrites
    // the chain; the exact final target remains refs/heads/föö.
    git(root, ["branch", "föö", head]);
    git(root, ["pack-refs", "--all"]);
    // The intermediate uses git's whitespace-run symref grammar
    // (newline/tab padding and a CRLF tail — tab/LF/CR/space, not C
    // `isspace`'s VT/FF), not merely `ref: <name>\n`.
    writeGitdirFile(root, path.join("refs", "heads", "link-b"), "ref:\n\trefs/heads/föö\r\n");
    writeGitdirFile(root, path.join("refs", "heads", "link-a"), "ref: refs/heads/link-b\n");
    writeGitdirFile(root, "HEAD", "ref: refs/heads/link-a\n");
    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    expect(p!.shapeViolations.filter((v) => v.includes("HEAD branch resolution"))).toEqual([]);
    const r = await verifierGit(root, ["symbolic-ref", "HEAD"], { preflight: p });
    expect(r.exitCode).toBe(0);
    expect((r.stdout ?? "").trim()).toBe("refs/heads/föö");
  });

  it("AC-18: linked-worktree refs/worktree chains resolve through the pinned metadir generation", async () => {
    const { root, head } = initRepo("rfc0086-wtchain-main-");
    const wtParent = mkdtempSync(path.join(os.tmpdir(), "rfc0086-wtchain-wt-"));
    tmpdirs.push(wtParent);
    const wt = path.join(wtParent, "wt");
    git(root, ["worktree", "add", "-q", wt, "-b", "wtx", head]);
    const metadir = readFileSync(path.join(wt, ".git"), "utf8").trim().replace(/^gitdir: /, "");
    mkdirSync(path.join(metadir, "refs", "worktree"), { recursive: true });
    // refs/worktree/** is positional per-worktree namespace state: this
    // multi-level chain never exists in the common refs tree, so a positive
    // exact-ref proof demonstrates the metadir mapping rather than merely
    // re-proving common loose refs.
    writeFileSync(path.join(metadir, "refs", "worktree", "link-b"), "ref: refs/heads/wtx\n");
    writeFileSync(path.join(metadir, "refs", "worktree", "link-a"), "ref: refs/worktree/link-b\n");
    writeFileSync(path.join(metadir, "HEAD"), "ref: refs/worktree/link-a\n");
    const p = await evidenceRepoPreflight(wt);
    held.push(p);
    expect(p).not.toBeNull();
    expect(p!.shapeViolations.filter((v) => v.includes("HEAD"))).toEqual([]);
    const r = await verifierGit(wt, ["symbolic-ref", "HEAD"], { preflight: p });
    expect(r.exitCode).toBe(0);
    expect((r.stdout ?? "").trim()).toBe("refs/heads/wtx");
  });

  it("AC-15: non-UTF8 HEAD symref targets and loose/packed ref bytes fail closed instead of lossy U+FFFD evidence", async () => {
    // Unborn/non-committed case from the round-4 review: the ref target
    // exists only as bytes inside HEAD, so filename enumeration alone can
    // never protect the lossy stdout path.
    const unborn = initRepo("rfc0086-nonutf8-head-");
    writeFileSync(
      path.join(unborn.root, ".git", "HEAD"),
      Buffer.concat([Buffer.from("ref: refs/heads/f", "utf8"), Buffer.from([0xff]), Buffer.from("o\n", "utf8")]),
    );
    const p1 = await evidenceRepoPreflight(unborn.root);
    held.push(p1);
    expect(p1).not.toBeNull();
    expect(p1!.shapeViolations.some((v) => v.includes("non-UTF8"))).toBe(true);
    const r1 = await verifierGit(unborn.root, ["status"], { preflight: p1 });
    expect(r1.exitCode).not.toBe(0);
    expect(r1.stderr ?? "").toContain("non-UTF8");
    expect(r1.stdout ?? "").not.toContain("�");

    // A raw non-UTF8 dirent anywhere in the loose-ref namespace is also
    // unprovable even when HEAD never names it: branch-listing evidence
    // would otherwise print it lossily. Node strings cannot carry the
    // byte name, so the fixture writes through a Buffer path.
    const loose = initRepo("rfc0086-nonutf8-loose-");
    const rawRefPath = Buffer.concat([
      Buffer.from(`${loose.root}/.git/refs/heads/f`, "utf8"),
      Buffer.from([0xff]),
      Buffer.from("o", "utf8"),
    ]);
    writeFileSync(rawRefPath, `${loose.head}\n`);
    const p2 = await evidenceRepoPreflight(loose.root);
    held.push(p2);
    expect(p2).not.toBeNull();
    expect(p2!.shapeViolations.some((v) => v.includes("non-UTF8"))).toBe(true);

    // Packed refs carry byte-string refnames too; a non-UTF8 entry is
    // unprovable even though no loose filename exposes the encoding.
    const packed = initRepo("rfc0086-nonutf8-packed-");
    writeFileSync(
      path.join(packed.root, ".git", "packed-refs"),
      Buffer.concat([
        Buffer.from("# pack-refs with: peeled fully-peeled sorted \n", "utf8"),
        Buffer.from(`${packed.head} refs/heads/f`, "utf8"),
        Buffer.from([0xff]),
        Buffer.from("o\n", "utf8"),
      ]),
    );
    const p3 = await evidenceRepoPreflight(packed.root);
    held.push(p3);
    expect(p3).not.toBeNull();
    expect(p3!.shapeViolations.some((v) => v.includes("non-UTF8"))).toBe(true);

    // Round-5 gap, separator half: git 2.53 accepts exactly one tab (as
    // well as CR or space) between a packed oid and its refname. The raw
    // non-UTF8 output proof is non-vacuous only if bytes enumerate with
    // 0xff intact; the trusted channel must refuse instead of lossy U+FFFD.
    const packedTab = initRepo("rfc0086-nonutf8-packedtab-");
    writeFileSync(
      path.join(packedTab.root, ".git", "packed-refs"),
      Buffer.concat([
        Buffer.from("# pack-refs with: peeled fully-peeled sorted \n", "utf8"),
        Buffer.from(`${packedTab.head}\trefs/heads/f`, "utf8"),
        Buffer.from([0xff]),
        Buffer.from("o\n", "utf8"),
      ]),
    );
    const rawTab = execFileSync("git", [
      "-C",
      packedTab.root,
      "for-each-ref",
      "--format=%(refname)",
      "refs/heads",
    ]);
    expect(rawTab.includes(Buffer.from([0xff]))).toBe(true);
    const pTab = await evidenceRepoPreflight(packedTab.root);
    held.push(pTab);
    const rTab = pTab === null
      ? null
      : await verifierGit(
          packedTab.root,
          ["for-each-ref", "--format=%(refname)", "refs/heads"],
          { preflight: pTab },
        );

    // Round-5 gap, truncation half: the target starts beyond the retained
    // 128-byte prefix of a 5020-byte loose symref. Size plus the `ref:`
    // introducer must already fail closed as overlong/unprovable; whether
    // that truncated prefix parses as a complete symref is irrelevant.
    const overlong = initRepo("rfc0086-nonutf8-overlong-");
    const overlongTarget = Buffer.concat([
      Buffer.from("refs/heads/f", "utf8"),
      Buffer.from([0xff]),
      Buffer.from("o", "utf8"),
    ]);
    writeFileSync(
      path.join(overlong.root, ".git", "refs", "heads", "link"),
      Buffer.concat([
        Buffer.from("ref: ", "utf8"),
        Buffer.alloc(5000, 0x20),
        overlongTarget,
        Buffer.from("\n", "utf8"),
      ]),
    );
    const rawOverlong = execFileSync("git", [
      "-C",
      overlong.root,
      "symbolic-ref",
      "refs/heads/link",
    ]);
    expect(rawOverlong.includes(Buffer.from([0xff]))).toBe(true);
    const pOverlong = await evidenceRepoPreflight(overlong.root);
    held.push(pOverlong);
    const rOverlong = pOverlong === null
      ? null
      : await verifierGit(overlong.root, ["symbolic-ref", "refs/heads/link"], { preflight: pOverlong });

    // Keep the two round-5 gaps in one object so a RED run reports both
    // missing refusals rather than stopping at the first one.
    expect({
      packedTabPreflight: pTab !== null,
      packedTabViolation:
        pTab?.shapeViolations.some((v) => v.includes("non-UTF8") && v.includes("packed-refs")) ?? false,
      packedTabRefused: rTab !== null && rTab.exitCode !== 0,
      packedTabNotLossy: !(rTab?.stdout ?? "").includes("�"),
      overlongPreflight: pOverlong !== null,
      overlongViolation:
        pOverlong?.shapeViolations.some((v) => v.includes("overlong symref unsupported/unprovable")) ?? false,
      overlongRefused: rOverlong !== null && rOverlong.exitCode !== 0,
      overlongNotLossy: !(rOverlong?.stdout ?? "").includes("�"),
    }).toEqual({
      packedTabPreflight: true,
      packedTabViolation: true,
      packedTabRefused: true,
      packedTabNotLossy: true,
      overlongPreflight: true,
      overlongViolation: true,
      overlongRefused: true,
      overlongNotLossy: true,
    });
    expect(rTab?.stderr ?? "").toContain("non-UTF8");
    expect(rOverlong?.stderr ?? "").toContain("overlong symref unsupported/unprovable");
  });

  it("AC-16: reftable-backed repositories refuse explicitly as unprovable ref storage", async () => {
    const help = spawnSync("git", ["init", "-h"], { encoding: "utf8" });
    if (!`${help.stdout}${help.stderr}`.includes("--ref-format")) {
      throw new Error("host git lacks --ref-format; reftable contract probe cannot run non-vacuously");
    }
    const root = mkdtempSync(path.join(os.tmpdir(), "rfc0086-reftable-"));
    tmpdirs.push(root);
    execFileSync("git", ["init", "-q", "--ref-format=reftable", root]);
    git(root, ["config", "user.email", "t@t"]);
    git(root, ["config", "user.name", "t"]);
    writeFileSync(path.join(root, "seed.txt"), "seed\n");
    git(root, ["add", "seed.txt"]);
    git(root, ["commit", "-qm", "seed"]);
    // Empirical host layout (git 2.53): extensions.refstorage=reftable in
    // config plus binary tables under .git/reftable; linked worktrees add a
    // per-worktree reftable dir. Neither is a loose-file backend the
    // pinned resolver can faithfully model.
    expect(existsSync(path.join(root, ".git", "reftable"))).toBe(true);
    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    expect(p!.shapeViolations.some((v) => v.includes("reftable"))).toBe(true);
    const r = await verifierGit(root, ["status"], { preflight: p });
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr ?? "").toContain("reftable");

    // The config declaration alone is sufficient to activate the backend
    // on a v1 extension repo even before any `.git/reftable` node exists;
    // the judged config generation must therefore refuse independently of
    // the filesystem presence probe.
    const declared = initRepo("rfc0086-reftable-conf-");
    const declaredConfig = path.join(declared.root, ".git", "config");
    writeFileSync(
      declaredConfig,
      `${readFileSync(declaredConfig, "utf8").replace("repositoryformatversion = 0", "repositoryformatversion = 1")}[extensions]\n\trefstorage = reftable\n`,
    );
    const pd = await evidenceRepoPreflight(declared.root);
    held.push(pd);
    expect(pd).not.toBeNull();
    expect(pd!.shapeViolations.some((v) => v.includes("extensions.refstorage=reftable"))).toBe(true);
  });

  it("AC-17: the flow evidence channel parses the capture-frozen config bytes through stdin, never a live --local re-read", async () => {
    const { root } = initRepo("rfc0086-flowfrozen-");
    const configPath = path.join(root, ".git", "config");
    writeFileSync(configPath, Buffer.concat([readFileSync(configPath), Buffer.from("[flowprobe]\n\tfrozen = yes\n", "utf8")]));
    const configBytes = readFileSync(configPath);
    const realGit = resolveGitBin();
    const logPath = path.join(root, "git-proxy-log.jsonl");
    const proxyPath = path.join(root, "git-proxy.py");
    const proxy = [
      "#!/usr/bin/env python3",
      "import hashlib,json,os,subprocess,sys",
      "data=sys.stdin.buffer.read()",
      "entry={'argv':sys.argv[1:],'stdinSha256':hashlib.sha256(data).hexdigest(),'stdinLength':len(data)}",
      `with open(${JSON.stringify(logPath)},'a',encoding='utf8') as log: log.write(json.dumps(entry)+'\\n')`,
      `p=subprocess.run([${JSON.stringify(realGit)}]+sys.argv[1:],input=data,stdout=subprocess.PIPE,stderr=subprocess.PIPE)`,
      "sys.stdout.buffer.write(p.stdout); sys.stdout.buffer.flush()",
      "sys.stderr.buffer.write(p.stderr); sys.stderr.buffer.flush()",
      "sys.exit(p.returncode)",
    ].join("\n");
    writeFileSync(proxyPath, proxy);
    chmodSync(proxyPath, 0o755);
    setVerifierGitBinForTests(proxyPath);
    try {
      const p = await flowEvidencePreflight(root);
      held.push(p);
      expect(p).not.toBeNull();
    } finally {
      setVerifierGitBinForTests(undefined);
    }
    const entries = readFileSync(logPath, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { argv: string[]; stdinSha256: string; stdinLength: number });
    const configLists = entries.filter((e) => e.argv.includes("config") && e.argv.includes("--list"));
    // Exactly one parse serves both object-format detection and config-key
    // judgment; a second invocation would be another parser generation even
    // when its stdin bytes happen to hash identically.
    expect(configLists.length).toBe(1);
    expect(configLists.some((e) => e.argv.includes("--local"))).toBe(false);
    const frozen = configLists.find((e) => {
      const i = e.argv.indexOf("--file");
      return i !== -1 && e.argv[i + 1] === "-";
    });
    expect(frozen).toBeDefined();
    expect(frozen!.stdinLength).toBe(configBytes.length);
    expect(frozen!.stdinSha256).toBe(createHash("sha256").update(configBytes).digest("hex"));
  });

  it("AC-19: a post-witness VT/FF symref rewrite refuses instead of serving the unborn-repository view", async () => {
    const { root, head } = initRepo("rfc0086-vtffinv-");
    git(root, ["update-ref", "refs/heads/goal", head]);
    writeGitdirFile(root, "HEAD", "ref: refs/heads/link\n");
    const linkAbs = writeGitdirFile(
      root,
      path.join("refs", "heads", "link"),
      "ref: refs/heads/goal\n",
    );
    const aux = mkdtempSync(path.join(os.tmpdir(), "rfc0086-vtffinv-aux-"));
    tmpdirs.push(aux);
    const markerPath = path.join(aux, "proxy-state.json");
    const proxyPath = path.join(aux, "git-proxy.py");
    const realGit = resolveGitBin();
    // Deterministic race oracle from the round-5 review harness: the
    // internal `symbolic-ref -q HEAD` witness first resolves the honest
    // chain, then the intermediate loose symref is rewritten to bytes using
    // VT/FF padding. Git 2.53 rejects VT/FF as whitespace, so the pinned
    // generation must not parse-equal the witness merely because the target
    // text between those bytes is unchanged.
    const proxy = [
      "#!/usr/bin/env python3",
      "import json,os,subprocess,sys",
      "argv=sys.argv[1:]",
      "data=sys.stdin.buffer.read()",
      `p=subprocess.run([${JSON.stringify(realGit)}]+argv,input=data,stdout=subprocess.PIPE,stderr=subprocess.PIPE,close_fds=False)`,
      "sys.stdout.buffer.write(p.stdout);sys.stderr.buffer.write(p.stderr)",
      `if 'symbolic-ref' in argv and 'HEAD' in argv and not os.path.exists(${JSON.stringify(markerPath)}):`,
      `    open(${JSON.stringify(markerPath)},'w').write(json.dumps({'argv':argv,'exit':p.returncode,'stdoutHex':p.stdout.hex()}))`,
      `    open(${JSON.stringify(linkAbs)},'wb').write(b'ref:\\x0b\\x0crefs/heads/goal\\x0b\\x0c\\x0a')`,
      "sys.exit(p.returncode)",
    ].join("\n");
    writeFileSync(proxyPath, proxy);
    chmodSync(proxyPath, 0o755);
    setVerifierGitBinForTests(proxyPath);
    let p: EvidencePreflight | null = null;
    let r: Awaited<ReturnType<typeof verifierGit>> | null = null;
    try {
      p = await evidenceRepoPreflight(root);
      held.push(p);
      r = p === null ? null : await verifierGit(root, ["status"], { preflight: p });
    } finally {
      setVerifierGitBinForTests(undefined);
    }
    // Non-vacuous race evidence: the witness really saw the exact honest
    // final target, and the bytes the pin stream captured really are the
    // post-witness VT/FF generation.
    expect(existsSync(markerPath)).toBe(true);
    const witness = JSON.parse(readFileSync(markerPath, "utf8")) as { exit: number; stdoutHex: string };
    expect(witness.exit).toBe(0);
    expect(witness.stdoutHex).toBe(Buffer.from("refs/heads/goal\n", "utf8").toString("hex"));
    expect(readFileSync(linkAbs).toString("hex")).toBe("7265663a0b0c726566732f68656164732f676f616c0b0c0a");
    expect(p).not.toBeNull();
    expect(
      p!.shapeViolations.some(
        (v) => v.includes("HEAD symref chain unproven") && v.includes("malformed symref"),
      ),
    ).toBe(true);
    expect(r).not.toBeNull();
    expect(r!.exitCode).not.toBe(0);
    expect(r!.stderr ?? "").toContain("HEAD symref chain unproven");
    expect(r!.stdout ?? "").not.toContain("No commits yet");
  });

  it("AC-20: post-witness oid-width inversion refuses in both object formats", async () => {
    const cases = [
      {
        label: "sha1",
        objectFormatArgs: [] as string[],
        mutate: (head: string) => `${head}${"f".repeat(24)}\n`,
        reason: "sha1 object format",
      },
      {
        label: "sha256",
        objectFormatArgs: ["--object-format=sha256"],
        mutate: (head: string) => `${head.slice(0, 40)}\n`,
        reason: "sha256 object format",
      },
    ];
    const outcomes: Array<{
      label: string;
      preflight: boolean;
      widthViolation: boolean;
      refused: boolean;
      noUnbornView: boolean;
    }> = [];
    for (const tc of cases) {
      const root = mkdtempSync(path.join(os.tmpdir(), `rfc0086-oidwidth-${tc.label}-`));
      tmpdirs.push(root);
      execFileSync("git", ["init", "-q", "-b", "main", ...tc.objectFormatArgs, root]);
      git(root, ["config", "user.email", "t@t"]);
      git(root, ["config", "user.name", "t"]);
      writeFileSync(path.join(root, "x"), "x\n");
      git(root, ["add", "x"]);
      git(root, ["commit", "-qm", "x"]);
      const head = git(root, ["rev-parse", "HEAD"]);
      expect(head).toMatch(tc.label === "sha1" ? /^[0-9a-f]{40}$/ : /^[0-9a-f]{64}$/);
      git(root, ["update-ref", "refs/heads/goal", head]);
      writeGitdirFile(root, "HEAD", "ref: refs/heads/link\n");
      writeGitdirFile(root, path.join("refs", "heads", "link"), "ref: refs/heads/goal\n");
      const goalAbs = path.join(root, ".git", "refs", "heads", "goal");
      const aux = mkdtempSync(path.join(os.tmpdir(), `rfc0086-oidwidth-${tc.label}-aux-`));
      tmpdirs.push(aux);
      const markerPath = path.join(aux, "proxy-state.json");
      const proxyPath = path.join(aux, "git-proxy.py");
      const realGit = resolveGitBin();
      const mutated = tc.mutate(head);
      // Same deterministic race shape as AC-19: the exact-ref witness sees
      // the honest width first, then the terminal loose oid becomes the
      // width of the other object format. A width-agnostic parser accepts
      // that post-witness generation as a valid terminal and false-equals
      // the stale witness; an object-format-exact parser must refuse it.
      const proxy = [
        "#!/usr/bin/env python3",
        "import json,os,subprocess,sys",
        "argv=sys.argv[1:]",
        "data=sys.stdin.buffer.read()",
        `p=subprocess.run([${JSON.stringify(realGit)}]+argv,input=data,stdout=subprocess.PIPE,stderr=subprocess.PIPE,close_fds=False)`,
        "sys.stdout.buffer.write(p.stdout);sys.stderr.buffer.write(p.stderr)",
        `if 'symbolic-ref' in argv and 'HEAD' in argv and not os.path.exists(${JSON.stringify(markerPath)}):`,
        `    open(${JSON.stringify(markerPath)},'w').write(json.dumps({'argv':argv,'exit':p.returncode,'stdoutHex':p.stdout.hex()}))`,
        `    open(${JSON.stringify(goalAbs)},'wb').write(${JSON.stringify(mutated)}.encode())`,
        "sys.exit(p.returncode)",
      ].join("\n");
      writeFileSync(proxyPath, proxy);
      chmodSync(proxyPath, 0o755);
      setVerifierGitBinForTests(proxyPath);
      let p: EvidencePreflight | null = null;
      let r: Awaited<ReturnType<typeof verifierGit>> | null = null;
      try {
        p = await evidenceRepoPreflight(root);
        held.push(p);
        r = p === null ? null : await verifierGit(root, ["status"], { preflight: p });
      } finally {
        setVerifierGitBinForTests(undefined);
      }
      expect(existsSync(markerPath)).toBe(true);
      const witness = JSON.parse(readFileSync(markerPath, "utf8")) as {
        exit: number;
        stdoutHex: string;
      };
      expect(witness.exit).toBe(0);
      expect(witness.stdoutHex).toBe(Buffer.from("refs/heads/goal\n", "utf8").toString("hex"));
      expect(readFileSync(goalAbs, "utf8")).toBe(mutated);
      outcomes.push({
        label: tc.label,
        preflight: p !== null,
        widthViolation:
          p?.shapeViolations.some(
            (v) => v.includes("HEAD symref chain unproven") && v.includes(`malformed loose ref for ${tc.reason}`),
          ) ?? false,
        refused: r !== null && r.exitCode !== 0,
        noUnbornView: !(r?.stdout ?? "").includes("No commits yet"),
      });
    }
    expect(outcomes).toEqual([
      { label: "sha1", preflight: true, widthViolation: true, refused: true, noUnbornView: true },
      { label: "sha256", preflight: true, widthViolation: true, refused: true, noUnbornView: true },
    ]);
  });

  it("AC-21: foreign worktree refs/** chains are pinned and minted byte-faithfully", async () => {
    const setup = (label: string) => {
      const { root, head } = initRepo(`rfc0086-foreign-${label}-main-`);
      const wtParent = mkdtempSync(path.join(os.tmpdir(), `rfc0086-foreign-${label}-wt-`));
      tmpdirs.push(wtParent);
      const wt = path.join(wtParent, "wt");
      git(root, ["worktree", "add", "-q", wt, "-b", "wtbranch", head]);
      const metadir = readFileSync(path.join(wt, ".git"), "utf8").trim().replace(/^gitdir: /, "");
      mkdirSync(path.join(metadir, "refs", "worktree"), { recursive: true });
      return { root, head, wt, metadir };
    };
    const cases = ["direct-oid", "direct-symref", "indirect-common-symref"] as const;
    const outcomes: Array<{
      kind: (typeof cases)[number];
      preflight: boolean;
      noViolations: boolean;
      exit: number | null;
      stdoutEqualsRaw: boolean;
      trustedCarriesRealHead: boolean;
      trustedAvoidsZeroOid: boolean;
    }> = [];
    for (const kind of cases) {
      const fx = setup(kind);
      const linkAbs = path.join(fx.metadir, "refs", "worktree", "link");
      if (kind === "direct-oid") {
        writeFileSync(path.join(fx.metadir, "HEAD"), "ref: refs/worktree/link\n");
        writeFileSync(linkAbs, `${fx.head}\n`);
      } else if (kind === "direct-symref") {
        writeFileSync(path.join(fx.metadir, "HEAD"), "ref: refs/worktree/link\n");
        writeFileSync(linkAbs, "ref: refs/heads/wtbranch\n");
      } else {
        // Entry into the per-worktree namespace need not begin in the
        // foreign HEAD itself: a common loose symref can continue into
        // refs/worktree/**, and raw git then resolves the FOREIGN metadir
        // file. A shallow foreign-HEAD spelling check cannot cover this.
        writeFileSync(
          path.join(fx.root, ".git", "refs", "heads", "wtbranch"),
          "ref: refs/worktree/link\n",
        );
        writeFileSync(linkAbs, `${fx.head}\n`);
      }
      const raw = execFileSync("git", ["-C", fx.root, "worktree", "list", "--porcelain"], {
        encoding: "utf8",
      });
      const foreignBlock = (text: string): string =>
        text.split("\n\n").find((block) => block.startsWith(`worktree ${fx.wt}\n`)) ?? "";
      // Non-vacuous raw behavior in the FOREIGN entry specifically: each
      // fixture really resolves through the foreign loose ref. Matching the
      // main entry would be vacuous because both worktrees use the same
      // commit in this fixture. Without that file the foreign block prints
      // the zero oid and retains the intermediate refs/worktree/link.
      expect(foreignBlock(raw)).not.toBe("");
      expect(foreignBlock(raw)).not.toContain("HEAD 0000000000000000000000000000000000000000");
      expect(foreignBlock(raw)).toContain(`HEAD ${fx.head}`);
      const p = await evidenceRepoPreflight(fx.root);
      held.push(p);
      expect(p).not.toBeNull();
      expect(p!.shapeViolations).toEqual([]);
      const r = await verifierGit(fx.root, ["worktree", "list", "--porcelain"], { preflight: p });
      outcomes.push({
        kind,
        preflight: p !== null,
        noViolations: p?.shapeViolations.length === 0,
        exit: r.exitCode,
        stdoutEqualsRaw: r.stdout === raw,
        trustedCarriesRealHead: foreignBlock(r.stdout ?? "").includes(`HEAD ${fx.head}`),
        trustedAvoidsZeroOid: !foreignBlock(r.stdout ?? "").includes(
          "HEAD 0000000000000000000000000000000000000000",
        ),
      });
    }
    expect(outcomes).toEqual([
      {
        kind: "direct-oid",
        preflight: true,
        noViolations: true,
        exit: 0,
        stdoutEqualsRaw: true,
        trustedCarriesRealHead: true,
        trustedAvoidsZeroOid: true,
      },
      {
        kind: "direct-symref",
        preflight: true,
        noViolations: true,
        exit: 0,
        stdoutEqualsRaw: true,
        trustedCarriesRealHead: true,
        trustedAvoidsZeroOid: true,
      },
      {
        kind: "indirect-common-symref",
        preflight: true,
        noViolations: true,
        exit: 0,
        stdoutEqualsRaw: true,
        trustedCarriesRealHead: true,
        trustedAvoidsZeroOid: true,
      },
    ]);
  });

  it("AC-22: a foreign metadir HEAD non-UTF8 symref target refuses byte-exactly", async () => {
    const { root, head } = initRepo("rfc0086-foreign-nonutf8-main-");
    const wtParent = mkdtempSync(path.join(os.tmpdir(), "rfc0086-foreign-nonutf8-wt-"));
    tmpdirs.push(wtParent);
    const wt = path.join(wtParent, "wt");
    git(root, ["worktree", "add", "-q", wt, "-b", "wtbranch", head]);
    const metadir = readFileSync(path.join(wt, ".git"), "utf8").trim().replace(/^gitdir: /, "");
    writeFileSync(
      path.join(metadir, "HEAD"),
      Buffer.concat([
        Buffer.from("ref: refs/heads/f", "utf8"),
        Buffer.from([0xff]),
        Buffer.from("o\n", "utf8"),
      ]),
    );
    const raw = spawnSync("git", ["-C", root, "worktree", "list", "--porcelain"]);
    expect(raw.status).toBe(0);
    expect(raw.stdout.includes(Buffer.from([0xff]))).toBe(true);
    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    expect(
      p!.shapeViolations.some(
        (v) => v.includes("non-UTF8 symref target unsupported") && v.includes("worktrees/"),
      ),
    ).toBe(true);
    const r = await verifierGit(root, ["worktree", "list", "--porcelain"], { preflight: p });
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr ?? "").toContain("non-UTF8 symref target unsupported");
    expect(r.stdout ?? "").not.toContain("�");
    expect(Buffer.from(r.stdout ?? "", "utf8").includes(Buffer.from([0xff]))).toBe(false);
  });

  it("AC-24: skip-named refs are positional namespace data — enumeration, packed shadow precedence, and current/foreign per-worktree chains stay byte-exact", async () => {
    // Round-7 critical: OVERLAY_SKIP_DIRS was applied by basename even
    // beneath refs/**, so ordinary git-created branches whose components
    // happen to be named like gitdir structure vanished from the mint.
    const { root, head } = initRepo("rfc0086-skiprefs-main-");
    for (const branch of [
      "hooks/z",
      "logs/x",
      "objects/y",
      "modules/m",
      "lfs/l",
      "rr-cache/r",
      "topic/logs/x",
    ]) {
      git(root, ["branch", branch, head]);
    }
    const rawBranches = execFileSync("git", ["-C", root, "branch", "--list"], { encoding: "utf8" });
    const rawRefs = execFileSync("git", ["-C", root, "for-each-ref", "refs/heads"], { encoding: "utf8" });
    const p1 = await evidenceRepoPreflight(root);
    held.push(p1);
    expect(p1).not.toBeNull();
    expect(p1!.shapeViolations).toEqual([]);
    const trustedBranches = await verifierGit(root, ["branch", "--list"], { preflight: p1 });
    const trustedRefs = await verifierGit(root, ["for-each-ref", "refs/heads"], { preflight: p1 });
    expect({
      branchExit: trustedBranches.exitCode,
      branchByteExact: trustedBranches.stdout === rawBranches,
      refExit: trustedRefs.exitCode,
      refByteExact: trustedRefs.stdout === rawRefs,
      carriesSkipRefs:
        trustedRefs.stdout.includes("refs/heads/logs/x") &&
        trustedRefs.stdout.includes("refs/heads/objects/y") &&
        trustedRefs.stdout.includes("refs/heads/hooks/z"),
    }).toEqual({
      branchExit: 0,
      branchByteExact: true,
      refExit: 0,
      refByteExact: true,
      carriesSkipRefs: true,
    });

    // Loose-over-packed precedence is the correctness inversion, not a
    // freshness race: pack c1, then force the same ref to loose c2. Raw
    // git resolves c2; the round-7 overlay served the stale packed c1.
    const shadow = initRepo("rfc0086-skipshadow-");
    git(shadow.root, ["branch", "logs/x", shadow.head]);
    git(shadow.root, ["pack-refs", "--all"]);
    writeFileSync(path.join(shadow.root, "seed.txt"), "newer\n");
    git(shadow.root, ["add", "seed.txt"]);
    git(shadow.root, ["commit", "-qm", "newer"]);
    const newer = git(shadow.root, ["rev-parse", "HEAD"]);
    git(shadow.root, ["branch", "-f", "logs/x", newer]);
    const shadowArgs = ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads/logs"];
    const rawShadow = execFileSync("git", ["-C", shadow.root, ...shadowArgs], { encoding: "utf8" });
    expect(rawShadow).toContain(`${newer} refs/heads/logs/x`);
    const p2 = await evidenceRepoPreflight(shadow.root);
    held.push(p2);
    expect(p2).not.toBeNull();
    expect(p2!.shapeViolations).toEqual([]);
    const trustedShadow = await verifierGit(shadow.root, shadowArgs, { preflight: p2 });
    expect({
      exit: trustedShadow.exitCode,
      byteExact: trustedShadow.stdout === rawShadow,
      servesNewer: trustedShadow.stdout.includes(newer),
      servesStale: trustedShadow.stdout.includes(shadow.head),
    }).toEqual({ exit: 0, byteExact: true, servesNewer: true, servesStale: false });

    // The same positional rule applies inside the CURRENT linked
    // worktree's own per-worktree namespace.
    const cur = initRepo("rfc0086-skipcur-main-");
    const curParent = mkdtempSync(path.join(os.tmpdir(), "rfc0086-skipcur-wt-"));
    tmpdirs.push(curParent);
    const curWt = path.join(curParent, "wt");
    git(cur.root, ["worktree", "add", "-q", curWt, "-b", "wtbranch", cur.head]);
    git(curWt, ["update-ref", "refs/worktree/logs/x", cur.head]);
    const curArgs = ["for-each-ref", "--format=%(objectname) %(refname)", "refs/worktree"];
    const rawCur = execFileSync("git", ["-C", curWt, ...curArgs], { encoding: "utf8" });
    expect(rawCur).toContain("refs/worktree/logs/x");
    const p3 = await evidenceRepoPreflight(curWt);
    held.push(p3);
    expect(p3).not.toBeNull();
    expect(p3!.shapeViolations).toEqual([]);
    const trustedCur = await verifierGit(curWt, curArgs, { preflight: p3 });
    expect({ exit: trustedCur.exitCode, byteExact: trustedCur.stdout === rawCur }).toEqual({
      exit: 0,
      byteExact: true,
    });

    // … and inside a FOREIGN metadir chain consulted by worktree list.
    const foreign = initRepo("rfc0086-skipforeign-main-");
    const foreignParent = mkdtempSync(path.join(os.tmpdir(), "rfc0086-skipforeign-wt-"));
    tmpdirs.push(foreignParent);
    const foreignWt = path.join(foreignParent, "wt");
    git(foreign.root, ["worktree", "add", "-q", foreignWt, "-b", "wtbranch", foreign.head]);
    git(foreignWt, ["update-ref", "refs/worktree/logs/x", foreign.head]);
    git(foreignWt, ["symbolic-ref", "HEAD", "refs/worktree/logs/x"]);
    const wtArgs = ["worktree", "list", "--porcelain"];
    const rawForeign = execFileSync("git", ["-C", foreign.root, ...wtArgs], { encoding: "utf8" });
    const foreignBlock = rawForeign
      .split("\n\n")
      .find((block) => block.startsWith(`worktree ${foreignWt}\n`)) ?? "";
    expect(foreignBlock).toContain("branch refs/worktree/logs/x");
    expect(foreignBlock).toContain(`HEAD ${foreign.head}`);
    const p4 = await evidenceRepoPreflight(foreign.root);
    held.push(p4);
    expect(p4).not.toBeNull();
    expect(p4!.shapeViolations).toEqual([]);
    const trustedForeign = await verifierGit(foreign.root, wtArgs, { preflight: p4 });
    expect({ exit: trustedForeign.exitCode, byteExact: trustedForeign.stdout === rawForeign }).toEqual({
      exit: 0,
      byteExact: true,
    });
  });

  it("AC-25: a git-created foreign worktree path with non-UTF8 bytes fails closed instead of U+FFFD trusted porcelain", async () => {
    const base = mkdtempSync(path.join(os.tmpdir(), "rfc0086-nonutf8wtpath-"));
    tmpdirs.push(base);
    const main = path.join(base, "main");
    // Python byte argv creates the parent path as bytes; git itself then
    // performs the ordinary `worktree add` and writes those bytes into the
    // foreign metadir's gitdir file. No metadata file is hand-edited.
    const setup = spawnSync("python3", [
      "-c",
      String.raw`
import subprocess,sys,os
base=os.fsencode(sys.argv[1]); main=base+b'/main'; wtparent=base+b'/p\xff'; wt=wtparent+b'/wt'
subprocess.run([b'git',b'init',b'-q',b'-b',b'main',main],check=True)
subprocess.run([b'git',b'-C',main,b'config',b'user.email',b't@t'],check=True)
subprocess.run([b'git',b'-C',main,b'config',b'user.name',b't'],check=True)
open(main+b'/x','wb').write(b'x')
subprocess.run([b'git',b'-C',main,b'add',b'x'],check=True)
subprocess.run([b'git',b'-C',main,b'commit',b'-qm',b'x'],check=True)
os.mkdir(wtparent)
subprocess.run([b'git',b'-C',main,b'worktree',b'add',b'-q',wt,b'-b',b'wtbranch'],check=True)
`,
      base,
    ], { encoding: "utf8" });
    if (setup.status !== 0) throw new Error(`non-UTF8 worktree setup failed: ${setup.stderr}`);
    const raw = spawnSync("git", ["-C", main, "worktree", "list", "--porcelain"]);
    expect(raw.status).toBe(0);
    expect(raw.stdout.includes(Buffer.from([0xff]))).toBe(true);
    const p = await evidenceRepoPreflight(main);
    held.push(p);
    expect(p).not.toBeNull();
    expect(
      p!.shapeViolations.some(
        (v) => v.includes("non-UTF8") && v.includes("gitdir") && v.includes("worktrees/"),
      ),
    ).toBe(true);
    const r = await verifierGit(main, ["worktree", "list", "--porcelain"], { preflight: p });
    expect({
      refused: r.exitCode !== 0,
      diagnostic: (r.stderr ?? "").includes("non-UTF8"),
      noReplacement: !(r.stdout ?? "").includes("�"),
      noRawByte: !Buffer.from(r.stdout ?? "", "utf8").includes(Buffer.from([0xff])),
    }).toEqual({ refused: true, diagnostic: true, noReplacement: true, noRawByte: true });
  });

  it("AC-23: foreign worktree chains leaving refs/** refuse instead of serving unminted pseudo-refs", async () => {
    const cases = ["direct", "indirect-common-entry"] as const;
    const outcomes: Array<{
      kind: (typeof cases)[number];
      rawResolvesPseudoRef: boolean;
      escapeViolation: boolean;
      refused: boolean;
      noZeroOidAnswer: boolean;
    }> = [];
    for (const kind of cases) {
      const { root, head } = initRepo(`rfc0086-foreign-pseudo-${kind}-main-`);
      const wtParent = mkdtempSync(path.join(os.tmpdir(), `rfc0086-foreign-pseudo-${kind}-wt-`));
      tmpdirs.push(wtParent);
      const wt = path.join(wtParent, "wt");
      git(root, ["worktree", "add", "-q", wt, "-b", "wtbranch", head]);
      const metadir = readFileSync(path.join(wt, ".git"), "utf8").trim().replace(/^gitdir: /, "");
      mkdirSync(path.join(metadir, "refs", "worktree"), { recursive: true });
      writeFileSync(path.join(metadir, "MERGE_HEAD"), `${head}\n`);
      const linkAbs = path.join(metadir, "refs", "worktree", "link");
      if (kind === "direct") {
        writeFileSync(path.join(metadir, "HEAD"), "ref: refs/worktree/link\n");
      } else {
        // The pseudo-ref escape need not begin in foreign HEAD: a common
        // loose symref can enter the foreign refs/worktree namespace first,
        // and only that foreign file then leaves refs/**.
        writeFileSync(path.join(metadir, "HEAD"), "ref: refs/heads/wtbranch\n");
        writeFileSync(path.join(root, ".git", "refs", "heads", "wtbranch"), "ref: refs/worktree/link\n");
      }
      writeFileSync(linkAbs, "ref: MERGE_HEAD\n");
      const raw = execFileSync("git", ["-C", root, "worktree", "list", "--porcelain"], {
        encoding: "utf8",
      });
      const foreignBlock = raw.split("\n\n").find((block) => block.startsWith(`worktree ${wt}\n`)) ?? "";
      // Non-vacuous exploit shape: raw git really resolves the foreign
      // metadir's MERGE_HEAD. The overlay deliberately does not mint deep
      // foreign administrative state, so admitting this chain would serve
      // the zero oid instead.
      expect(foreignBlock).toContain(`HEAD ${head}`);
      expect(foreignBlock).toContain("branch MERGE_HEAD");
      const p = await evidenceRepoPreflight(root);
      held.push(p);
      expect(p).not.toBeNull();
      const r = await verifierGit(root, ["worktree", "list", "--porcelain"], { preflight: p });
      outcomes.push({
        kind,
        rawResolvesPseudoRef: foreignBlock.includes(`HEAD ${head}`),
        escapeViolation:
          p?.shapeViolations.some(
            (v) =>
              v.includes("foreign worktree symref chain outside refs/** unsupported") &&
              v.includes("MERGE_HEAD"),
          ) ?? false,
        refused: r.exitCode !== 0,
        noZeroOidAnswer: !(r.stdout ?? "").includes("HEAD 0000000000000000000000000000000000000000"),
      });
    }
    expect(outcomes).toEqual([
      {
        kind: "direct",
        rawResolvesPseudoRef: true,
        escapeViolation: true,
        refused: true,
        noZeroOidAnswer: true,
      },
      {
        kind: "indirect-common-entry",
        rawResolvesPseudoRef: true,
        escapeViolation: true,
        refused: true,
        noZeroOidAnswer: true,
      },
    ]);
  });

  it("AC-26: fd-sentinel literals in valid worktree ref/path fields stay attacker data byte-exactly", async () => {
    // Bare-repo forgery shape from the round-8 review: the fd literal is a
    // valid refname component, while stripping the leading slash from the
    // replacement path creates another VALID pre-planted ref. Any global
    // textual substitution therefore manufactures evidence for the decoy ref.
    const base = mkdtempSync(path.join(os.tmpdir(), "rfc0086-ac26-bare-"));
    tmpdirs.push(base);
    const seed = path.join(base, "seed");
    mkdirSync(seed);
    git(seed, ["init", "-q", "-b", "main"]);
    git(seed, ["config", "user.email", "t@example.test"]);
    git(seed, ["config", "user.name", "Witness"]);
    writeFileSync(path.join(seed, "x"), "x\n");
    git(seed, ["add", "x"]);
    git(seed, ["commit", "-qm", "c1"]);
    const c1 = git(seed, ["rev-parse", "HEAD"]);
    writeFileSync(path.join(seed, "x"), "y\n");
    git(seed, ["add", "x"]);
    git(seed, ["commit", "-qm", "c2"]);
    const c2 = git(seed, ["rev-parse", "HEAD"]);
    const bare = path.join(base, "main.git");
    execFileSync("git", ["clone", "-q", "--bare", seed, bare]);
    const decoyRef = `x${bare}`;
    expect(spawnSync("git", ["check-ref-format", "--branch", decoyRef]).status).toBe(0);
    git(bare, ["branch", decoyRef, c2]);
    const fdRef = "x/proc/self/fd/4";
    const wt = path.join(base, "wt");
    git(bare, ["worktree", "add", "-q", wt, "-b", fdRef, c1]);
    // Positive control in the same output: an ordinary checked-out branch and
    // worktree path must remain exactly as raw git reports them.
    const ordinaryWt = path.join(base, "ordinary wt");
    git(bare, ["worktree", "add", "-q", ordinaryWt, "-b", "ordinary/topic", c2]);
    const rawBare = spawnSync("git", ["-C", bare, "worktree", "list", "--porcelain"]);
    expect(rawBare.status).toBe(0);
    expect(rawBare.stdout.toString("utf8")).toContain(`branch refs/heads/${fdRef}\n`);
    expect(rawBare.stdout.toString("utf8")).toContain("branch refs/heads/ordinary/topic\n");
    const pb = await evidenceRepoPreflight(bare);
    held.push(pb);
    expect(pb).not.toBeNull();
    expect(pb?.shapeViolations ?? []).toEqual([]);
    const rb = await verifierGit(bare, ["worktree", "list", "--porcelain"], { preflight: pb });
    expect({
      exitCode: rb.exitCode,
      byteExact: Buffer.from(rb.stdout ?? "", "utf8").equals(rawBare.stdout),
      fdRefPreserved: (rb.stdout ?? "").includes(`branch refs/heads/${fdRef}\n`),
      decoyNotManufactured: !(rb.stdout ?? "").includes(`branch refs/heads/${decoyRef}\n`),
    }).toEqual({ exitCode: 0, byteExact: true, fdRefPreserved: true, decoyNotManufactured: true });

    // Non-bare substring variants: the same valid refname and a real
    // attacker-chosen foreign worktree path both contain the sentinel only as
    // content. Neither is a verifier-generated main-worktree path field.
    const nonbare = initRepo("rfc0086-ac26-nonbare-main-");
    const nbBase = mkdtempSync(path.join(os.tmpdir(), "rfc0086-ac26-nonbare-wts-"));
    tmpdirs.push(nbBase);
    const fdPathWt = path.join(nbBase, "proc", "self", "fd", "4", "wt");
    mkdirSync(path.dirname(fdPathWt), { recursive: true });
    git(nonbare.root, ["worktree", "add", "-q", fdPathWt, "-b", fdRef, nonbare.head]);
    const ordinaryNb = path.join(nbBase, "ordinary-linked");
    git(nonbare.root, ["worktree", "add", "-q", ordinaryNb, "-b", "ordinary/linked", nonbare.head]);
    const rawNb = spawnSync("git", ["-C", nonbare.root, "worktree", "list", "--porcelain"]);
    expect(rawNb.status).toBe(0);
    expect(rawNb.stdout.toString("utf8")).toContain(`worktree ${fdPathWt}\n`);
    expect(rawNb.stdout.toString("utf8")).toContain(`branch refs/heads/${fdRef}\n`);
    const pn = await evidenceRepoPreflight(nonbare.root);
    held.push(pn);
    expect(pn).not.toBeNull();
    expect(pn?.shapeViolations ?? []).toEqual([]);
    const rn = await verifierGit(nonbare.root, ["worktree", "list", "--porcelain"], { preflight: pn });
    expect({
      exitCode: rn.exitCode,
      byteExact: Buffer.from(rn.stdout ?? "", "utf8").equals(rawNb.stdout),
      fdPathPreserved: (rn.stdout ?? "").includes(`worktree ${fdPathWt}\n`),
      ordinaryPathPreserved: (rn.stdout ?? "").includes(`worktree ${ordinaryNb}\n`),
    }).toEqual({
      exitCode: 0,
      byteExact: true,
      fdPathPreserved: true,
      ordinaryPathPreserved: true,
    });
  });

  it("AC-27: geometry output correction is structural — porcelain worktree and pure git-path only, mixed geometry refuses", async () => {
    const { root } = initRepo("rfc0086-ac27-main-");
    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    expect(p?.shapeViolations ?? []).toEqual([]);

    for (const args of [
      ["worktree", "list", "--porcelain"],
      ["worktree", "list", "--porcelain", "-z"],
    ] as const) {
      const raw = spawnSync("git", ["-C", root, ...args]);
      expect(raw.status).toBe(0);
      const r = await verifierGit(root, [...args], { preflight: p });
      expect({
        args: args.join(" "),
        exitCode: r.exitCode,
        byteExact: Buffer.from(r.stdout ?? "", "utf8").equals(raw.stdout),
        realMainPath: (r.stdout ?? "").includes(root),
      }).toEqual({ args: args.join(" "), exitCode: 0, byteExact: true, realMainPath: true });
    }

    // The human-oriented columnar form cannot be rewritten byte-exactly: its
    // padding depends on every path and its path column is ambiguous when a
    // path contains spaces. The verifier-owned token therefore refuses rather
    // than becoming re-padded or partially substituted evidence.
    const columnar = await verifierGit(root, ["worktree", "list"], { preflight: p });
    expect({
      exitCode: columnar.exitCode,
      refused: (columnar.stderr ?? "").includes("EVIDENCE-REFUSED"),
      noMainTokenLeak: !(columnar.stdout ?? "").includes("/proc/self/fd/"),
    }).toEqual({ exitCode: -1, refused: true, noMainTokenLeak: true });

    // A pure --git-path answer is one complete path field. The active fd or
    // overlay spelling can be rebound structurally and remains the honest
    // real-repository answer. This includes the private index transport.
    const gitPath = await verifierGit(root, ["rev-parse", "--git-path", "HEAD"], { preflight: p });
    expect({ exitCode: gitPath.exitCode, stdout: gitPath.stdout }).toEqual({
      exitCode: 0,
      stdout: `${root}/.git/HEAD\n`,
    });
    const indexPath = await verifierGit(root, ["rev-parse", "--git-path", "index"], { preflight: p });
    expect({ exitCode: indexPath.exitCode, stdout: indexPath.stdout }).toEqual({
      exitCode: 0,
      stdout: `${root}/.git/index\n`,
    });

    // Mixed rev-parse output interleaves caller/adversary-influenced rev text
    // with geometry answer lines. Since argv admits abbreviations, revs, and
    // pathspec separators, line positions are not a proof of which token is
    // verifier-generated; an in-use private token is fail-closed there.
    const mixed = await verifierGit(root, ["rev-parse", "--git-dir", "HEAD"], { preflight: p });
    expect({
      exitCode: mixed.exitCode,
      refused: (mixed.stderr ?? "").includes("EVIDENCE-REFUSED"),
      stdoutEmpty: mixed.stdout === "",
    }).toEqual({ exitCode: -1, refused: true, stdoutEmpty: true });
  });

  it("AC-28: the flow evidence channel refuses non-UTF8 trusted output instead of manufacturing U+FFFD", async () => {
    const { root } = initRepo("rfc0086-ac28-flowutf8-");
    writeFileSync(path.join(root, "bin"), Buffer.from([0xff, 0x41]));
    git(root, ["add", "bin"]);
    git(root, ["commit", "-qm", "binary"]);
    const binaryOid = git(root, ["rev-parse", "HEAD:bin"]);
    const textOid = git(root, ["rev-parse", "HEAD:seed.txt"]);

    const bad = await gitEvidence(root, ["cat-file", "blob", binaryOid]);
    expect({
      exitCode: bad.exitCode,
      refused: (bad.stderr ?? "").includes("non-UTF8 child output"),
      stdoutEmpty: bad.stdout === "",
    }).toEqual({ exitCode: -1, refused: true, stdoutEmpty: true });

    // Positive control: ordinary UTF-8 object bytes on the same channel are
    // unaffected by the gate and still pass the object-hash proof.
    const good = await gitEvidence(root, ["cat-file", "blob", textOid]);
    expect({ exitCode: good.exitCode, stdout: good.stdout }).toEqual({ exitCode: 0, stdout: "seed\n" });
  });

  it("AC-29: canonicalizing index geometry is answered positively in-process and uncertain rev-parse forms refuse", async () => {
    const { root, head } = initRepo("rfc0086-ac29-positive-");
    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();

    // The round-9 forgery argv canonicalized the anonymous claims fd into a
    // procfs deleted-file spelling. The positive answer is computed from the
    // judged resolution on both channels: no child output can point at the
    // attacker-plantable transport spelling, and no refusal tax is imposed on
    // this strict single-answer consult.
    const indexArgs = ["rev-parse", "--path-format=absolute", "--git-path", "index"] as const;
    const directIndex = await verifierGit(root, [...indexArgs], { preflight: p });
    expect({
      exitCode: directIndex.exitCode,
      stdout: directIndex.stdout,
      deletedTransport: (directIndex.stdout ?? "").includes("(deleted)"),
    }).toEqual({
      exitCode: 0,
      stdout: `${root}/.git/index\n`,
      deletedTransport: false,
    });

    // Operationally needed pure geometry remains available in-process —
    // including the `--path-format=absolute --git-common-dir` form used by
    // topology consumers — while ordinary rev evidence is byte-exact.
    const common = await verifierGit(
      root,
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { preflight: p },
    );
    expect({ exitCode: common.exitCode, stdout: common.stdout }).toEqual({
      exitCode: 0,
      stdout: `${root}/.git\n`,
    });
    const rawRev = spawnSync("git", ["-C", root, "rev-parse", "HEAD"]);
    const rev = await verifierGit(root, ["rev-parse", "HEAD"], { preflight: p });
    expect({
      exitCode: rev.exitCode,
      byteExact: Buffer.from(rev.stdout ?? "", "utf8").equals(rawRev.stdout),
      stdout: rev.stdout,
    }).toEqual({ exitCode: 0, byteExact: true, stdout: `${head}\n` });

    // There is no third scan-and-pass disposition. Canonicalizing git-path
    // forms other than the in-process index answer, mixed geometry, and even
    // spellings that current git happens not to interpret all refuse as
    // classification uncertainty instead of inheriting version-shaped luck.
    for (const args of [
      ["rev-parse", "--path-format=absolute", "--git-path", "HEAD"],
      ["rev-parse", "--show-toplevel", "HEAD"],
      ["rev-parse", "--shared-index-path"],
      ["rev-parse", "--git-path=HEAD"],
    ] as const) {
      const r = await verifierGit(root, [...args], { preflight: p });
      expect({
        args: args.join(" "),
        exitCode: r.exitCode,
        refused: (r.stderr ?? "").includes("EVIDENCE-REFUSED"),
        stdoutEmpty: r.stdout === "",
      }).toEqual({ args: args.join(" "), exitCode: -1, refused: true, stdoutEmpty: true });
    }

    // Flow evidence takes its own consult lock inside the repository, so it
    // intentionally runs after every assertion anchored to the caller-held
    // preflight above; reusing that older preflight across the lock write
    // would correctly read as surface drift.
    const flowIndex = await gitEvidence(root, [...indexArgs]);
    expect({
      exitCode: flowIndex.exitCode,
      stdout: flowIndex.stdout,
      deletedTransport: (flowIndex.stdout ?? "").includes("(deleted)"),
    }).toEqual({
      exitCode: 0,
      stdout: `${root}/.git/index\n`,
      deletedTransport: false,
    });
  });

  it("AC-30: a symlinked TMPDIR mints only the canonical private-root spelling", async () => {
    const previousTmpdir = process.env.TMPDIR;
    const realBase = mkdtempSync(path.join(os.tmpdir(), "rfc0086-ac30-realtmp-"));
    const linkBase = `${realBase}-link`;
    symlinkSync(realBase, linkBase, "dir");
    tmpdirs.push(linkBase, realBase);
    process.env.TMPDIR = linkBase;
    try {
      const { root } = initRepo("rfc0086-ac30-repo-");
      const p = await evidenceRepoPreflight(root);
      held.push(p);
      expect(p).not.toBeNull();

      const porcelainArgs = ["worktree", "list", "--porcelain"] as const;
      const raw = spawnSync("git", ["-C", root, ...porcelainArgs]);
      expect(raw.status).toBe(0);
      const porcelain = await verifierGit(root, [...porcelainArgs], { preflight: p });
      expect({
        exitCode: porcelain.exitCode,
        byteExact: Buffer.from(porcelain.stdout ?? "", "utf8").equals(raw.stdout),
        privateRootCanonical: p?.overlay?.gitDir.startsWith(`${realBase}/forge-evidence-`) === true,
        symlinkAliasAbsent: !(p?.overlay?.gitDir ?? "").startsWith(linkBase),
      }).toEqual({
        exitCode: 0,
        byteExact: true,
        privateRootCanonical: true,
        symlinkAliasAbsent: true,
      });

      // The columnar grammar is not owned, so it refuses even when its output
      // happens not to contain one of the spellings round 9 knew to scan for.
      const columnar = await verifierGit(root, ["worktree", "list"], { preflight: p });
      const mixed = await verifierGit(root, ["rev-parse", "--absolute-git-dir", "HEAD"], {
        preflight: p,
      });
      expect({
        columnar: { exitCode: columnar.exitCode, stdout: columnar.stdout },
        mixed: { exitCode: mixed.exitCode, stdout: mixed.stdout },
        overlayPresentationLeaked:
          (columnar.stdout ?? "").includes("forge-evidence-") ||
          (mixed.stdout ?? "").includes("forge-evidence-"),
      }).toEqual({
        columnar: { exitCode: -1, stdout: "" },
        mixed: { exitCode: -1, stdout: "" },
        overlayPresentationLeaked: false,
      });
    } finally {
      if (previousTmpdir === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previousTmpdir;
    }
  });

  it("AC-31: source/path display forms refuse or rebind positively on both channels", async () => {
    const { root } = initRepo("rfc0086-ac31-display-");
    git(root, ["config", "test.tilde", "~/abc"]);
    git(root, ["config", "test.bool", "yes"]);
    mkdirSync(path.join(root, ".claude"), { recursive: true });
    writeFileSync(path.join(root, ".claude", "state"), "state\n");
    writeFileSync(path.join(root, ".gitignore"), "ignored\n");
    writeGitdirFile(root, "info/exclude", "/.claude/state\n");

    // Every one of these raw-git forms either prepends a filesystem source
    // path (`--show-origin`) or canonicalizes/expands a filesystem path value
    // (`--type=path` and its spellings). None has an operational consumer, so
    // the positive disposition is refusal before spawn — never a scan of
    // successful output.
    const refusedForms = [
      ["config", "--get", "--show-origin", "user.name"],
      ["config", "--local", "--no-includes", "--list", "--show-origin"],
      ["config", "--get", "--type=path", "test.tilde"],
      ["config", "--get", "--type", "path", "test.tilde"],
      ["config", "--get", "--t=path", "test.tilde"],
      ["config", "--get", "--path", "test.tilde"],
    ] as const;
    for (const args of refusedForms) {
      const r = await verifierGit(root, [...args]);
      expect({
        args: args.join(" "),
        exitCode: r.exitCode,
        stdout: r.stdout,
        refused: (r.stderr ?? "").includes("EVIDENCE-REFUSED"),
      }).toEqual({ args: args.join(" "), exitCode: -1, stdout: "", refused: true });
    }

    // Positive controls remain byte-exact: scope/name display is fixed-token
    // or config data, non-path type conversion is not filesystem geometry,
    // and nonverbose check-ignore emits only the caller-named path.
    for (const args of [
      ["config", "--get", "--show-scope", "user.name"],
      ["config", "--get", "--show-names", "user.name"],
      ["config", "--get", "--type=bool", "test.bool"],
      ["config", "--get", "--no-type", "test.tilde"],
      ["check-ignore", ".claude/state"],
    ] as const) {
      const raw = spawnSync("git", ["-C", root, ...args]);
      const r = await verifierGit(root, [...args]);
      expect({
        args: args.join(" "),
        exitCode: r.exitCode,
        byteExact: Buffer.from(r.stdout ?? "", "utf8").equals(raw.stdout),
      }).toEqual({ args: args.join(" "), exitCode: raw.status, byteExact: true });
    }

    // Verbose check-ignore is operationally needed (Compass uses its source
    // column for provenance), and git's verbose record shapes are strict at
    // the source position. The overlay-owned `info/exclude` source is rebound
    // to the real absolute gitdir spelling the pinned channel contract uses;
    // worktree `.gitignore` source bytes and every byte after the source field
    // remain unchanged. Neither form may retain the fd transport spelling.
    const expectedExclude = `${root}/.git/info/exclude:1:/.claude/state\t.claude/state\n`;
    const verbose = await verifierGit(root, ["check-ignore", "-v", ".claude/state"]);
    expect({ exitCode: verbose.exitCode, stdout: verbose.stdout }).toEqual({
      exitCode: 0,
      stdout: expectedExclude,
    });
    const mixed = await verifierGit(root, ["check-ignore", "-v", "--stdin"], {
      input: "ignored\n.claude/state\n",
    });
    expect({ exitCode: mixed.exitCode, stdout: mixed.stdout }).toEqual({
      exitCode: 0,
      stdout: `.gitignore:1:ignored\tignored\n${expectedExclude}`,
    });
    const NUL = "\0";
    const nul = await verifierGit(root, ["check-ignore", "-v", "-z", "--stdin"], {
      input: `.claude/state${NUL}`,
    });
    expect({ exitCode: nul.exitCode, stdout: nul.stdout }).toEqual({
      exitCode: 0,
      stdout: `${root}/.git/info/exclude${NUL}1${NUL}/.claude/state${NUL}.claude/state${NUL}`,
    });

    // The flow evidence channel shares both the argv allowlist and the
    // structural geometry disposition. Exercise representatives of each
    // refusal family plus the structural positive control there too.
    for (const args of [
      ["config", "--get", "--show-origin", "user.name"],
      ["config", "--get", "--type=path", "test.tilde"],
    ] as const) {
      const r = await gitEvidence(root, [...args]);
      expect({
        args: args.join(" "),
        exitCode: r.exitCode,
        stdout: r.stdout,
        refused: (r.stderr ?? "").toLowerCase().includes("refus"),
      }).toEqual({ args: args.join(" "), exitCode: -1, stdout: "", refused: true });
    }
    const flowPositive = await gitEvidence(root, ["check-ignore", "-v", ".claude/state"]);
    expect({ exitCode: flowPositive.exitCode, stdout: flowPositive.stdout }).toEqual({
      exitCode: 0,
      stdout: expectedExclude,
    });
  });

  it("AC-32: any existing shallow node refuses instead of fabricating a shallow answer", async () => {
    const { root } = initRepo("rfc0086-ac32-shallow-");
    const shallow = path.join(root, ".git", "shallow");
    for (const bytes of ["", "# comment only\n"] as const) {
      writeFileSync(shallow, bytes);
      const raw = spawnSync("git", ["-C", root, "rev-parse", "--is-shallow-repository"]);
      const direct = await verifierGit(root, ["rev-parse", "--is-shallow-repository"]);
      const flow = await gitEvidence(root, ["rev-parse", "--is-shallow-repository"]);
      expect({
        bytes,
        rawExit: raw.status,
        direct: { exitCode: direct.exitCode, stdout: direct.stdout },
        flow: { exitCode: flow.exitCode, stdout: flow.stdout },
      }).toEqual({
        bytes,
        // Zero-byte shallow is TRUE in raw git and malformed bytes are fatal;
        // neither state may become a successful trusted answer.
        rawExit: bytes.length === 0 ? 0 : 128,
        direct: { exitCode: -1, stdout: "" },
        flow: { exitCode: -1, stdout: "" },
      });
    }

    // Even a directory-shaped node — which raw git happens to treat as absent —
    // is existing shallow state on the judged surface. Round 11 refuses every
    // node shape rather than reverse-engineering that tolerance.
    rmSync(shallow, { force: true });
    mkdirSync(shallow);
    const dirRaw = spawnSync("git", ["-C", root, "rev-parse", "--is-shallow-repository"]);
    const dirDirect = await verifierGit(root, ["rev-parse", "--is-shallow-repository"]);
    const dirFlow = await gitEvidence(root, ["rev-parse", "--is-shallow-repository"]);
    expect({
      raw: { exit: dirRaw.status, stdout: dirRaw.stdout.toString() },
      direct: { exitCode: dirDirect.exitCode, stdout: dirDirect.stdout },
      flow: { exitCode: dirFlow.exitCode, stdout: dirFlow.stdout },
    }).toEqual({
      raw: { exit: 0, stdout: "false\n" },
      direct: { exitCode: -1, stdout: "" },
      flow: { exitCode: -1, stdout: "" },
    });

    rmSync(shallow, { recursive: true, force: true });
    const direct = await verifierGit(root, ["rev-parse", "--is-shallow-repository"]);
    const flow = await gitEvidence(root, ["rev-parse", "--is-shallow-repository"]);
    expect({
      direct: { exitCode: direct.exitCode, stdout: direct.stdout },
      flow: { exitCode: flow.exitCode, stdout: flow.stdout },
    }).toEqual({
      direct: { exitCode: 0, stdout: "false\n" },
      flow: { exitCode: 0, stdout: "false\n" },
    });
  });

  it("AC-33: a symlinked repository entry stores and answers canonical worktree geometry", async () => {
    const { root } = initRepo("rfc0086-ac33-entry-");
    const link = `${root}-entry-link`;
    symlinkSync(root, link, "dir");
    tmpdirs.push(link);

    const p = await evidenceRepoPreflight(link);
    held.push(p);
    expect(p?.fingerprint?.workTree).toBe(root);

    const args = ["rev-parse", "--show-toplevel"] as const;
    const raw = spawnSync("git", ["-C", link, ...args]);
    const direct = await verifierGit(link, [...args]);
    expect({
      rawStdout: raw.stdout.toString(),
      direct: { exitCode: direct.exitCode, stdout: direct.stdout },
      byteExact: Buffer.from(direct.stdout ?? "", "utf8").equals(raw.stdout),
    }).toEqual({
      rawStdout: `${root}\n`,
      direct: { exitCode: 0, stdout: `${root}\n` },
      byteExact: true,
    });

    const flow = await gitEvidence(link, [...args]);
    expect({ exitCode: flow.exitCode, stdout: flow.stdout }).toEqual({
      exitCode: 0,
      stdout: `${root}\n`,
    });
  });

  it("AC-34: show-prefix/show-cdup treat dot-dot as a path component, not a byte prefix", async () => {
    const { root } = initRepo("rfc0086-ac34-prefix-");
    for (const sub of ["..foo", "..foo/bar", "a/b"] as const) {
      mkdirSync(path.join(root, sub), { recursive: true });
    }
    const args = ["rev-parse", "--show-prefix", "--show-cdup"] as const;
    for (const sub of ["..foo", "..foo/bar", "a/b", "."] as const) {
      const cwd = sub === "." ? root : path.join(root, sub);
      const raw = spawnSync("git", ["-C", cwd, ...args]);
      const direct = await verifierGit(cwd, [...args]);
      expect({
        sub,
        raw: raw.stdout.toString(),
        direct: { exitCode: direct.exitCode, stdout: direct.stdout },
        byteExact: Buffer.from(direct.stdout ?? "", "utf8").equals(raw.stdout),
      }).toEqual({
        sub,
        raw: raw.stdout.toString(),
        direct: { exitCode: 0, stdout: raw.stdout.toString() },
        byteExact: true,
      });
    }
    const dotdotCwd = path.join(root, "..foo");
    const flow = await gitEvidence(dotdotCwd, [...args]);
    expect({ exitCode: flow.exitCode, stdout: flow.stdout }).toEqual({
      exitCode: 0,
      stdout: "..foo/\n../\n",
    });
  });

  it("AC-35: config path type conversion refuses across git parse-options spellings", async () => {
    const { root } = initRepo("rfc0086-ac35-config-");
    git(root, ["config", "test.tilde", "~/abc"]);
    git(root, ["config", "test.bool", "yes"]);
    git(root, ["config", "test.int", "42"]);

    // git 2.53 parse-options matrix (source-checked and empirically probed):
    // `-t` is a valued short option whose attached cluster tail is the value;
    // `-ztpath` is `-z` then `-tpath`, while `-tz` is type `z` and fatal;
    // long type spellings include exact, separate, `=`, unambiguous
    // abbreviations, negated type reset abbreviations, and the `--path` alias.
    const refusedForms = [
      ["config", "--get", "-t", "path", "test.tilde"],
      ["config", "--get", "-tpath", "test.tilde"],
      ["config", "--get", "-ztpath", "test.tilde"],
      ["config", "--get", "-zt", "path", "test.tilde"],
      ["config", "--get", "-z", "-tpath", "test.tilde"],
      ["config", "--get", "--no-type", "-tpath", "test.tilde"],
      ["config", "--get", "--type=path", "test.tilde"],
      ["config", "--get", "--type", "path", "test.tilde"],
      ["config", "--get", "--t=path", "test.tilde"],
      ["config", "--get", "--ty", "path", "test.tilde"],
      ["config", "--get", "--path", "test.tilde"],
      ["config", "--get", "--p", "test.tilde"],
      ["config", "--get", "--pa", "test.tilde"],
      ["config", "--get", "--type=path", "--", "test.tilde"],
      ["config", "--get", "--type=path", "--type=bool", "test.tilde"],
      ["config", "--get", "--type=bool", "--type=path", "test.tilde"],
      ["config", "--get", "--type=PATH", "test.tilde"],
      ["config", "--get", "-tz", "test.tilde"],
    ] as const;
    for (const args of refusedForms) {
      const r = await verifierGit(root, [...args]);
      expect({
        args: args.join(" "),
        exitCode: r.exitCode,
        stdout: r.stdout,
        refused: (r.stderr ?? "").includes("EVIDENCE-REFUSED"),
      }).toEqual({ args: args.join(" "), exitCode: -1, stdout: "", refused: true });
    }
    for (const args of [
      ["config", "--get", "-t", "path", "test.tilde"],
      ["config", "--get", "-tpath", "test.tilde"],
    ] as const) {
      const r = await gitEvidence(root, [...args]);
      expect({
        args: args.join(" "),
        exitCode: r.exitCode,
        stdout: r.stdout,
        refused: (r.stderr ?? "").toLowerCase().includes("refus"),
      }).toEqual({ args: args.join(" "), exitCode: -1, stdout: "", refused: true });
    }

    // Positive controls: non-path conversions, an explicit post-path
    // `--no-type` reset, unambiguous non-path abbreviations, and options after
    // the first positional remain byte-exact under legacy STOP_AT_NON_OPTION
    // semantics. Same-type repetition is accepted by git and stays available.
    for (const args of [
      ["config", "--get", "-tbool", "test.bool"],
      ["config", "--get", "-t", "bool", "test.bool"],
      ["config", "--get", "--type=bool", "test.bool"],
      ["config", "--get", "--type", "bool", "test.bool"],
      ["config", "--get", "--type=bool", "--bool", "test.bool"],
      ["config", "--get", "--bool-or-i", "test.int"],
      ["config", "--get", "--type=path", "--no-type", "test.tilde"],
      ["config", "--get", "--type=path", "--no-t", "test.tilde"],
      ["config", "--get", "--path", "--no-type", "test.tilde"],
      ["config", "--get", "--p", "--no-t", "test.tilde"],
      ["config", "--get", "--", "--type=path", "test.tilde"],
      ["config", "--get", "test.tilde", "--type=path"],
    ] as const) {
      const raw = spawnSync("git", ["-C", root, ...args]);
      const r = await verifierGit(root, [...args]);
      expect({
        args: args.join(" "),
        exitCode: r.exitCode,
        byteExact: Buffer.from(r.stdout ?? "", "utf8").equals(raw.stdout),
      }).toEqual({ args: args.join(" "), exitCode: raw.status, byteExact: true });
    }
  });

  it("AC-36: check-ignore LF source substitution is git-C-quoted and NUL framing remains byte-exact", async () => {
    const fixtures = [
      {
        label: "compass-injection",
        rootParts: ["lead", "\n.gitignore:99:fake\tvictim\n tail"],
        forgedLine: ".gitignore:99:fake\tvictim",
        exerciseNul: true,
      },
      {
        label: "mixed-quoting",
        rootParts: ["repo\ttab\"quote\\backü\x01ctl\x7fdel\a\vb\fcr\r"],
        forgedLine: null,
        exerciseNul: false,
      },
    ] as const;

    for (const fixture of fixtures) {
      const base = mkdtempSync(path.join(os.tmpdir(), `rfc0086-ac36-${fixture.label}-`));
      tmpdirs.push(base);
      const root = path.join(base, ...fixture.rootParts);
      mkdirSync(root, { recursive: true });
      initRepoAt(root);
      mkdirSync(path.join(root, ".claude"), { recursive: true });
      writeFileSync(path.join(root, ".claude", "state"), "state\n");
      writeGitdirFile(root, "info/exclude", "/.claude/state\n");

      const pinnedEnv = {
        ...process.env,
        GIT_DIR: `${root}/.git`,
        GIT_WORK_TREE: root,
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "core.quotepath",
        GIT_CONFIG_VALUE_0: "false",
      };
      const args = ["check-ignore", "-v", ".claude/state"] as const;
      const raw = spawnSync("git", ["-C", root, ...args], { env: pinnedEnv });
      const direct = await verifierGit(root, [...args]);
      const flow = await gitEvidence(root, [...args]);
      const directBytes = Buffer.from(direct.stdout ?? "", "utf8");
      const flowBytes = Buffer.from(flow.stdout ?? "", "utf8");
      const physicalLines = (direct.stdout ?? "").slice(0, -1).split("\n");
      expect({
        label: fixture.label,
        rawExit: raw.status,
        direct: { exitCode: direct.exitCode, byteExact: directBytes.equals(raw.stdout) },
        flow: { exitCode: flow.exitCode, byteExact: flowBytes.equals(raw.stdout) },
        physicalLineCount: physicalLines.length,
        forgedLinePresent: physicalLines.includes(fixture.forgedLine ?? "\u0000never"),
      }).toEqual({
        label: fixture.label,
        rawExit: 0,
        direct: { exitCode: 0, byteExact: true },
        flow: { exitCode: 0, byteExact: true },
        physicalLineCount: 1,
        forgedLinePresent: false,
      });

      if (!fixture.exerciseNul) continue;

      // parse-options' universal --end-of-options boundary makes a later -z
      // positional data, not NUL mode; frame classification must not scan
      // through the marker merely because -z is a valid short flag earlier.
      const endArgs = ["check-ignore", "-v", "--end-of-options", "-z", ".claude/state"] as const;
      const rawEnd = spawnSync("git", ["-C", root, ...endArgs], { env: pinnedEnv });
      const directEnd = await verifierGit(root, [...endArgs]);
      const flowEnd = await gitEvidence(root, [...endArgs]);
      expect({
        direct: {
          exitCode: directEnd.exitCode,
          byteExact: Buffer.from(directEnd.stdout ?? "", "utf8").equals(rawEnd.stdout),
        },
        flow: {
          exitCode: flowEnd.exitCode,
          byteExact: Buffer.from(flowEnd.stdout ?? "", "utf8").equals(rawEnd.stdout),
        },
      }).toEqual({
        direct: { exitCode: rawEnd.status, byteExact: true },
        flow: { exitCode: rawEnd.status, byteExact: true },
      });

      for (const orderedArgs of [
        ["check-ignore", "--verbose", "--no-verbose", ".claude/state"],
        ["check-ignore", "--v", ".claude/state"],
        ["check-ignore", "--end-of-options", "-v", ".claude/state"],
      ] as const) {
        const rawOrdered = spawnSync("git", ["-C", root, ...orderedArgs], { env: pinnedEnv });
        const directOrdered = await verifierGit(root, [...orderedArgs]);
        const flowOrdered = await gitEvidence(root, [...orderedArgs]);
        expect({
          args: orderedArgs.join(" "),
          direct: {
            exitCode: directOrdered.exitCode,
            byteExact: Buffer.from(directOrdered.stdout ?? "", "utf8").equals(rawOrdered.stdout),
          },
          flow: {
            exitCode: flowOrdered.exitCode,
            byteExact: Buffer.from(flowOrdered.stdout ?? "", "utf8").equals(rawOrdered.stdout),
          },
        }).toEqual({
          args: orderedArgs.join(" "),
          direct: { exitCode: rawOrdered.status, byteExact: true },
          flow: { exitCode: rawOrdered.status, byteExact: true },
        });
      }

      const nulArgs = ["check-ignore", "-v", "-z", "--stdin"] as const;
      const input = `.claude/state\0`;
      const rawNul = spawnSync("git", ["-C", root, ...nulArgs], { env: pinnedEnv, input });
      const directNul = await verifierGit(root, [...nulArgs], { input });
      const flowNul = await gitEvidence(root, [...nulArgs], { input });
      const directNulBytes = Buffer.from(directNul.stdout ?? "", "utf8");
      const flowNulBytes = Buffer.from(flowNul.stdout ?? "", "utf8");
      expect({
        rawExit: rawNul.status,
        direct: {
          exitCode: directNul.exitCode,
          byteExact: directNulBytes.equals(rawNul.stdout),
          fields: (directNul.stdout ?? "").split("\0").length - 1,
        },
        flow: {
          exitCode: flowNul.exitCode,
          byteExact: flowNulBytes.equals(rawNul.stdout),
          fields: (flowNul.stdout ?? "").split("\0").length - 1,
        },
      }).toEqual({
        rawExit: 0,
        direct: { exitCode: 0, byteExact: true, fields: 4 },
        flow: { exitCode: 0, byteExact: true, fields: 4 },
      });
    }
  });
});
