/*
<MODULE_CONTRACT>
<purpose>RFC-0107 rfc.review.surface-hash handler — prints the canonical
implementation-surface content hash of a tree spec so every review path binds
the same mechanical oracle. Read-only end to end.</purpose>
<non-goals><item>No freshness verdicts, no writes, no working-tree evaluation.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0107: initial handler</item>
</CHANGE_SUMMARY>
*/

import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
} from "../../../src/types.ts";
import { implementationSurfaceHash, reviewsDirFor } from "../implementation-surface-hash.ts";
import { createOriginGit } from "../verification-origin.ts";

interface ReviewSurfaceHashData {
  command: "rfc.review.surface-hash";
  contract: "forge/review-surface-hash@1";
  status: "pass" | "fail";
  tree: string;
  surfaceHash?: string;
  error?: string;
  fixHint?: string;
}

export async function runRfcReviewSurfaceHash(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<ReviewSurfaceHashData>> {
  const { workspaceRoot } = context;
  const treeFlag = input.flags["tree"];
  const tree = typeof treeFlag === "string" && treeFlag.trim() !== "" ? treeFlag.trim() : "HEAD";
  const reviewsDir = reviewsDirFor(workspaceRoot);

  const git = createOriginGit(workspaceRoot);
  const hash = await implementationSurfaceHash(git, tree, reviewsDir);
  if (hash === null) {
    return {
      data: {
        command: "rfc.review.surface-hash",
        contract: "forge/review-surface-hash@1",
        status: "fail",
        tree,
        error: `${tree}: tree spec is unreadable — the surface hash is unverifiable, never empty-by-default`,
        fixHint: "pass --tree with a resolvable git revision (default HEAD); an unverifiable hash must never be recorded as evidence",
      },
      exitCode: 1,
      summary: "rfc.review.surface-hash: unverifiable tree",
    };
  }
  return {
    data: {
      command: "rfc.review.surface-hash",
      contract: "forge/review-surface-hash@1",
      status: "pass",
      tree,
      surfaceHash: hash,
    },
    exitCode: 0,
    summary: `rfc.review.surface-hash: ${tree} → ${hash.slice(0, 12)}…`,
  };
}
