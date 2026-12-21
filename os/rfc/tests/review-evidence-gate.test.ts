/*
<MODULE_CONTRACT>
<purpose>RFC-0081 AC-1/AC-3 — a branch delta carrying only a new draft RFC artifact,
friction entries, review reports, and exact generated indexes reports no required
review; the same artifact paired with a non-exempt implementation surface is still
detected.</purpose>
<non-goals><item>Receipt freshness and terminal-artifact classes stay in ../review-evidence-gate.test.ts.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0081: narrowed detection probes</item></CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";

import type { OriginGit } from "../verification-origin.ts";
import { detectRfcImplementationIds } from "../review-evidence-gate.ts";

function gitFor(diff: string, commits: string[] = ["docs: drafting bookkeeping"]): OriginGit {
  return {
    run: async (args: string[]) => {
      if (args[0] === "rev-list") return `${String(1).padStart(40, "0")}\n`;
      if (args[0] === "log") {
        const message = commits[0]!;
        return `${message}\x1f\x1f\x1f\x1f${message}`;
      }
      if (args[0] === "diff" && args[1] === "--name-only") return diff;
      if (args[0] === "diff" && args[1] === "--name-status") return "";
      if (args[0] === "ls-tree") return "\n";
      return null;
    },
  };
}

describe("detectRfcImplementationIds narrowed surface (RFC-0081)", () => {
  it("AC-1: draft artifact + frictions + reviews + generated indexes require no review", async () => {
    const res = await detectRfcImplementationIds(
      gitFor(
        "docs/rfcs/rfc-0099-draft-thing.md\n" +
          "docs/frictions/2026-12-16-note.yaml\n" +
          "docs/reviews/code/forge/review-2026-12-16-10-30-forge.md\n" +
          "docs/rfcs/index.yaml\n" +
          "docs/rfcs/verification/rfc-0099.generated.yaml\n",
      ),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual([]);
    expect(res.unverifiable).toBe(false);
  });

  it("AC-3: the same artifact with a non-exempt implementation path is still detected", async () => {
    const res = await detectRfcImplementationIds(
      gitFor(
        "docs/rfcs/rfc-0099-draft-thing.md\n" +
          "docs/frictions/2026-12-16-note.yaml\n" +
          "packages/forge/os/flow/git.ts\n",
      ),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual(["RFC-0099"]);
  });

  it("AC-1 negative control: implementation-adjacent docs outside the exemptions still signal", async () => {
    const res = await detectRfcImplementationIds(
      gitFor("docs/rfcs/rfc-0099-draft-thing.md\ndocs/guides/new-behavior.md\n"),
      "base",
      "HEAD",
    );
    expect(res.ids).toEqual(["RFC-0099"]);
  });
});
