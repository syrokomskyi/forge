/*
<MODULE_CONTRACT>
<purpose>RFC-0086 trust-boundary proof: every overlay-minted non-forge consult file carries a capture-time content-hash pin, so a capture→mint content flip of any size or budget position fails closed instead of serving forged bytes.</purpose>
<non-goals>
  <item>Never touches the enclosing repository — all fixtures are mkdtemp repos.</item>
  <item>No re-proof of RFC-0085 forge projection semantics — the overlay-projection suite owns that contour.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0086: initial content-hash pinning acceptance contour.</item>
</CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  closeEvidenceIndex,
  evidenceRepoPreflight,
  verifierGit,
  type EvidencePreflight,
} from "../../../src/utils/verifier-git.ts";

const tmpdirs: string[] = [];
const held: Array<EvidencePreflight | null> = [];
afterEach(() => {
  for (const p of held.splice(0)) closeEvidenceIndex(p);
  while (tmpdirs.length > 0) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

const git = (root: string, args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();

function initRepo(prefix: string): { root: string; head: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpdirs.push(root);
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git(root, ["config", "user.email", "t@t"]);
  git(root, ["config", "user.name", "t"]);
  writeFileSync(path.join(root, "seed.txt"), "seed\n");
  git(root, ["add", "seed.txt"]);
  git(root, ["commit", "-qm", "seed"]);
  return { root, head: git(root, ["rev-parse", "HEAD"]) };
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
import { spawn } from "node:child_process";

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
});
