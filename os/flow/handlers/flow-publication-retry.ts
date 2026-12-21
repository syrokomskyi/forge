/*
<MODULE_CONTRACT>
<purpose>flow.publication.retry — governed republication surface (F-0064):
re-run publishTag for one pushed-but-unpublished tag and append the same
`publish` journal record flow.push would have written, so recovery from a
failed publication never requires hand-replicating the extract/reconcile/
journal algorithm. Refuses FLOW-RETRY-01 when the tag fails the pending
gate (no journal `push` record, already published/superseded/retired, or
no such local tag) and FLOW-RETRY-02 when the tag resolves to no
publishable release line.</purpose>
<non-goals>
  <item>No shadowed-supersede cascade — the journal `publish` record makes lower pending tags superseded-on-sight for the next regular flow.push, which completes that bookkeeping (RFC-1503 AC-3).</item>
  <item>No digest/push of refs — the tag is already on origin; this command only re-runs the publication half.</item>
  <item>No force-push — publishTag's own reconcile-once-with-ours discipline applies unchanged.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>F-0064: flow.publication.retry handler — re-run publishTag for a pushed-but-unpublished tag under the pending gate, journal the same publish record flow.push would have written</item>
  <item>F-0064: resolve the primary worktree for extraction exactly like flow.push — linked-worktree invocation must not extract through a node_modules-less checkout</item>
</CHANGE_SUMMARY>
*/

import type {
  Diagnostic,
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
  WorkspaceIO,
} from "../../../src/types.ts";
import { resolveIo } from "../../../src/utils/io.ts";
import { discoverReleaseLines } from "../release-lines.ts";
import { lineForTag } from "../digest.ts";
import { gitEvidence, requireGit, topLevel } from "../git.ts";
import { publishTag, type PublicationRow } from "../publish.ts";
import { appendJournal, commonGitDir, FlowRegistrySchemaError, readJournal } from "../registry.ts";
import { primaryWorktree } from "../worktree-path.ts";
import { publicationDependencyOverrides } from "./flow-push.ts";

export interface RetryPublicationData {
  tag: string;
  publication: PublicationRow | null;
  journaled: boolean;
  diagnostics: Diagnostic[];
}

/**
 * Core of flow.publication.retry — callable in tests. The pending gate is
 * the same journal-derived shape retire uses: a `push` record minted the
 * candidate, a publish/supersede/retire record excludes it, and the tag
 * must still resolve locally.
 */
export async function retryPublication(
  repoRoot: string,
  io: WorkspaceIO,
  opts: { tag: string },
): Promise<RetryPublicationData> {
  const fail = (diagnostics: Diagnostic[]): RetryPublicationData => ({
    tag: opts.tag,
    publication: null,
    journaled: false,
    diagnostics,
  });

  const common = await commonGitDir(io, repoRoot);
  const journal = await readJournal(io, common);
  const pushed = new Set<string>();
  const excluded = new Set<string>();
  for (const event of journal) {
    if (event.event === "push") {
      for (const token of event.detail.split(/[^A-Za-z0-9._/@-]+/)) {
        if (token.length > 0) pushed.add(token);
      }
    } else if (
      event.event === "publish" ||
      event.event === "publish-superseded" ||
      event.event === "publish-retired"
    ) {
      excluded.add(event.branch);
    }
  }
  const tagExists =
    pushed.has(opts.tag) &&
    (await gitEvidence(repoRoot, ["rev-parse", "--verify", "--quiet", `refs/tags/${opts.tag}`]))
      .exitCode === 0;
  if (!tagExists || excluded.has(opts.tag)) {
    return fail([
      {
        ruleId: "FLOW-RETRY-01",
        severity: "error",
        message: `${opts.tag} is not a pending publication — only pushed-but-unpublished tags can be republished`,
        fixHint:
          "the tag needs a journal `push` record, no publish/supersede/retire record, and a local refs/tags entry",
      },
    ]);
  }

  const { lines } = await discoverReleaseLines(repoRoot, io);
  const line = lineForTag(lines, opts.tag);
  if (line === null || line.id === "repo") {
    return fail([
      {
        ruleId: "FLOW-RETRY-02",
        severity: "error",
        message: `${opts.tag} resolves to no publishable release line — the line's extract.config.yaml or package directory is gone`,
        fixHint:
          "restore the line definition or retire the tag with flow.publication.retire when it can never publish",
      },
    ]);
  }

  const publishedTags = new Set(
    journal.filter((e) => e.event === "publish").map((e) => e.branch),
  );
  // Extraction needs the primary checkout's install (node_modules/.bin/
  // repo-extract) — resolve it exactly like flow.push so the command stays
  // correct when invoked from a linked worktree.
  const primary = await primaryWorktree(io, repoRoot);
  const dependencyOverrides = await publicationDependencyOverrides(
    primary,
    io,
    lines,
    [{ tag: opts.tag, line }],
    publishedTags,
  );
  const row = await publishTag(primary, io, { line, tag: opts.tag, dependencyOverrides });
  if (row.status !== "published") {
    return {
      tag: opts.tag,
      publication: row,
      journaled: false,
      diagnostics: [
        {
          ruleId: "FLOW-PUSH-05",
          severity: "error",
          message: `republication of ${opts.tag} (${line.id}) failed: ${row.error ?? `status ${row.status}`}`,
          fixHint:
            "fix the extract or destination and retry again — the tag stays pending until a publish journal record lands",
        },
      ],
    };
  }
  try {
    await appendJournal(io, common, {
      event: "publish",
      branch: opts.tag,
      sha: row.destHead ?? "",
      detail: row.dest ?? "",
    });
  } catch (error) {
    return {
      tag: opts.tag,
      publication: row,
      journaled: false,
      diagnostics: [
        {
          ruleId: "FLOW-07",
          severity: "error",
          message: `publish journal record for ${opts.tag} could not be appended — the publication went out but has no local record: ${String(error)}`,
        },
      ],
    };
  }
  return { tag: opts.tag, publication: row, journaled: true, diagnostics: [] };
}

export async function runFlowPublicationRetry(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<RetryPublicationData>> {
  const { workspaceRoot, logger, outputFormat } = context;
  const io: WorkspaceIO = resolveIo(context.io);
  await requireGit(io);

  const repoRoot = await topLevel(workspaceRoot, io);
  if (repoRoot === null) {
    throw new Error("flow.publication.retry must run inside a git repository");
  }

  const tag = typeof input.flags["tag"] === "string" ? input.flags["tag"] : "";
  let data: RetryPublicationData;
  try {
    data = await retryPublication(repoRoot, io, { tag });
  } catch (error) {
    if (error instanceof FlowRegistrySchemaError) {
      data = {
        tag,
        publication: null,
        journaled: false,
        diagnostics: [{ ruleId: "FLOW-07", severity: "error", message: error.message }],
      };
    } else {
      throw error;
    }
  }
  const errors = data.diagnostics.filter((d) => d.severity === "error");

  if (outputFormat === "pretty") {
    for (const d of data.diagnostics) {
      if (d.severity === "error") logger.error(`  ${d.ruleId}: ${d.message}`);
      else logger.warn(`  ${d.ruleId}: ${d.message}`);
    }
    if (data.journaled) {
      logger.info(`  republished: ${data.tag} → ${data.publication?.dest ?? ""}`);
    }
  }

  return {
    data,
    exitCode: errors.length > 0 ? 1 : 0,
    summary: data.journaled
      ? `[flow.publication.retry] ${data.tag} republished and journaled`
      : `[flow.publication.retry] refused — ${errors[0]?.ruleId ?? "unknown"}`,
  };
}
