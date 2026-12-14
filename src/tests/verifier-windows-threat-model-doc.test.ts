/*
<MODULE_CONTRACT>
<purpose>RFC-0075 AC-7: behavioral validation of the Windows evidence-verifier
threat model document — parses the forge/verifier-windows-threat-model@1
matrix and validates its structural contract: exactly one matrix block, every
row evidence-backed by committed probe documents, every unbound row carrying
a fully-formed residual, and the document sections the RFC requires.</purpose>
<non-goals><item>Never validates the verifier implementation — the document contract only.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0075: initial</item></CHANGE_SUMMARY>
*/
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

const DOC_PATH = path.resolve(__dirname, "..", "..", "docs", "reference", "verifier-windows-threat-model.md");
const PROBE_DIR = path.resolve(__dirname, "..", "utils", "tests", "win32-ntfs-probes");

interface MatrixRow {
  id: string;
  posixMechanism: string;
  seam: unknown;
  attackClass: unknown;
  windowsBinding: string | null;
  probeEvidence?: string[];
  residual?: { attack: string; reason: string; verdictImpact: string } | null;
  escalation?: string;
}

function loadMatrix(): { rows: MatrixRow[]; doc: string; raw: Record<string, unknown> } {
  const doc = readFileSync(DOC_PATH, "utf8");
  const blocks = [...doc.matchAll(/```yaml\n(schema: forge\/verifier-windows-threat-model@1[\s\S]*?)```/g)];
  expect(blocks.length).toBe(1);
  const raw = parseYaml(blocks[0]![1]!) as Record<string, unknown>;
  return { rows: raw["rows"] as MatrixRow[], doc, raw };
}

/** Evidence paths in the matrix are probe-leg relative; resolve them inside
 * the committed evidence run directories. */
function evidenceFileExists(rel: string): boolean {
  const evidenceRoot = path.join(PROBE_DIR, "evidence");
  if (!existsSync(evidenceRoot)) return false;
  for (const runDir of readdirSafe(evidenceRoot)) {
    if (existsSync(path.join(evidenceRoot, runDir, rel))) return true;
  }
  return false;
}

function readdirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

describe("verifier-windows-threat-model document", () => {
  it("exists and carries exactly one schema-marked matrix block", () => {
    expect(existsSync(DOC_PATH)).toBe(true);
    const { raw } = loadMatrix();
    expect(raw["schema"]).toBe("forge/verifier-windows-threat-model@1");
  });

  it("documents the real verifier seams in the inventory", () => {
    const { doc } = loadMatrix();
    for (const seam of [
      "gitEvidence",
      "verifierGit",
      "verifierScratchGit",
      "evidenceRepoPreflight",
      "armEvidenceWindowWatch",
      "spawnCaptured",
      "mintEvidenceGitdirOverlay",
      "evidence-lock",
    ]) {
      expect(doc).toContain(seam);
    }
  });

  it("every row names posix mechanism, seam, attack class, and probe evidence", () => {
    const { rows } = loadMatrix();
    expect(rows.length).toBeGreaterThanOrEqual(10);
    for (const row of rows) {
      expect(row.id, "row id").toBeTruthy();
      expect(row.posixMechanism, `${row.id} posixMechanism`).toBeTruthy();
      expect(row.seam, `${row.id} seam`).toBeTruthy();
      expect(row.attackClass, `${row.id} attackClass`).toBeTruthy();
      expect(Array.isArray(row.probeEvidence), `${row.id} probeEvidence array`).toBe(true);
      expect(row.probeEvidence!.length, `${row.id} probeEvidence non-empty`).toBeGreaterThan(0);
    }
  });

  it("every cited probe evidence file is committed immutably", () => {
    const { rows } = loadMatrix();
    for (const row of rows) {
      for (const ev of row.probeEvidence ?? []) {
        expect(evidenceFileExists(ev), `${row.id} cites missing evidence ${ev}`).toBe(true);
      }
    }
  });

  it("every row without a windows binding carries a fully-formed residual or an explicit redesign/redesignDirection", () => {
    const rows = loadMatrix().rows as Array<MatrixRow & { redesignDirection?: string; windowsFacts?: string }>;
    for (const row of rows) {
      if (row.windowsBinding) continue;
      const hasResidual = row.residual != null && Boolean(row.residual.attack) && Boolean(row.residual.reason) && Boolean(row.residual.verdictImpact);
      const hasRedesign = Boolean((row as { redesignDirection?: string }).redesignDirection);
      expect(
        hasResidual || hasRedesign,
        `${row.id} is unbound but carries neither residual nor redesign direction`,
      ).toBe(true);
    }
  });

  it("residuals name attack, platform reason, and verdict impact", () => {
    const { rows } = loadMatrix();
    const residuals = rows.filter((r) => r.residual != null);
    expect(residuals.length).toBeGreaterThan(0);
    for (const row of residuals) {
      expect(row.residual!.attack.length).toBeGreaterThan(20);
      expect(row.residual!.reason.length).toBeGreaterThan(20);
      expect(row.residual!.verdictImpact.length).toBeGreaterThan(20);
    }
  });

  it("addresses sharing-mode semantics and FILE_SHARE_DELETE implications", () => {
    const { doc } = loadMatrix();
    expect(doc).toMatch(/FILE_SHARE_DELETE|fully shared|sharing mode/i);
  });

  it("fixes the filesystem policy and performance budget sections on evidence", () => {
    const { doc } = loadMatrix();
    expect(doc).not.toMatch(/UNRESOLVED-EVIDENCE/);
    expect(doc).toContain("NTFS");
    expect(doc).toContain("warmConsultP95Ms");
    expect(doc).toMatch(/windows-2022/);
  });

  it("carries the operator escalations the RFC anticipates", () => {
    const { rows } = loadMatrix();
    const escalations = rows.filter((r) => r.escalation === "operator-decision-required");
    expect(escalations.length).toBeGreaterThanOrEqual(1);
  });
});
