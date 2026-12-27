/*
<MODULE_CONTRACT>
<purpose>RFC-0092 rfc.review.lint handler — validates one uncommitted review report against the gate's own predicates.</purpose>
<non-goals><item>No mutation of any kind — the lint is read-only end to end.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0092: initial review lint handler.</item>
  <item>RFC-0108: --target flag, mode dispatch, mutual-exclusion usage errors</item>
</CHANGE_SUMMARY>
*/

import { existsSync } from "node:fs";
import path from "node:path";

import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
} from "../../../src/types.ts";
import { lintReviewBinding, lintReviewReport, type ReviewLintResult } from "../review-lint.ts";

interface ReviewLintCommandData {
  command: "rfc.review.lint";
  status: "pass" | "fail";
  mode?: "file" | "target";
  file?: string;
  target?: string;
  closingReview?: string;
  head?: string;
  verdict?: "pass" | "fail";
  findings?: ReviewLintResult["findings"];
  notEvaluated?: ReviewLintResult["notEvaluated"];
  error?: string;
  fixHint?: string;
}

export async function runRfcReviewLint(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<ReviewLintCommandData>> {
  const { workspaceRoot, logger } = context;

  const fileFlag = input.flags["file"];
  const targetFlag = input.flags["target"];
  const target = typeof targetFlag === "string" && targetFlag.trim() !== "" ? targetFlag.trim() : undefined;
  const hasFile = typeof fileFlag === "string" && fileFlag.trim() !== "";

  // RFC-0108: --target enters binding mode — the gate's own evaluator replays
  // against committed state at HEAD. Neither flag or both flags is a usage error.
  if (target !== undefined && hasFile) {
    return {
      data: {
        command: "rfc.review.lint",
        status: "fail",
        error: "--file and --target are mutually exclusive modes",
        fixHint: "lint a drafted report with --file before committing it; prove the committed binding with --target after committing",
      },
      exitCode: 2,
      summary: "rfc.review.lint: usage error",
    };
  }
  if (target !== undefined) {
    if (!/^(RFC|ADR)-\d{4}$/.test(target)) {
      return {
        data: {
          command: "rfc.review.lint",
          status: "fail",
          error: `${target}: not an RFC-NNNN or ADR-NNNN target id`,
          fixHint: "pass --target naming the implemented contract, e.g. --target RFC-0107",
        },
        exitCode: 2,
        summary: "rfc.review.lint: usage error",
      };
    }
    const binding = await lintReviewBinding({ workspaceRoot, target });
    return {
      data: {
        command: "rfc.review.lint",
        status: binding.verdict,
        mode: "target",
        target,
        verdict: binding.verdict,
        findings: binding.findings,
        notEvaluated: binding.notEvaluated,
        ...(binding.closingReview !== undefined ? { closingReview: binding.closingReview } : {}),
      },
      exitCode: binding.verdict === "pass" ? 0 : 1,
      summary: `rfc.review.lint --target ${target}: ${binding.verdict}`,
    };
  }

  const file = typeof fileFlag === "string" ? fileFlag : undefined;
  if (file === undefined || file.trim() === "") {
    return {
      data: {
        command: "rfc.review.lint",
        status: "fail",
        error: "missing required --file <path> naming the drafted review report (or --target <id> for the committed-binding mode)",
        fixHint: "pass --file docs/reviews/code/<folder>/review-YYYY-MM-DD-HH-MM-<folder>.md before committing, or --target RFC-NNNN to prove the committed binding",
      },
      exitCode: 2,
      summary: "rfc.review.lint: usage error",
    };
  }

  const absolute = path.isAbsolute(file) ? file : path.join(workspaceRoot, file);
  const rel = path.relative(workspaceRoot, absolute);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return {
      data: {
        command: "rfc.review.lint",
        status: "fail",
        error: `${file}: path is outside the repository`,
        fixHint: "the lint judges a report inside this workspace — draft outside the repo, then place the final draft at its canonical path uncommitted",
      },
      exitCode: 2,
      summary: "rfc.review.lint: usage error",
    };
  }
  if (!existsSync(absolute)) {
    return {
      data: {
        command: "rfc.review.lint",
        status: "fail",
        error: `${rel}: file does not exist`,
        fixHint: "place the drafted report at its canonical path before linting",
      },
      exitCode: 2,
      summary: "rfc.review.lint: usage error",
    };
  }

  const expectFlag = input.flags["expect-candidate"];
  const expectCandidate = typeof expectFlag === "string" && expectFlag.trim() !== "" ? expectFlag : undefined;

  const result = await lintReviewReport({
    workspaceRoot,
    file: rel,
    ...(expectCandidate !== undefined ? { expectCandidate } : {}),
  });

  const errorCount = result.findings.filter((f) => f.severity === "error").length;
  if (context.outputFormat !== "json") {
    for (const f of result.findings) {
      const line = `${f.rule}: ${f.message}`;
      if (f.severity === "error") logger.error(line);
      else logger.warn(line);
    }
    for (const skipped of result.notEvaluated) {
      logger.info?.(`${skipped.rule}: not evaluated — ${skipped.reason}`);
    }
  }

  return {
    data: {
      command: "rfc.review.lint",
      status: result.verdict,
      file: result.file,
      head: result.head,
      verdict: result.verdict,
      findings: result.findings,
      notEvaluated: result.notEvaluated,
    },
    exitCode: errorCount > 0 ? 1 : 0,
    summary:
      result.verdict === "pass"
        ? `rfc.review.lint: pass — ${result.file} satisfies the committed-evidence contract against HEAD ${result.head.slice(0, 12)}`
        : `rfc.review.lint: ${errorCount} error${errorCount === 1 ? "" : "s"} in ${result.file}`,
  };
}
