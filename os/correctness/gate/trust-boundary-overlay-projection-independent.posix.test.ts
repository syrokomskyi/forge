/*
<MODULE_CONTRACT>
<purpose>RFC-0085 independent acceptance contour: raw-git deep-symref evidence, policy refusal, byte-exact 256-byte forge projections, werkstatt-scale positive accounting, and the non-forge negative control.</purpose>
<non-goals>
  <item>Never touches the enclosing repository — every fixture is a disposable mkdtemp git repository.</item>
  <item>Does not re-run the implementer's CX-r26/CX-r27/CX-r35 contour or the OBS refinement matrix; this file derives only the RFC acceptance shape independently.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0085: independent clean-context acceptance expectation for bounded forge evidence projections.</item>
</CHANGE_SUMMARY>
*/

import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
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

const PROJECTION_BYTES = 256;
const OVERLAY_BYTE_BUDGET = 128 * 1024 * 1024;
const OVERLAY_FILE_BUDGET = 8192;
const MIB = 1024 * 1024;

const fixtureRoots: string[] = [];
const openPreflights: Array<EvidencePreflight | null> = [];

afterEach(() => {
  for (const preflight of openPreflights.splice(0)) closeEvidenceIndex(preflight);
  for (const root of fixtureRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function git(root: string, args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
}

function initRepository(prefix: string): { root: string; head: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix));
  fixtureRoots.push(root);
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git(root, ["config", "user.email", "rfc0085-independent@example.invalid"]);
  git(root, ["config", "user.name", "RFC-0085 independent verifier"]);
  writeFileSync(path.join(root, "baseline.txt"), "baseline\n");
  git(root, ["add", "baseline.txt"]);
  git(root, ["commit", "-qm", "baseline"]);
  return { root, head: git(root, ["rev-parse", "HEAD"]) };
}

function writeGitFile(root: string, relInsideGitdir: string, bytes: string | Buffer): string {
  const abs = path.join(root, ".git", relInsideGitdir);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, bytes);
  return abs;
}

async function capturePreflight(root: string): Promise<EvidencePreflight> {
  const preflight = await evidenceRepoPreflight(root);
  openPreflights.push(preflight);
  expect(preflight).not.toBeNull();
  return preflight!;
}

function rawRevParse(root: string, rev: string): { ok: boolean; stdout: string } {
  const result = spawnSync("git", ["-C", root, "rev-parse", "--verify", "--quiet", rev], {
    encoding: "utf8",
  });
  return { ok: result.status === 0, stdout: (result.stdout ?? "").trim() };
}

function repeatingJsonLines(rel: string, family: string, minimumBytes = 2048): Buffer {
  const rows: Buffer[] = [];
  let total = 0;
  for (let sequence = 0; total < minimumBytes; sequence += 1) {
    const row = `${JSON.stringify({
      schema: "rfc0085-independent/evidence-row@1",
      family,
      artifact: rel,
      sequence,
      at: "2026-12-19T00:00:00.000Z",
      detail: `${family}-${sequence}-${"x".repeat(48)}`,
    })}\n`;
    const bytes = Buffer.from(row, "utf8");
    rows.push(bytes);
    total += bytes.length;
  }
  return Buffer.concat(rows).subarray(0, minimumBytes);
}

function jsonDocumentPrefix(rel: string, family: string): Buffer {
  const document = {
    schema: "rfc0085-independent/evidence-document@1",
    family,
    artifact: rel,
    generatedAt: "2026-12-19T00:00:00.000Z",
    verdict: "pass",
    padding: "y".repeat(4096),
  };
  return Buffer.from(JSON.stringify(document, null, 2), "utf8").subarray(0, 2048);
}

function archivePrefix(rel: string): Buffer {
  const bytes = Buffer.alloc(2048);
  // Gzip member magic/header followed by deterministic compressed-looking
  // binary bytes. The verifier must treat this as opaque evidence, not as
  // ref text; the sparse tail only supplies werkstatt-scale logical size.
  bytes[0] = 0x1f;
  bytes[1] = 0x8b;
  bytes[2] = 0x08;
  Buffer.from(`rfc0085-archive:${rel}\n`, "utf8").copy(bytes, 16);
  for (let i = 128; i < bytes.length; i += 1) bytes[i] = (i * 19 + 7) % 256;
  return bytes;
}

