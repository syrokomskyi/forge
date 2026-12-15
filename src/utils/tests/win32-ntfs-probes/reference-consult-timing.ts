/*
<MODULE_CONTRACT>
<purpose>RFC-0075 probe harness: the measured POSIX reference for the
performance budget — warm no-op judged gitEvidence consult wall time through
the BUILT verifier, plus the bestEffort contrast isolating the judgment
machinery's overhead. Requires the monorepo build; POSIX-only by design
because it is the POSIX reference half of the R10 comparison, not because
the win32 judged channel still carries the retired blanket refusal.
Self-contained apart from the built dist import.</purpose>
<non-goals>
  <item>Never a certification measurement of Windows — windows-2022 numbers come from probe-09 primitive costs plus this harness's POSIX reference, per the approved probe matrix.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0075: initial</item><item>RFC-0079: refresh the stale blanket-refusal rationale for the POSIX-reference skip</item></CHANGE_SUMMARY>
*/
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { emit, makeResult } from "./probe-kit.ts";

interface EvidenceResultLike {
  exitCode: number;
  stdout: string;
  stderr: string;
  trusted: boolean;
}

type GitEvidenceFn = (
  repoRoot: string,
  args: string[],
  opts?: { mode?: "judged" | "bestEffort"; timeoutMs?: number },
) => Promise<EvidenceResultLike>;

function percentile(samples: number[], q: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!;
}

async function main(): Promise<void> {
  const probeDir = path.dirname(fileURLToPath(import.meta.url));
  // probe dir = packages/forge/src/utils/tests/win32-ntfs-probes → package root is 4 up.
  const packageRoot = path.resolve(probeDir, "..", "..", "..", "..");
  const distGit = pathToFileURL(path.join(packageRoot, "dist", "os", "flow", "git.js")).href;

  if (process.platform === "win32") {
    emit(
      makeResult(
        "reference-consult-timing",
        1,
        { skipped: "POSIX reference half of the R10 comparison — the win32 measurement uses the live judged channel" },
        ["win32-run-inapplicable"],
      ),
    );
    return;
  }

  let gitEvidence: GitEvidenceFn;
  try {
    const mod = (await import(distGit)) as { gitEvidence: GitEvidenceFn };
    gitEvidence = mod.gitEvidence;
  } catch (error) {
    emit(
      makeResult("reference-consult-timing", 1, { distImportError: String(error) }, [
        "dist-unavailable — this harness requires the monorepo build (pnpm -r run build)",
      ]),
    );
    return;
  }

  const repo = mkdtempSync(path.join(os.tmpdir(), "wprobe-refrepo-"));
  try {
    const git = (args: string[]): void => {
      execFileSync("git", args, { cwd: repo, stdio: "ignore" });
    };
    git(["init", "-q"]);
    git(["config", "user.name", "probe"]);
    git(["config", "user.email", "probe@example.invalid"]);
    mkdirSync(path.join(repo, "sub"), { recursive: true });
    for (let i = 0; i < 20; i++) {
      writeFileSync(path.join(repo, "sub", `f${i}.txt`), `content-${i}\n`);
    }
    writeFileSync(path.join(repo, "README.md"), "probe repo\n");
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "fixture"]);
    for (let c = 0; c < 3; c++) {
      writeFileSync(path.join(repo, "README.md"), `probe repo ${c}\n`);
      git(["commit", "-q", "-am", `commit-${c}`]);
    }

    const consultArgs = ["status", "--porcelain", "-z"];
    const iterations = 50;

    // Warm the machinery (module-level caches, git binary resolution).
    for (let i = 0; i < 5; i++) await gitEvidence(repo, consultArgs);

    const judged: number[] = [];
    let judgedFailures = 0;
    for (let i = 0; i < iterations; i++) {
      const start = performance.now();
      const r = await gitEvidence(repo, consultArgs);
      judged.push(performance.now() - start);
      if (r.exitCode !== 0 || !r.trusted) judgedFailures++;
    }

    const bestEffort: number[] = [];
    for (let i = 0; i < iterations; i++) {
      const start = performance.now();
      await gitEvidence(repo, consultArgs, { mode: "bestEffort" });
      bestEffort.push(performance.now() - start);
    }

    emit(
      makeResult("reference-consult-timing", 1, {
        fixtureShape: { files: 21, commits: 4 },
        consultArgv: consultArgs.join(" "),
        iterations,
        warmJudgedConsultMs: {
          p50: percentile(judged, 0.5),
          p95: percentile(judged, 0.95),
          mean: judged.reduce((a, b) => a + b, 0) / judged.length,
          min: Math.min(...judged),
          max: Math.max(...judged),
        },
        bestEffortConsultMs: {
          p50: percentile(bestEffort, 0.5),
          p95: percentile(bestEffort, 0.95),
          mean: bestEffort.reduce((a, b) => a + b, 0) / bestEffort.length,
        },
        judgmentMachineryOverheadMs: {
          p50: percentile(judged, 0.5) - percentile(bestEffort, 0.5),
          p95: percentile(judged, 0.95) - percentile(bestEffort, 0.95),
        },
        judgedFailures,
      }, []),
    );
  } finally {
    try {
      rmSync(repo, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* runner-local noise */
    }
  }
}

await main();
