/*
<MODULE_CONTRACT>
<purpose>RFC-0096 probe scaffolding: an OriginGit wrapper that passes every
consult through to the real implementation while counting argv shapes, so the
batched-scan probes can assert constant process counts independent of N.</purpose>
<non-goals><item>No production code — test scaffolding only.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0096: counting wrapper</item>
</CHANGE_SUMMARY>
*/

import type { OriginGit } from "../verification-origin.ts";

export interface ConsultCounts {
  revList: number;
  /** Per-commit `log -1` reads — the legacy claim-scan shape. */
  perCommitClaims: number;
  /** Batched `log` reads carrying the RFC-0096 claims format. */
  batchedClaims: number;
  /** Batched `log` reads carrying the RFC-0096 delta format. */
  batchedDeltas: number;
  /** Per-commit `diff --name-status` reads — the legacy delta-scan shape. */
  perCommitDiffs: number;
  shows: number;
  showManyConsults: number;
  other: number;
}

export function emptyCounts(): ConsultCounts {
  return { revList: 0, perCommitClaims: 0, batchedClaims: 0, batchedDeltas: 0, perCommitDiffs: 0, shows: 0, showManyConsults: 0, other: 0 };
}

function classify(argv: string[], counts: ConsultCounts): void {
  if (argv[0] === "rev-list") { counts.revList += 1; return; }
  if (argv[0] === "log" && argv.includes("-1")) { counts.perCommitClaims += 1; return; }
  if (argv[0] === "log") {
    const format = argv.find((a) => a.startsWith("--format=")) ?? "";
    if (format.includes("%x1e%H%x1f%P") || argv.includes("--name-status")) { counts.batchedDeltas += 1; return; }
    if (format.includes("%x1e%H%x1f%s")) { counts.batchedClaims += 1; return; }
    counts.other += 1;
    return;
  }
  if (argv[0] === "diff" && argv.includes("--name-status")) { counts.perCommitDiffs += 1; return; }
  if (argv[0] === "show") { counts.shows += 1; return; }
  counts.other += 1;
}

/** Pass-through OriginGit that counts consult shapes. `refuseBatch` makes every batched read fail, forcing the fallback path. */
export function countingGit(git: OriginGit, counts: ConsultCounts, opts: { refuseBatch?: boolean } = {}): OriginGit {
  return {
    ...git,
    run: async (argv: string[]) => {
      classify(argv, counts);
      if (opts.refuseBatch === true && argv[0] === "log" && !argv.includes("-1")) {
        const format = argv.find((a) => a.startsWith("--format=")) ?? "";
        if (format.includes("%x1e%H%x1f")) return null;
      }
      return git.run(argv);
    },
    showMany: git.showMany === undefined ? undefined : async (specs: string[]) => {
      counts.showManyConsults += 1;
      return git.showMany!(specs);
    },
  } as OriginGit;
}