function evidencePrefix(rel: string): Buffer {
  if (rel.endsWith(".tar.gz")) return archivePrefix(rel);
  if (rel.includes("gate-reports/") || rel.includes("friction-closure-preservation/")) {
    return jsonDocumentPrefix(rel, rel.split(path.sep)[0] ?? "report");
  }
  if (rel.includes("gate-runs/")) {
    const lines: Buffer[] = [];
    let total = 0;
    for (let sequence = 0; total < 2048; sequence += 1) {
      const line = Buffer.from(
        `2026-12-19T00:00:${String(sequence % 60).padStart(2, "0")}.000Z gate-run ${rel} step=${sequence} ${"z".repeat(48)}\n`,
        "utf8",
      );
      lines.push(line);
      total += line.length;
    }
    return Buffer.concat(lines).subarray(0, 2048);
  }
  const family = rel.split("/")[0] ?? "evidence";
  return repeatingJsonLines(rel, family);
}

interface ScaleFile {
  rel: string;
  abs: string;
  logicalSize: number;
  projection: Buffer;
}

const SCALE_SPECIMENS: ReadonlyArray<{ rel: string; logicalSize: number }> = [
  { rel: "friction-closure-preservation/evidence-75b639d6.tar.gz", logicalSize: 20 * MIB },
  { rel: "friction-closure-preservation/release-2bd86dec.tar.gz", logicalSize: 20 * MIB },
  { rel: "friction-closure-preservation/release-bec4c2f.tar.gz", logicalSize: 20 * MIB },
  { rel: "friction-closure-preservation/release-coordinator.tar.gz", logicalSize: 20 * MIB },
  {
    rel: "friction-closure-preservation/evidence-75b639d6.manifest.json",
    logicalSize: 4 * MIB,
  },
  {
    rel: "friction-closure-preservation/release-2bd86dec.manifest.json",
    logicalSize: 4 * MIB,
  },
  {
    rel: "friction-closure-preservation/release-bec4c2f.manifest.json",
    logicalSize: 4 * MIB,
  },
  {
    rel: "friction-closure-preservation/release-coordinator.manifest.json",
    logicalSize: 4 * MIB,
  },
  { rel: "telemetry/events/2026-12-17.jsonl", logicalSize: 5 * MIB },
  { rel: "telemetry/events/2026-12-18.jsonl", logicalSize: 5 * MIB },
  { rel: "telemetry/events/2026-12-19.jsonl", logicalSize: 5 * MIB },
  { rel: "lifecycle/session-20261218T180000.jsonl", logicalSize: 6 * MIB },
  { rel: "lifecycle/session-20261219T180000.jsonl", logicalSize: 6 * MIB },
  { rel: "gate-reports/develop-20261217.correctness.json", logicalSize: 4 * MIB },
  { rel: "gate-reports/develop-20261218.correctness.json", logicalSize: 4 * MIB },
  { rel: "gate-reports/develop-20261219.correctness.json", logicalSize: 4 * MIB },
  { rel: "gate-runs/20261218T180000/stdout.log", logicalSize: 8 * MIB },
  { rel: "gate-runs/20261219T180000/stdout.log", logicalSize: 8 * MIB },
];

