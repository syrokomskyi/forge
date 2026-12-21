/* Test fixture helpers for RFC-0087 remediation lifecycle probes. */
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ForgeRuntimeContext } from "../../../src/types.ts";
import { resolveIo } from "../../../src/utils/io.ts";

export async function remediationFixture(prefix: string): Promise<{ root: string; context: ForgeRuntimeContext }> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const io = resolveIo(undefined);
  await mkdir(join(root, "docs/reviews/code/pkg"), { recursive: true });
  await mkdir(join(root, "docs/remediation/events"), { recursive: true });
  await io.exec("git", ["init", "-q"], { cwd: root });
  await io.exec("git", ["config", "user.email", "test@example.invalid"], { cwd: root });
  await io.exec("git", ["config", "user.name", "Forge Test"], { cwd: root });
  const context = { workspaceRoot: root } as ForgeRuntimeContext;
  return { root, context };
}

export function reviewReport(entries: Array<Record<string, unknown>>, suffix = ""): string {
  const obs = entries.map((e) => `  - id: ${e["id"]}\n    findingId: ${e["findingId"]}\n    kind: finding\n    axis: ${e["axis"] ?? "A"}\n    severity: ${e["severity"] ?? "observation"}\n    status: ${e["status"] ?? "deferred"}\n    claim: ${e["claim"]}\n    fix: ${e["fix"]}\n    rootCause: ${e["rootCause"] ?? "shared validation drift"}\n    location:\n      path: ${e["path"] ?? "src/example.ts"}`).join("\n");
  return `---\nreviewId: REVIEW-${suffix || "ONE"}\nrfcId: RFC-0087\ncandidateSha: ${"a".repeat(40)}\nreviewer:\n  skill: fo-review\n  isolation: clean\n  model: test-model\ndate: 2026-12-21\nverdict: approved\nblockLevel: pass\ndiffRange: base...HEAD\nfilesReviewed:\n  - src/example.ts\nfindingsSchema: forge/review-findings@2\nobservations:\n${obs}\n---\n\n# Review\n`;
}

export async function writeReview(root: string, name: string, entries: Array<Record<string, unknown>>, suffix?: string): Promise<string> {
  const rel = `docs/reviews/code/pkg/${name}`;
  await writeFile(join(root, rel), reviewReport(entries, suffix));
  return rel;
}

export function flags(flags: Record<string, string | boolean>): { argv: string[]; flags: Record<string, string | boolean> } {
  return { argv: [], flags };
}
