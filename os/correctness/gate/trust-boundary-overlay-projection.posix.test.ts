/*
<MODULE_CONTRACT>
<purpose>RFC-0085 trust-boundary proof: nested forge-namespace overlay files are policy-equivalent bounded projections, while non-forge consult surfaces keep whole-file accounting.</purpose>
<non-goals>
  <item>Never touches the enclosing repository — all fixtures are mkdtemp repos.</item>
  <item>No CX-r26/CX-r27/CX-r35 regression rewrites — those suites stay the independent adversarial contour.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0085: initial policy-equivalent projection acceptance contour.</item>
</CHANGE_SUMMARY>
*/

import { execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  truncateSync,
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

const git = (root: string, args: string[], env?: NodeJS.ProcessEnv) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8", env }).trim();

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

function writeForgeFile(root: string, rel: string, bytes: string | Buffer): string {
  const abs = path.join(root, ".git", "forge", rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, bytes);
  return abs;
}

function directResolve(root: string, rev: string): { ok: boolean; stdout: string } {
  const r = spawnSync("git", ["-C", root, "rev-parse", "--verify", "--quiet", rev], {
    encoding: "utf8",
  });
  return { ok: r.status === 0, stdout: (r.stdout ?? "").trim() };
}

describe("RFC-0085 policy-equivalent forge evidence projections", () => {
  it("AC-1: raw git has no 256-byte cap, while verifier policy refuses ref-shaped forge content", async () => {
    const { root, head } = initRepo("rfc0085-window-");
    const valid = writeForgeFile(root, "valid", `${head}\n`);
    const validSymref = writeForgeFile(root, "valid-symref", "ref: refs/heads/main\n");
    const paddedSymref = writeForgeFile(
      root,
      "padded-symref",
      `ref:${" ".repeat(1_000_000)}refs/heads/main\n`,
    );
    writeForgeFile(root, "evidence-json", `${JSON.stringify({ kind: "gate-report" })}\n`);
    writeForgeFile(root, "empty", "");
    writeForgeFile(root, "malformed", "not-a-ref-or-oid\n");

    // Falsification fixture for RFC-0084: raw git reads past byte 256.
    expect(directResolve(root, "forge/valid")).toEqual({ ok: true, stdout: head });
    expect(directResolve(root, "forge/valid-symref")).toEqual({ ok: true, stdout: head });
    expect(directResolve(root, "forge/padded-symref")).toEqual({ ok: true, stdout: head });
    for (const name of ["evidence-json", "empty", "malformed"]) {
      expect(directResolve(root, `forge/${name}`).ok, name).toBe(false);
    }

    // The raw divergence is irrelevant to a judged child: ref-shaped
    // forge content is already attacker-shaped under CX-r26/CX-r27.
    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    for (const abs of [valid, validSymref, paddedSymref]) {
      expect(p!.shapeViolations).toContain(abs);
    }
    const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "forge/valid"], {
      preflight: p,
    });
    expect(r.exitCode).toBe(-1);
    expect(r.stderr).toContain("EVIDENCE-REFUSED");
  });

  it("AC-2/AC-4: a werkstatt-scale forge evidence file mints exactly its 256-byte projection", async () => {
    const { root } = initRepo("rfc0085-projection-");
    const largeRel = path.join("lifecycle", "large.json");
    const large = writeForgeFile(root, largeRel, '{"kind":"lifecycle","payload":"');
    truncateSync(large, 129 * 1024 * 1024);
    const small = writeForgeFile(root, "small.json", JSON.stringify({ ok: true }));

    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight: p,
    });
    expect(r.stderr).not.toContain("EVIDENCE-REFUSED");
    expect(r.exitCode).toBe(0);
    expect(p!.overlay).not.toBeNull();
    expect(p!.overlay).not.toBeUndefined();

    const overlay = p!.overlay!;
    const largeSource = overlay.sources.find((s) => s.live === large);
    const smallSource = overlay.sources.find((s) => s.live === small);
    expect(largeSource?.bytes.length).toBe(256);
    expect(smallSource?.bytes.length).toBe(readFileSync(small).length);

    const largeDst = overlay.files.find((f) => f.endsWith(path.join("forge", largeRel)));
    expect(largeDst).toBeDefined();
    const minted = readFileSync(largeDst!);
    expect(minted.length).toBe(256);
    expect(minted.equals(largeSource!.bytes)).toBe(true);
    expect(minted.subarray(0, 28).toString("utf8")).toBe('{"kind":"lifecycle","payload');
  });

  it("AC-5: the same large payload outside the forge namespace keeps whole-file accounting and fails the overlay bound", async () => {
    const { root } = initRepo("rfc0085-control-");
    const novel = path.join(root, ".git", "novel", "large.bin");
    mkdirSync(path.dirname(novel), { recursive: true });
    writeFileSync(novel, "x");
    truncateSync(novel, 129 * 1024 * 1024);

    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight: p,
    });
    expect(r.exitCode).toBe(-1);
    expect(r.stderr).toContain("gitdir overlay unmintable");
  });

  it("AC-2 boundary: 255/256/257-byte forge evidence mints whole at 256 or below, projected above", async () => {
    const { root } = initRepo("rfc0085-boundary-");
    const make = (rel: string, size: number) => {
      const abs = writeForgeFile(root, rel, "x".repeat(size));
      return abs;
    };
    const f255 = make("b255.json", 255);
    const f256 = make("b256.json", 256);
    const f257 = make("b257.json", 257);

    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight: p,
    });
    expect(r.exitCode).toBe(0);
    const overlay = p!.overlay!;
    const len = (abs: string) => overlay.sources.find((s) => s.live === abs)?.bytes.length;
    expect(len(f255)).toBe(255);
    expect(len(f256)).toBe(256);
    expect(len(f257)).toBe(256);
  });

  it("AC-4 werkstatt shape: lifecycle, gate-report, and telemetry evidence files all project within the bound", async () => {
    const { root } = initRepo("rfc0085-werkstatt-");
    const rels = [
      path.join("lifecycle", "sess-1.json"),
      path.join("gate-reports", "report-1.json"),
      path.join("telemetry", "events-1.jsonl"),
    ];
    const abses = rels.map((rel) => {
      const abs = writeForgeFile(root, rel, `{"kind":"${rel.split(path.sep)[0]}","payload":"`);
      truncateSync(abs, 3 * 1024 * 1024);
      return abs;
    });

    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight: p,
    });
    expect(r.exitCode).toBe(0);
    for (const abs of abses) {
      expect(p!.fingerprint?.consultBytes.get(abs)?.length).toBe(256);
    }
  });

  it("OBS-A negative: lock-bookkeeping artifacts carrying a valid oid never mint and never resolve", async () => {
    const { root, head } = initRepo("rfc0085-locks-");
    const names = [
      "evidence-consult.lock.heartbeat.abcdef",
      "evidence-consult.lock.released.abcdef",
      path.join("evidence-consult.lock.break.3", "ordering"),
      "evidence-consult.lock.break-in-progress.abcdef",
      "evidence-consult.lock.tomb.1234.1700000000000",
    ];
    const abses = names.map((rel) => writeForgeFile(root, rel, `${head}\n`));

    // Raw git DOES resolve these nested pseudo-ref names — the divergence
    // is exactly why the overlay must never copy them.
    expect(directResolve(root, "forge/evidence-consult.lock.heartbeat.abcdef")).toEqual({
      ok: true,
      stdout: head,
    });

    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight: p,
    });
    expect(r.exitCode).toBe(0);

    const overlay = p!.overlay!;
    for (const abs of abses) {
      expect(overlay.sources.some((s) => s.live === abs), abs).toBe(false);
    }
    const consult = await verifierGit(
      root,
      ["rev-parse", "--verify", "--quiet", "forge/evidence-consult.lock.heartbeat.abcdef"],
      { preflight: p },
    );
    expect(consult.stdout.trim()).toBe("");
    expect(consult.exitCode).not.toBe(0);
  });

  it("OBS-B negative: non-mintable files never consume the forge projection pin budget", async () => {
    const { root } = initRepo("rfc0085-pinbudget-");
    const skipped = [
      writeForgeFile(root, "d0000.lock", "x".repeat(256)),
      writeForgeFile(root, path.join("objects", "planted"), "x".repeat(256)),
      writeForgeFile(root, path.join("hooks", "planted"), "x".repeat(256)),
      writeForgeFile(root, "evidence-consult.lock.heartbeat.abcdef", "x".repeat(256)),
    ];
    const target = writeForgeFile(root, path.join("lifecycle", "target.json"), '{"ok":true');
    truncateSync(target, 1024 * 1024);

    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    const consultBytes = p!.fingerprint!.consultBytes;
    for (const abs of skipped) {
      expect(consultBytes.has(abs), abs).toBe(false);
    }
    // The mintable target is always byte-pinned — the precondition the
    // budget-pollution mmap-flip exploit depended on cannot recur.
    expect(consultBytes.get(target)?.length).toBe(256);
    const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight: p,
    });
    expect(r.exitCode).toBe(0);
  });

  it("OBS-D consistency matrix: capture-pin presence equals overlay-mint presence across adversarial path shapes", async () => {
    const { root } = initRepo("rfc0085-matrix-");
    // [rel, expectPinnedAndMinted] — innocent non-ref content everywhere
    // so nothing refuses; the matrix audits eligibility alignment, and
    // the CX suites own the ref-shaped refusal half.
    const shapes: Array<[string, boolean]> = [
      ["plain.json", true],
      [path.join("a", "b", "c", "deep.json"), true],
      ["x.lock", false],
      [path.join("deep", "deeper", "x.lock"), false],
      ["evidence-consult.lock.heartbeat.abcdef", false],
      ["evidence-consult.lock.released.abcdef", false],
      ["evidence-consult.lock.tomb.1234.1700000000000", false],
      [path.join("evidence-consult.lock.break.3", "ordering"), false],
      ["evidence-consult.lock.heartbeat.abcdef.tmp", false],
      [path.join("objects", "planted"), false],
      [path.join("deep", "objects", "planted"), false],
      [path.join("hooks", "planted"), false],
      [path.join("logs", "planted"), false],
      // OBS-D shapes: gitdir-structural narrowing must never apply to
      // evidence data — nothing beneath a worktrees-named tree mints.
      [path.join("worktrees", "fakeid", "evil"), false],
      [path.join("worktrees", "fakeid", "HEAD"), false],
      [path.join("worktrees", "fakeid", "commondir"), false],
      [path.join("worktrees", "fakeid", "nested", "deep"), false],
      [path.join("sub", "worktrees", "fakeid", "evil"), false],
      // OBS-G shapes: the opaque authority cache never pins and never
      // mints in any layout — it is not evidence at all (RFC-0076).
      [path.join("authority", "cached-file"), false],
      [path.join("authority", "nested", "deep"), false],
      // Leaf files merely NAMED like skipped dirs/names mint normally —
      // the exclusions are directory-segment and suffix rules only.
      [path.join("leafnames", "worktrees"), true],
      [path.join("leafnames", "objects"), true],
      [path.join("leafnames", "authority"), true],
      // Nested bookkeeping names outside the first segment stay fully
      // scrutinized and minted (the carve-out is positional).
      [path.join("subdir", "x.lock.heartbeat.abc"), true],
    ];
    const abses = new Map<string, string>();
    for (const [rel] of shapes) {
      abses.set(rel, writeForgeFile(root, rel, `{"shape":"${rel}","pad":"${"y".repeat(220)}`));
    }

    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    expect(p!.shapeViolations).toEqual([]);
    const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight: p,
    });
    expect(r.exitCode).toBe(0);
    const consultBytes = p!.fingerprint!.consultBytes;
    const overlay = p!.overlay!;
    for (const [rel, expected] of shapes) {
      const abs = abses.get(rel)!;
      const pinned = consultBytes.has(abs);
      const minted = overlay.sources.some((s) => s.live === abs);
      expect(pinned, `pin ${rel}`).toBe(expected);
      expect(minted, `mint ${rel}`).toBe(expected);
      expect(pinned, `aligned ${rel}`).toBe(minted);
    }
  });

  it(
    "OBS-D exhaustion regression: 8300 never-minted pollution files cannot starve a mintable victim's pin",
    async () => {
      const { root } = initRepo("rfc0085-exhaust-");
      const pad = "z".repeat(256);
      const pollutionDir = path.join(root, ".git", "forge", "worktrees", "pollution");
      mkdirSync(pollutionDir, { recursive: true });
      // The exact OBS-D vector: enough files to exhaust the exactly-sized
      // 2 MiB budget 8192×256 were any of them still pin-eligible.
      for (let i = 0; i < 8300; i += 1) {
        writeFileSync(path.join(pollutionDir, `p${i}`), pad);
      }
      const victim = writeForgeFile(
        root,
        path.join("zzvictim", "deep", "victim.json"),
        `{"victim":true,"pad":"${pad}`,
      );

      const p = await evidenceRepoPreflight(root);
      held.push(p);
      expect(p).not.toBeNull();
      const consultBytes = p!.fingerprint!.consultBytes;
      expect(consultBytes.get(victim)?.length).toBe(256);
      expect(consultBytes.has(path.join(pollutionDir, "p0"))).toBe(false);
      expect(consultBytes.has(path.join(pollutionDir, "p8299"))).toBe(false);
      const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
        preflight: p,
      });
      expect(r.stderr).not.toContain("EVIDENCE-REFUSED");
      expect(r.exitCode).toBe(0);
      expect(p!.overlay).not.toBeNull();
      expect(p!.overlay!.sources.some((s) => s.live === victim)).toBe(true);
    },
    120_000,
  );

  it("OBS-G linked-worktree consistency: authority, bookkeeping, and worktrees shapes neither pin nor mint across both forge roots", async () => {
    const { root } = initRepo("rfc0085-linkedmain-");
    const wtRoot = mkdtempSync(path.join(os.tmpdir(), "rfc0085-linkedwt-"));
    tmpdirs.push(wtRoot);
    git(root, ["worktree", "add", wtRoot, "-b", "wtbranch"]);
    // The own metadir of the linked worktree — `<main>/.git/worktrees/<id>`.
    const metadir = readFileSync(path.join(wtRoot, ".git"), "utf8")
      .trim()
      .replace(/^gitdir:\s*/, "");
    const metaForge = path.join(metadir, "forge");
    const plantMeta = (rel: string, bytes: string) => {
      const abs = path.join(metaForge, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, bytes);
      return abs;
    };
    const pad = `{"pad":"${"y".repeat(220)}"}`;
    const metaShapes: Array<[string, boolean]> = [
      [path.join("authority", "cached-file"), false],
      ["evidence-consult.lock.heartbeat.abcdef", false],
      [path.join("worktrees", "fakeid", "evil"), false],
      [path.join("lifecycle", "meta-evidence.json"), true],
    ];
    const metaAbses = metaShapes.map(([rel]) => [rel, plantMeta(rel, pad)] as const);
    const commonEvidence = writeForgeFile(root, path.join("lifecycle", "common.json"), pad);

    // A clean linked worktree's first judged consult drifts once — the
    // evidence-consult lock's own first creation inside the armed window
    // — and succeeds on the next consult (pre-existing honest-flux
    // behavior, fail-closed direction). Absorb it before measuring.
    const warm = await evidenceRepoPreflight(wtRoot);
    await verifierGit(wtRoot, ["rev-parse", "--verify", "--quiet", "HEAD"], { preflight: warm });
    closeEvidenceIndex(warm);

    const p = await evidenceRepoPreflight(wtRoot);
    held.push(p);
    expect(p).not.toBeNull();
    expect(p!.shapeViolations).toEqual([]);
    const r = await verifierGit(wtRoot, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight: p,
    });
    expect(r.stderr).not.toContain("EVIDENCE-REFUSED");
    expect(r.exitCode).toBe(0);
    const consultBytes = p!.fingerprint!.consultBytes;
    const overlay = p!.overlay!;
    for (const [rel, expected] of metaShapes) {
      const abs = metaAbses.find(([rr]) => rr === rel)![1];
      const pinned = consultBytes.has(abs);
      const minted = overlay.sources.some((s) => s.live === abs);
      expect(pinned, `pin meta ${rel}`).toBe(expected);
      expect(minted, `mint meta ${rel}`).toBe(expected);
    }
    // The common gitdir forge root keeps ordinary evidence semantics in
    // the linked layout too.
    expect(consultBytes.has(commonEvidence)).toBe(true);
    expect(overlay.sources.some((s) => s.live === commonEvidence)).toBe(true);
  });

  it("OBS-B flip regression: an in-place capture→mint content flip of a pinned forge victim refuses the consult", async () => {
    const { root, head } = initRepo("rfc0085-flip-");
    const victim = writeForgeFile(
      root,
      path.join("lifecycle", "flip-target.json"),
      `{"innocent":true,"pad":"${"q".repeat(300)}`,
    );

    const p = await evidenceRepoPreflight(root);
    held.push(p);
    expect(p).not.toBeNull();
    // In-place same-length overwrite of the leading bytes with a valid
    // oid — the exploit's load-bearing step. Whether or not the platform
    // preserves ctime under this write, the capture→mint byte-pin compare
    // is the layer that must never serve the flipped bytes as baseline.
    const fd = openSync(victim, "r+");
    try {
      writeSync(fd, Buffer.from(`${head}\n`, "utf8"), 0, 41, 0);
    } finally {
      closeSync(fd);
    }
    const r = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight: p,
    });
    expect(r.exitCode).toBe(-1);
    expect(r.stderr).toContain("EVIDENCE-REFUSED");
  });
});
