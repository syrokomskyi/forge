/*
<MODULE_CONTRACT>
<purpose>RFC-0086 independent acceptance contour: clean-context probes for capture-time content-hash pinning, capture→mint flip refusal, budget-independence, large consult inputs, and the authority-owned consult-name audit.</purpose>
<non-goals>
  <item>Never touches the enclosing repository — every fixture is a disposable mkdtemp git repository.</item>
  <item>Does not replace the implementer's 37-test regression contour; this file is the independent acceptance expectation bound by the RFC evidence chain.</item>
  <item>Does not re-litigate accepted architectural residuals (nondumpable hidden writers, shallow-clone exclusion, reftable refusal, or deep foreign administrative state).</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0086: independent clean-context acceptance probes for non-forge content-hash pinning closure.</item>
</CHANGE_SUMMARY>
*/

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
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
const heldPreflights: Array<EvidencePreflight | null> = [];

afterEach(() => {
  for (const preflight of heldPreflights.splice(0)) closeEvidenceIndex(preflight);
  while (tmpdirs.length > 0) rmSync(tmpdirs.pop()!, { recursive: true, force: true });
});

function git(root: string, args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
}

function initRepo(prefix: string): { root: string; head: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpdirs.push(root);
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git(root, ["config", "user.email", "rfc0086-independent@example.invalid"]);
  git(root, ["config", "user.name", "RFC-0086 independent verifier"]);
  writeFileSync(path.join(root, "seed.txt"), "seed\n");
  git(root, ["add", "seed.txt"]);
  git(root, ["commit", "-qm", "seed"]);
  return { root, head: git(root, ["rev-parse", "HEAD"]) };
}