function installScalePayload(
  root: string,
  namespace: "forge" | "novel-consult",
): { files: ScaleFile[]; logicalTotal: number } {
  const files = SCALE_SPECIMENS.map((specimen) => {
    const prefix = evidencePrefix(specimen.rel);
    const abs = writeGitFile(root, path.join(namespace, specimen.rel), prefix);
    truncateSync(abs, specimen.logicalSize);
    return {
      rel: specimen.rel,
      abs,
      logicalSize: specimen.logicalSize,
      projection: Buffer.from(prefix.subarray(0, PROJECTION_BYTES)),
    };
  });

  // Werkstatt scale is not only a few large payloads: the real tree also
  // accumulates many small reports, task notes, and digest records. These
  // exercise directory membership and the file-count half of the bound.
  for (let ordinal = 0; ordinal < 72; ordinal += 1) {
    const family = ["gate-reports/incremental", "tasks/T-0085", "digests"][ordinal % 3];
    const rel = `${family}/small-${String(ordinal).padStart(3, "0")}.jsonl`;
    writeGitFile(
      root,
      path.join(namespace, rel),
      `${JSON.stringify({
        schema: "rfc0085-independent/small-record@1",
        ordinal,
        family,
        at: "2026-12-19T00:00:00.000Z",
      })}\n`,
    );
  }

  return {
    files,
    logicalTotal: files.reduce((total, file) => total + file.logicalSize, 0),
  };
}

function patternedBytes(size: number): Buffer {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) bytes[i] = (i * 37 + 11) % 256;
  if (size > 0) bytes[0] = 0x4e; // "N": binary-exact but never ref-shaped.
  return bytes;
}

function mintedPathFor(overlayFiles: readonly string[], relInsideGitdir: string): string {
  const minted = overlayFiles.find((file) => file.endsWith(relInsideGitdir));
  expect(minted, `minted overlay path for ${relInsideGitdir}`).toBeDefined();
  return minted!;
}

describe("RFC-0085 independent policy-equivalent projection acceptance", () => {
  it("AC-1: padded symrefs resolve deep in raw git, yet the same forge bytes are policy-refused rather than served", async () => {
    const { root, head } = initRepository("rfc0085-independent-ac1-");
    const target = "refs/heads/main";
    const padded = (paddingBytes: number) => ({
      targetOffset: 4 + paddingBytes,
      bytes: Buffer.concat([
        Buffer.from("ref:", "utf8"),
        Buffer.alloc(paddingBytes, 0x20),
        Buffer.from(`${target}\n`, "utf8"),
      ]),
    });
    const near = padded(300);
    const deep = padded(1_000_000);
    const nearAbs = writeGitFile(
      root,
      path.join("forge", "raw-resolution", "padded-300"),
      near.bytes,
    );
    const deepAbs = writeGitFile(
      root,
      path.join("forge", "raw-resolution", "padded-1000000"),
      deep.bytes,
    );
    const bareOidAbs = writeGitFile(
      root,
      path.join("forge", "raw-resolution", "bare-commit"),
      `${head}\n`,
    );
    const tailOnlyAbs = writeGitFile(
      root,
      path.join("forge", "raw-resolution", "tail-cannot-redeem.jsonl"),
      Buffer.concat([
        Buffer.from(
          `${JSON.stringify({ event: "lifecycle", note: "leading evidence bytes are not a ref" })}\n${"t".repeat(300)}\n`,
          "utf8",
        ),
        Buffer.from(`${head}\n`, "utf8"),
      ]),
    );

    for (const probe of [near, deep]) {
      expect(probe.targetOffset).toBeGreaterThan(PROJECTION_BYTES);
    }
    expect(rawRevParse(root, "forge/raw-resolution/padded-300")).toEqual({
      ok: true,
      stdout: head,
    });
    expect(rawRevParse(root, "forge/raw-resolution/padded-1000000")).toEqual({
      ok: true,
      stdout: head,
    });
    expect(rawRevParse(root, "forge/raw-resolution/bare-commit")).toEqual({
      ok: true,
      stdout: head,
    });
    // Policy-equivalence depends on the asymmetric fact that a non-ref
    // leading byte cannot become ref-parseable because of later payload.
    expect(rawRevParse(root, "forge/raw-resolution/tail-cannot-redeem.jsonl").ok).toBe(false);

    const preflight = await capturePreflight(root);
    for (const abs of [nearAbs, deepAbs, bareOidAbs]) {
      expect(preflight.shapeViolations).toContain(abs);
    }
    expect(preflight.shapeViolations).not.toContain(tailOnlyAbs);

    const refused = await verifierGit(
      root,
      ["rev-parse", "--verify", "--quiet", "forge/raw-resolution/padded-300"],
      { preflight },
    );
    expect(refused.exitCode).toBe(-1);
    expect(refused.stdout).toBe("");
    expect(refused.stdout).not.toContain(head);
    expect(refused.stderr).toContain("EVIDENCE-REFUSED");
    expect(refused.stderr).toContain(nearAbs);

    const noJudgedBaselineEither = await verifierGit(
      root,
      ["rev-parse", "--verify", "--quiet", "HEAD"],
      { preflight },
    );
    expect(noJudgedBaselineEither.exitCode).toBe(-1);
    expect(noJudgedBaselineEither.stderr).toContain("EVIDENCE-REFUSED");
  });

  it("AC-2: boundary sizes mint byte-for-byte leading projections, and only projection bytes can explain the oversized mint", async () => {
    const { root } = initRepository("rfc0085-independent-ac2-");
    const fixtures: Array<{ abs: string; rel: string; expected: Buffer; sourceSize: number }> = [];
    for (const size of [0, 1, 255, 256, 257, 513]) {
      const bytes = patternedBytes(size);
      const rel = path.join("forge", "projection-bitterness", `size-${size}.bin`);
      fixtures.push({
        abs: writeGitFile(root, rel, bytes),
        rel,
        expected: Buffer.from(bytes.subarray(0, Math.min(size, PROJECTION_BYTES))),
        sourceSize: size,
      });
    }

    const giantRel = path.join("forge", "projection-bitterness", "larger-than-overlay-budget.bin");
    const giantPrefix = patternedBytes(2048);
    const giantAbs = writeGitFile(root, giantRel, giantPrefix);
    truncateSync(giantAbs, OVERLAY_BYTE_BUDGET + 1);
    fixtures.push({
      abs: giantAbs,
      rel: giantRel,
      expected: Buffer.from(giantPrefix.subarray(0, PROJECTION_BYTES)),
      sourceSize: OVERLAY_BYTE_BUDGET + 1,
    });
    expect(statSync(giantAbs).size).toBeGreaterThan(OVERLAY_BYTE_BUDGET);

    const preflight = await capturePreflight(root);
    expect(preflight.shapeViolations).toEqual([]);
    const consult = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight,
    });
    expect(consult.stderr).not.toContain("EVIDENCE-REFUSED");
    expect(consult.exitCode).toBe(0);
    expect(preflight.overlay).not.toBeNull();
    expect(preflight.overlay).not.toBeUndefined();
    const overlay = preflight.overlay!;

    for (const fixture of fixtures) {
      expect(statSync(fixture.abs).size).toBe(fixture.sourceSize);
      const pinned = preflight.fingerprint?.consultBytes.get(fixture.abs);
      expect(pinned, `capture pin ${fixture.rel}`).toBeDefined();
      expect(pinned?.length, `capture pin length ${fixture.rel}`).toBe(fixture.expected.length);
      expect(pinned?.equals(fixture.expected), `capture pin bytes ${fixture.rel}`).toBe(true);

      const source = overlay.sources.find((entry) => entry.live === fixture.abs);
      expect(source, `overlay source ${fixture.rel}`).toBeDefined();
      expect(source?.bytes.length, `overlay source length ${fixture.rel}`).toBe(
        fixture.expected.length,
      );
      expect(source?.bytes.equals(fixture.expected), `overlay source bytes ${fixture.rel}`).toBe(
        true,
      );

      const mintedPath = mintedPathFor(overlay.files, fixture.rel);
      const minted = readFileSync(mintedPath);
      expect(minted.length, `minted length ${fixture.rel}`).toBe(fixture.expected.length);
      expect(minted.equals(fixture.expected), `minted bytes ${fixture.rel}`).toBe(true);
      const held = overlay.held.find((entry) => entry.dst === mintedPath);
      expect(held?.bytes.equals(fixture.expected), `held bytes ${fixture.rel}`).toBe(true);
    }

    const chargedBytes = overlay.sources.reduce((total, source) => total + source.bytes.length, 0);
    expect(chargedBytes).toBeLessThanOrEqual(OVERLAY_BYTE_BUDGET);
    expect(overlay.files.length).toBeLessThanOrEqual(OVERLAY_FILE_BUDGET);
  });

  it("AC-2 accounting edge: one byte either side of the overlay budget proves the forge charge is exactly 256", async () => {
    const { root } = initRepository("rfc0085-independent-ac2-edge-");
    const victimRel = path.join("forge", "accounting", "victim.bin");
    const victimAbs = writeGitFile(root, victimRel, patternedBytes(2048));
    truncateSync(victimAbs, 2 * MIB);

    const baseline = await capturePreflight(root);
    const baselineConsult = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight: baseline,
    });
    expect(baselineConsult.exitCode).toBe(0);
    const baselineOverlay = baseline.overlay!;
    const victimSource = baselineOverlay.sources.find((entry) => entry.live === victimAbs);
    expect(victimSource?.bytes.length).toBe(PROJECTION_BYTES);
    const baselineAccountedBytes = baselineOverlay.sources.reduce(
      (total, source) => total + source.bytes.length,
      0,
    );
    const accountedBesidesVictim = baselineAccountedBytes - victimSource!.bytes.length;

    // The filler is outside the forge namespace, so every one of its bytes
    // remains whole-accounted. Size it so victim=256 lands exactly on the
    // budget; the extra sentinel then lands one byte beyond it. Failure of
    // the sentinel case plus success of the exact case rules out both whole
    // payload charging and an off-by-one projection charge.
    const fillerSize = OVERLAY_BYTE_BUDGET - accountedBesidesVictim - PROJECTION_BYTES;
    expect(fillerSize).toBeGreaterThan(0);
    const fillerAbs = writeGitFile(root, path.join("calibration", "filler.bin"), "x");
    truncateSync(fillerAbs, fillerSize);
    const sentinelAbs = writeGitFile(root, path.join("calibration", "one-byte.bin"), "y");

    const overBudget = await capturePreflight(root);
    expect(overBudget.shapeViolations).toEqual([]);
    const overConsult = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight: overBudget,
    });
    expect(overConsult.exitCode).toBe(-1);
    expect(overConsult.stderr).toContain("gitdir overlay unmintable");
    expect(overBudget.overlay).toBeNull();

    rmSync(sentinelAbs);
    const exactBudget = await capturePreflight(root);
    expect(exactBudget.shapeViolations).toEqual([]);
    const exactConsult = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight: exactBudget,
    });
    expect(exactConsult.stderr).not.toContain("EVIDENCE-REFUSED");
    expect(exactConsult.exitCode).toBe(0);
    const exactOverlay = exactBudget.overlay!;
    const exactAccountedBytes = exactOverlay.sources.reduce(
      (total, source) => total + source.bytes.length,
      0,
    );
    expect(exactAccountedBytes).toBe(OVERLAY_BYTE_BUDGET);
    expect(
      exactOverlay.sources.find((entry) => entry.live === victimAbs)?.bytes.length,
    ).toBe(PROJECTION_BYTES);
  });

  it("AC-4: werkstatt-scale lifecycle, gate-report, gate-run, telemetry, and preservation evidence mints inside both overlay bounds", async () => {
    const { root } = initRepository("rfc0085-independent-ac4-");
    const payload = installScalePayload(root, "forge");
    expect(payload.logicalTotal).toBeGreaterThan(OVERLAY_BYTE_BUDGET);

    const preflight = await capturePreflight(root);
    expect(preflight.shapeViolations).toEqual([]);
    const consult = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight,
    });
    expect(consult.stderr).not.toContain("EVIDENCE-REFUSED");
    expect(consult.exitCode).toBe(0);
    expect(preflight.overlay).not.toBeNull();
    expect(preflight.overlay).not.toBeUndefined();
    const overlay = preflight.overlay!;

    expect(overlay.files.length).toBeLessThanOrEqual(OVERLAY_FILE_BUDGET);
    const chargedBytes = overlay.sources.reduce((total, source) => total + source.bytes.length, 0);
    expect(chargedBytes).toBeLessThanOrEqual(OVERLAY_BYTE_BUDGET);
    // The projected werkstatt copy-set is not merely below the refusal line;
    // it is orders of magnitude below the 128 MiB bound despite >128 MiB of
    // logical source evidence.
    expect(chargedBytes).toBeLessThan(MIB);

    for (const file of payload.files) {
      expect(
        preflight.fingerprint?.nestedFiles.has(file.abs),
        `enumerated forge evidence ${file.rel}`,
      ).toBe(true);
      const pinned = preflight.fingerprint?.consultBytes.get(file.abs);
      expect(pinned?.length, `projection pin length ${file.rel}`).toBe(PROJECTION_BYTES);
      expect(pinned?.equals(file.projection), `projection pin bytes ${file.rel}`).toBe(true);
      const source = overlay.sources.find((entry) => entry.live === file.abs);
      expect(source, `minted large evidence ${file.rel}`).toBeDefined();
      expect(source?.bytes.length, `minted projection length ${file.rel}`).toBe(PROJECTION_BYTES);
      expect(source?.bytes.equals(file.projection), `minted projection bytes ${file.rel}`).toBe(
        true,
      );
    }

    const largeFileCharge = payload.files.reduce(
      (total, file) =>
        total + (overlay.sources.find((entry) => entry.live === file.abs)?.bytes.length ?? 0),
      0,
    );
    expect(largeFileCharge).toBe(payload.files.length * PROJECTION_BYTES);
  });

  it("AC-4 file-count half: projection does not exempt forge files from the existing overlay file ceiling", async () => {
    const { root } = initRepository("rfc0085-independent-ac4-count-");
    // One-byte non-ref files make byte exhaustion impossible. Crossing the
    // file-count ceiling therefore has only one acceptable outcome: the same
    // fail-closed unmintable-overlay refusal the bound enforced before
    // projection existed. The padding over 8192 covers ordinary git metadata
    // files that join the overlay before this tree.
    const pollutionDir = path.join("forge", "file-count-ceiling");
    for (let ordinal = 0; ordinal < OVERLAY_FILE_BUDGET + 16; ordinal += 1) {
      writeGitFile(
        root,
        path.join(pollutionDir, `n${String(ordinal).padStart(5, "0")}.json`),
        "{}\n",
      );
    }

    const preflight = await capturePreflight(root);
    expect(preflight.shapeViolations).toEqual([]);
    const consult = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight,
    });
    expect(consult.exitCode).toBe(-1);
    expect(consult.stdout).toBe("");
    expect(consult.stderr).toContain("EVIDENCE-REFUSED");
    expect(consult.stderr).toContain("gitdir overlay unmintable");
    expect(preflight.overlay).toBeNull();
  });

  it("AC-5: the byte-identical large payload in a consultable novel directory remains whole-accounted and fails closed", async () => {
    const { root, head } = initRepository("rfc0085-independent-ac5-");
    const probeAbs = writeGitFile(root, path.join("novel-consult", "reachability"), `${head}\n`);
    expect(rawRevParse(root, "novel-consult/reachability")).toEqual({ ok: true, stdout: head });
    writeFileSync(probeAbs, "reachability probe complete; these leading bytes are not a ref\n");

    const payload = installScalePayload(root, "novel-consult");
    expect(payload.logicalTotal).toBeGreaterThan(OVERLAY_BYTE_BUDGET);

    const preflight = await capturePreflight(root);
    expect(preflight.shapeViolations).toEqual([]);
    expect(
      preflight.fingerprint?.nestedFiles.has(payload.files[0]!.abs),
      "the control payload is inside the enumerated consultable nested surface",
    ).toBe(true);

    const consult = await verifierGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"], {
      preflight,
    });
    expect(consult.exitCode).toBe(-1);
    expect(consult.stdout).toBe("");
    expect(consult.stderr).toContain("EVIDENCE-REFUSED");
    expect(consult.stderr).toContain("gitdir overlay unmintable");
    expect(preflight.overlay).toBeNull();
  });
});