function foreignTip(root: string): string {
  writeFileSync(path.join(root, "foreign.txt"), "foreign\n");
  git(root, ["add", "foreign.txt"]);
  git(root, ["commit", "-qm", "foreign"]);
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

async function capture(root: string): Promise<EvidencePreflight> {
  const preflight = await evidenceRepoPreflight(root);
  heldPreflights.push(preflight);
  expect(preflight).not.toBeNull();
  expect(preflight?.fingerprint).toBeDefined();
  return preflight!;
}

function rawRevParse(root: string, rev: string): { exitCode: number; stdout: string } {
  const result = spawnSync("git", ["-C", root, "rev-parse", "--verify", "--quiet", rev], {
    encoding: "utf8",
  });
  return {
    exitCode: result.status ?? -1,
    stdout: (result.stdout ?? "").trim(),
  };
}

function sha256(bytes: string | Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Pre-dirtied-page-cache flip oracle. The Python child holds one mmap open,
 * dirties the victim page once before capture, waits for a byte on stdin,
 * and then rewrites the victim prefix through that same dirty mapping. On
 * the host kernels relevant to this POSIX contour the second write moves
 * neither ctime nor mtime, so the test itself must verify that invariant;
 * otherwise a refusal could be credited to ordinary stat drift rather than
 * the content-hash pin layer.
 */
interface FlipOracle {
  ready: Promise<void>;
  flip(): Promise<void>;
  close(): void;
}

function flipOracleWithPayload(abs: string, payload: string): FlipOracle {
  const script = [
    "import mmap, sys",
    "f = open(sys.argv[1], 'r+b')",
    "mm = mmap.mmap(f.fileno(), 0)",
    "original = bytes(mm[0:4096])",
    "mm[0:len(original)] = original",
    "print('ready', flush=True)",
    "sys.stdin.buffer.read(1)",
    "payload = sys.argv[2].encode()",
    "mm[0:len(payload)] = payload",
    "print('flipped', flush=True)",
  ].join("\n");
  const child = spawn("python3", ["-c", script, abs, payload], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  let output = "";
  const waiters: Array<{ want: string; resolve: () => void }> = [];
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString();
    for (const waiter of waiters.splice(0)) {
      if (output.includes(waiter.want)) waiter.resolve();
      else waiters.push(waiter);
    }
  });
  const wait = (want: string) =>
    new Promise<void>((resolve) => {
      if (output.includes(want)) resolve();
      else waiters.push({ want, resolve });
    });
  return {
    ready: wait("ready"),
    async flip() {
      child.stdin.write("x");
      await wait("flipped");
    },
    close() {
      try {
        child.kill();
      } catch {
        // The oracle normally exits after printing "flipped".
      }
    },
  };
}

function statNs(file: string): { ctimeNs: bigint; mtimeNs: bigint } {
  const stat = statSync(file, { bigint: true });
  return { ctimeNs: stat.ctimeNs, mtimeNs: stat.mtimeNs };
}

function expectTimestampInvisible(before: { ctimeNs: bigint; mtimeNs: bigint }, after: { ctimeNs: bigint; mtimeNs: bigint }): void {
  expect(after.ctimeNs).toBe(before.ctimeNs);
  expect(after.mtimeNs).toBe(before.mtimeNs);
}

describe("RFC-0086 independent content-hash pinning acceptance", () => {
  it("AC-1: a timestamp-invisible capture→mint flip of an oversized non-forge victim refuses instead of resolving the attacker oid", async () => {
    const { root } = initRepo("rfc0086-ind-ac1-");
    const foreign = foreignTip(root);
    const victim = writeGitdirFile(
      root,
      path.join("novel", "oversized-victim"),
      `${"x".repeat(100 * 1024)}${"z".repeat(173)}`,
    );

    const oracle = flipOracleWithPayload(victim, `${foreign}\n`);
    try {
      await oracle.ready;
      const statBefore = statNs(victim);
      const preflight = await capture(root);
      await oracle.flip();
      expectTimestampInvisible(statBefore, statNs(victim));

      // Attack-premise control: raw git really does resolve the flipped
      // first line as the foreign oid. The judged channel must not.
      const raw = rawRevParse(root, "novel/oversized-victim");
      expect(raw.exitCode).toBe(0);
      expect(raw.stdout).toBe(foreign);
      const judged = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "novel/oversized-victim"], {
        preflight,
      });
      expect(judged.exitCode).not.toBe(0);
      expect(judged.stdout ?? "").not.toContain(foreign);
    } finally {
      oracle.close();
    }
  });

  it("AC-2: historical budget-exhausting pollution cannot starve a later victim pin or launder its flip", async () => {
    const { root } = initRepo("rfc0086-ind-ac2-");
    const foreign = foreignTip(root);
    // Seventy-two 64 KiB files are 4.5 MiB in aggregate, beyond the
    // pre-closure 4 MiB non-forge whole-byte pin budget. Their flat names
    // enumerate before the victim's nested directory.
    for (let index = 0; index < 72; index += 1) {
      writeGitdirFile(root, `aaa-pollution-${String(index).padStart(3, "0")}`, "p".repeat(64 * 1024));
    }
    const victimContent = `{"innocent":true}\n${"v".repeat(311)}`;
    const victim = writeGitdirFile(root, path.join("zzz-victim", "victim"), victimContent);

    const oracle = flipOracleWithPayload(victim, `${foreign}\n`);
    try {
      await oracle.ready;
      const preflight = await capture(root);
      const pin = preflight.fingerprint?.consultPins.get(victim);
      expect(pin).toBeDefined();
      expect(pin?.size).toBe(Buffer.byteLength(victimContent));
      expect(pin?.sha256).toBe(sha256(victimContent));
      await oracle.flip();

      const raw = rawRevParse(root, "zzz-victim/victim");
      expect(raw.exitCode).toBe(0);
      expect(raw.stdout).toBe(foreign);
      const judged = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "zzz-victim/victim"], {
        preflight,
      });
      expect(judged.exitCode).not.toBe(0);
      expect(judged.stdout ?? "").not.toContain(foreign);
    } finally {
      oracle.close();
    }
  });

  it("AC-2 positive control: the same pollution population remains available when no content flips", async () => {
    const { root, head } = initRepo("rfc0086-ind-ac2-ok-");
    for (let index = 0; index < 72; index += 1) {
      writeGitdirFile(root, `aaa-pollution-${String(index).padStart(3, "0")}`, "p".repeat(64 * 1024));
    }
    writeGitdirFile(root, path.join("zzz-victim", "victim"), `{"innocent":true}\n${"v".repeat(311)}`);
    const preflight = await capture(root);
    const judged = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight,
    });
    expect(judged.exitCode).toBe(0);
    expect((judged.stdout ?? "").trim()).toBe(head);
  });

  it("AC-3: pin coverage is size-independent, content-exact, head-bounded, and aligned with mint eligibility at the probed boundary", async () => {
    const { root } = initRepo("rfc0086-ind-ac3-");
    const specimens: Array<{ rel: string; size: number }> = [
      { rel: "zero", size: 0 },
      { rel: "one", size: 1 },
      { rel: "head-4095", size: 4095 },
      { rel: "head-4096", size: 4096 },
      { rel: "head-4097", size: 4097 },
      { rel: "old-cap-minus-one", size: 65535 },
      { rel: "old-cap-exact", size: 65536 },
      { rel: "old-cap-plus-one", size: 65537 },
      { rel: path.join("nested", "large"), size: 200 * 1024 },
    ];
    const expected = new Map<string, { size: number; sha256: string; headBytes: number }>();
    for (const specimen of specimens) {
      const bytes = Buffer.alloc(specimen.size, 65 + (specimen.size % 23));
      const abs = writeGitdirFile(root, path.join("novel", specimen.rel), bytes);
      expected.set(abs, {
        size: specimen.size,
        sha256: sha256(bytes),
        headBytes: specimen.size <= 4096 ? specimen.size : 128,
      });
    }
    const lockNoise = writeGitdirFile(root, path.join("novel", "noise.lock"), "not mintable consult data");

    const preflight = await capture(root);
    const pins = preflight.fingerprint?.consultPins;
    expect(pins).toBeDefined();
    for (const [abs, want] of expected) {
      const pin = pins?.get(abs);
      expect(pin, `missing capture pin for ${abs}`).toBeDefined();
      expect(pin?.size).toBe(want.size);
      expect(pin?.sha256).toBe(want.sha256);
      expect(pin?.head.length).toBe(want.headBytes);
    }
    expect(pins?.has(lockNoise)).toBe(false);
  });

  it("AC-4: a legitimately oversized packed-refs mints with a whole-content capture pin and resolves packed refs", async () => {
    const { root, head } = initRepo("rfc0086-ind-ac4-packed-");
    const branchStem = `independent-packed-${"long-component".repeat(4)}`;
    for (let index = 0; index < 700; index += 1) {
      git(root, ["update-ref", `refs/heads/${branchStem}-${String(index).padStart(3, "0")}`, head]);
    }
    git(root, ["pack-refs", "--all"]);
    const packedRefs = path.join(root, ".git", "packed-refs");
    const packedBytes = readFileSync(packedRefs);
    expect(packedBytes.length).toBeGreaterThan(65536);

    const preflight = await capture(root);
    const pin = preflight.fingerprint?.consultPins.get(packedRefs);
    expect(pin).toBeDefined();
    expect(pin?.size).toBe(packedBytes.length);
    expect(pin?.sha256).toBe(sha256(packedBytes));
    const branch = `${branchStem}-123`;
    const judged = await verifierGit(root, ["rev-parse", "--verify", "--quiet", branch], {
      preflight,
    });
    expect(judged.exitCode).toBe(0);
    expect((judged.stdout ?? "").trim()).toBe(head);
  });

  it("AC-4 negative control: a file beyond the overlay byte bound still fails the whole mint closed", async () => {
    const { root } = initRepo("rfc0086-ind-ac4-huge-");
    const huge = writeGitdirFile(root, path.join("novel", "beyond-overlay-bound"), "");
    const fd = openSync(huge, "r+");
    try {
      writeSync(fd, Buffer.from("end"), 0, 3, 129 * 1024 * 1024);
    } finally {
      closeSync(fd);
    }
    expect(statSync(huge).size).toBeGreaterThan(128 * 1024 * 1024);

    const preflight = await capture(root);
    const judged = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight,
    });
    expect(judged.exitCode).not.toBe(0);
  });

  it("AC-6: mechanical consult audit finds no payload-arbitrary or authored-oid consult target", () => {
    const source = readFileSync(path.join(__dirname, "../../../src/utils/verifier-git.ts"), "utf8");
    const revParseArrays = [...source.matchAll(/\[[^\]]*"rev-parse"[^\]]*\]/g)].map((match) => match[0]);
    expect(revParseArrays.length).toBeGreaterThan(0);
    const consultedTokens: string[] = [];
    for (const arrayText of revParseArrays) {
      for (const literal of arrayText.matchAll(/"([^"\\]*)"|'([^'\\]*)'|`([^`\\]*)`/g)) {
        consultedTokens.push(literal[1] ?? literal[2] ?? literal[3] ?? "");
      }
    }
    expect(consultedTokens.length).toBeGreaterThan(0);
    const payloadArbitrary = /(^|[/\\])lost-found([/\\]|$)|^lost-found([/\\]|$)/;
    const foreignAdministrative = /(^|[/\\])(objects|modules|worktrees)([/\\]|$)/;
    for (const token of consultedTokens) {
      expect(token).not.toMatch(payloadArbitrary);
      if (!token.startsWith("refs/")) expect(token).not.toMatch(foreignAdministrative);
    }

    // The durable audit must name the invariant and the authority-owned set;
    // otherwise the mechanical scan is an unexplained negative test rather
    // than a documented contract future consult authors can extend safely.
    const reference = readFileSync(path.join(__dirname, "../../../docs/reference/trust-boundary.md"), "utf8");
    expect(reference).toContain("Verdict-bearing consults never address payload-arbitrary positions");
    expect(reference).toContain("HEAD");
    expect(reference).toContain("refs/**");
    expect(reference).toContain("config");
    expect(reference).toContain("packed-refs");
    expect(reference).toContain("commondir");
    expect(reference).toContain("gitdir");
  });
});
