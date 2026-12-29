/*
<MODULE_CONTRACT>
<purpose>RFC-0088 branch-delta rules of rfc.validate — V-59 (evidence named by
an RFC terminal at the base removed by the delta) and V-60 (terminal RFC
mutation or terminal implementation claim in base..HEAD, the FLOW-INT-22
verdicts reported early) — plus V-61 (`replaces:` integrity) and V-62
(F-0201: branch-added governance ids compared against the shared reservation
ledger and the base inventory at validate time, so a foreign-session claim
or landed collision surfaces while review evidence is still open rather than
at the FLOW-INT-19 integration refusal).</purpose>
<non-goals>
  <item>No FLOW-INT-22 judgment of its own — V-60 renders evaluateTerminalRfcDelta, the function the integration gate uses.</item>
  <item>No working-tree evidence check — V-37 owns that; the delta rules judge committed HEAD against the base.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0088: V-59/V-60 delta rules, V-61 replaces integrity</item>
  <item>RFC-0088 review r1 F-2/F-4: delta rules report the whole corpus under --id; an unresolved base reports info delta-not-evaluated</item>
  <item>F-0201: V-62 reservation-collision visibility — foreign ledger claims, landed base collisions, same-branch duplicates, and an unreadable ledger reported at validate time</item>
</CHANGE_SUMMARY>
*/

import path from "node:path";

import { ambientIo, resolveIo } from "../../../src/utils/io.ts";
import type { WorkspaceIO } from "../../../src/types.ts";
import { scanBranchGovernanceDelta } from "../../flow/dup-id-scan.ts";
import { currentBranch } from "../../flow/git.ts";
import { commonGitDir } from "../../flow/registry.ts";
import { readAndParseRfc, type RfcCorpusEntry } from "../frontmatter-io.ts";
import { readReservations, type GovernanceKind, type ReservationEntry } from "../next-id.ts";
import { RFC_DIR } from "../types.ts";
import { createOriginGit, type OriginGit } from "../verification-origin.ts";
import { evaluateTerminalRfcDelta, terminalViolationFixHint } from "../review-evidence-gate.ts";
import { effectiveReplacements, replacesEntries, terminalEvidenceFindings } from "../terminal-delta.ts";
import { evaluateAcceptanceCriteria } from "./validate-rules.ts";

type Severity = "error" | "warning" | "info";
type Add = (rfcId: string, file: string, rule: string, message: string, severity?: Severity) => void;

export interface DeltaOutcome {
  evaluated: boolean;
  base?: string;
  reason?: string;
}

async function resolveBase(git: OriginGit, baseFlag: string | undefined): Promise<{ base?: string; reason?: string; error?: string }> {
  if (baseFlag !== undefined) {
    const sha = await git.run(["rev-parse", "--verify", "--quiet", `${baseFlag}^{commit}`]);
    if (sha === null || sha.trim() === "") return { error: `--base ${baseFlag} does not resolve to a commit` };
    return { base: baseFlag };
  }
  const head = await git.run(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (head === null || head.trim() === "") return { reason: "no committed HEAD — not a git work tree or no commits" };
  const branch = (await git.run(["rev-parse", "--abbrev-ref", "HEAD"]))?.trim() ?? "";
  if (branch === "develop") return { reason: "HEAD is develop — no branch delta" };
  const develop = await git.run(["rev-parse", "--verify", "--quiet", "develop^{commit}"]);
  if (develop === null || develop.trim() === "") return { reason: "develop does not resolve — pass --base <ref>" };
  return { base: "develop" };
}

/**
 * V-59/V-60 over `base..HEAD`, reported for the whole corpus. `evidenceOnly`
 * skips V-60 (the integration preflight leaves terminal mutation to
 * FLOW-INT-22 so its rule id holds) and only then does `scope` limit the
 * reported findings to the validated id.
 */
export async function collectDeltaViolations(opts: {
  workspaceRoot: string;
  corpus: Map<string, RfcCorpusEntry>;
  addViolation: Add;
  baseFlag?: string;
  noDelta?: boolean;
  evidenceOnly?: boolean;
  scope?: string;
  git?: OriginGit;
  io?: WorkspaceIO;
}): Promise<DeltaOutcome> {
  if (opts.noDelta === true) return { evaluated: false, reason: "--no-delta" };
  const git = opts.git ?? createOriginGit(opts.workspaceRoot);
  const resolved = await resolveBase(git, opts.baseFlag);
  if (resolved.error !== undefined) {
    opts.addViolation(opts.scope ?? "", RFC_DIR, "V-60", resolved.error);
    return { evaluated: false, reason: resolved.error };
  }
  if (resolved.base === undefined) {
    const reason = resolved.reason ?? "no base";
    // RFC-0088: an unevaluated delta never passes silently.
    opts.addViolation(opts.scope ?? "", RFC_DIR, "delta-not-evaluated", `branch-delta rules V-59/V-60 not evaluated: ${reason}`, "info");
    return { evaluated: false, reason };
  }
  const base = resolved.base;
  // V-59/V-60 run on the whole corpus, also under --id: the violated RFC is
  // by definition not the one the session works on. Only the integration
  // preflight's per-target call (--delta-evidence-only) scopes to its id.
  const inScope = (rfcId: string): boolean =>
    opts.evidenceOnly !== true || opts.scope === undefined || rfcId.toUpperCase() === opts.scope.toUpperCase();
  const fileOf = (rfcId: string, fallback?: string): string => {
    const entry = opts.corpus.get(rfcId);
    return entry !== undefined ? path.join(RFC_DIR, entry.fileName) : (fallback ?? RFC_DIR);
  };
  const replacements = effectiveReplacements(opts.corpus.values());
  const evidence = await terminalEvidenceFindings(git, base, "HEAD");
  if (evidence.unverifiable) {
    opts.addViolation(opts.scope ?? "", RFC_DIR, "V-59", `the branch delta ${base}..HEAD could not be read — terminal evidence presence is unprovable`);
  }
  for (const finding of evidence.findings) {
    if (!inScope(finding.rfcId)) continue;
    const key = `${finding.rfcId}/${finding.criterion}`;
    const replaced = replacements.get(key);
    if (replaced !== undefined) {
      opts.addViolation(finding.rfcId, fileOf(finding.rfcId, finding.rfcPath), "V-59",
        `${key} names ${finding.path} as evidence, which is ${finding.kind === "removed" ? "removed by the delta" : "missing"} — the criterion is replaced by ${replaced.replacedBy} (${replaced.reason})`, "info");
      continue;
    }
    if (finding.kind === "dangling") {
      opts.addViolation(finding.rfcId, fileOf(finding.rfcId, finding.rfcPath), "V-59",
        `${key} names ${finding.path} as evidence, which is already missing at ${base} (pre-existing dangling evidence)`, "warning");
      continue;
    }
    const by = finding.commit !== undefined ? `commit ${finding.commit.slice(0, 12)}` : "the branch";
    opts.addViolation(finding.rfcId, fileOf(finding.rfcId, finding.rfcPath), "V-59",
      `terminal ${finding.rfcId} names ${finding.path} as evidence of ${finding.criterion}; ${by} removed it — restore ${finding.path} (it pins ${key}), or replace the criterion from an accepted amending RFC with \`replaces:\``);
  }

  if (opts.evidenceOnly !== true) {
    const terminal = await evaluateTerminalRfcDelta(git, base, "HEAD");
    if (terminal.unverifiable) {
      opts.addViolation(opts.scope ?? "", RFC_DIR, "V-60", `the branch delta ${base}..HEAD could not be read — terminal RFC checks are unprovable`);
    }
    for (const verdict of terminal.blocking) {
      if (!inScope(verdict.rfcId)) continue;
      opts.addViolation(verdict.rfcId, fileOf(verdict.rfcId, verdict.paths[0]), "V-60",
        `${verdict.rfcId} is terminal at ${base}; commit ${verdict.commit.slice(0, 12)} ${verdict.class}: ${verdict.reason ?? "semantic mutation outside lifecycle bookkeeping"} (FLOW-INT-22 will refuse) — fix: ${terminalViolationFixHint([verdict], terminal.inexactReverts, terminal.mergeCommits)}`);
    }
    for (const verdict of terminal.reverted) {
      if (!inScope(verdict.rfcId)) continue;
      opts.addViolation(verdict.rfcId, fileOf(verdict.rfcId, verdict.paths[0]), "V-60", `${verdict.rfcId}: ${verdict.reason ?? "terminal violation cleared by a verified revert"}`, "info");
    }

    // V-62 (F-0201): governance-id collision visibility — branch-added
    // governance docs are compared against the shared reservation ledger and
    // the base inventory at validate time, so a draft whose id another
    // session reserved (or that the base already carries) surfaces while
    // review evidence is still open instead of at the FLOW-INT-19
    // integration refusal. Skipped under --delta-evidence-only: the
    // integration preflight already judges the same ground through
    // FLOW-INT-19 on the verdict-grade channel.
    const io = resolveIo(opts.io);
    const scan = await scanBranchGovernanceDelta(opts.workspaceRoot, io, base, "HEAD");
    if (!scan.complete) {
      opts.addViolation(opts.scope ?? "", RFC_DIR, "V-62",
        `the branch governance-id scan over ${base}...HEAD could not be read completely — collision visibility is partial`, "warning");
    }
    const branchName = await currentBranch(opts.workspaceRoot, io).catch(() => null);
    let ledger: ReservationEntry[] = [];
    let ledgerError: string | null = null;
    try {
      ledger = await readReservations(await commonGitDir(io, opts.workspaceRoot));
    } catch (error) {
      ledgerError = (error as Error).message;
    }
    if (ledgerError !== null) {
      opts.addViolation(opts.scope ?? "", RFC_DIR, "V-62",
        `the shared governance reservation ledger is unreadable — id allocation is broken clone-wide and foreign-claim visibility is unprovable: ${ledgerError}`);
    }
    const ledgerKindOf = (id: string): GovernanceKind | null =>
      id.startsWith("RFC-") ? "rfc"
        : id.startsWith("ADR-") ? "adr"
          : id.startsWith("F-") ? "friction"
            : id.startsWith("T-") ? "system-task" : null;
    const numberOf = (id: string): number => parseInt(id.split("-")[1] ?? "0", 10);
    const foreignClaim = (id: string): ReservationEntry | undefined => {
      const kind = ledgerKindOf(id);
      if (kind === null) return undefined;
      const num = numberOf(id);
      return ledger.find((entry) =>
        entry.kind === kind &&
        entry.id === num &&
        entry.state !== "pruned" &&
        entry.session !== branchName
      );
    };
    const addsById = new Map<string, string[]>();
    for (const { id, path: addPath } of scan.adds) {
      const paths = addsById.get(id) ?? [];
      paths.push(addPath);
      addsById.set(id, paths);
    }
    for (const [id, paths] of addsById) {
      const file = paths[0] ?? RFC_DIR;
      if (paths.length > 1) {
        opts.addViolation(id, file, "V-62",
          `${id} is added by this branch at more than one path (${paths.join(", ")}) — duplicate governance identity inside the branch itself; FLOW-INT-19 will refuse the integration`);
      }
      const claim = foreignClaim(id);
      if (claim !== undefined) {
        const who = claim.session ?? "(direct-mode reservation)";
        opts.addViolation(id, file, "V-62",
          `${id} is added by this branch at ${paths.join(", ")}, but the shared reservation ledger carries an active claim for it by '${who}' — one side bypassed rfc.create allocation or the claim is stale; the collision FLOW-INT-19 would first refuse at integration is visible now — renumber this draft or reconcile the foreign claim BEFORE closing review evidence (F-0201)`);
      }
      const developPath = scan.developIds.get(id);
      if (developPath !== undefined && !scan.branchDeleted.has(developPath)) {
        opts.addViolation(id, file, "V-62",
          `${id} is added by this branch at ${paths.join(", ")}, but ${base} already carries it at ${developPath} — FLOW-INT-19 will refuse the integration; renumber before closing review evidence (F-0201)`);
      }
    }
  }
  return { evaluated: true, base };
}

/** V-61 (RFC-0088): `replaces:` integrity for one RFC. */
export async function validateReplaces(opts: {
  rfcId: string;
  relFile: string;
  frontmatter: Record<string, unknown>;
  body: string;
  corpus: Map<string, RfcCorpusEntry>;
  rfcDirPath: string;
  addViolation: Add;
}): Promise<void> {
  const raw = opts.frontmatter["replaces"];
  if (raw === undefined || raw === null) return;
  const add = (message: string): void => opts.addViolation(opts.rfcId, opts.relFile, "V-61", message);
  if (!Array.isArray(raw)) {
    add("`replaces` must be a list of {criterion, by, reason}");
    return;
  }
  const amends = Array.isArray(opts.frontmatter["amends"]) ? (opts.frontmatter["amends"] as unknown[]).map(String) : [];
  const ownCriteria = new Set(evaluateAcceptanceCriteria(opts.body).criterionIds);
  const targetCriteria = new Map<string, Set<string> | null>();
  const criteriaOf = async (rfcId: string): Promise<Set<string> | null> => {
    if (targetCriteria.has(rfcId)) return targetCriteria.get(rfcId)!;
    const entry = opts.corpus.get(rfcId);
    let ids: Set<string> | null = null;
    if (entry !== undefined) {
      const parsed = await readAndParseRfc(opts.rfcDirPath, entry.fileName);
      if (parsed !== null && parsed !== undefined && !("error" in parsed)) ids = new Set(evaluateAcceptanceCriteria(parsed.parsed.body).criterionIds);
    }
    targetCriteria.set(rfcId, ids);
    return ids;
  };
  // Cross-corpus uniqueness: a criterion is replaced by at most one RFC.
  const claimedBy = new Map<string, string[]>();
  for (const [id, entry] of opts.corpus) {
    for (const item of replacesEntries(entry.frontmatter)) {
      if (item.criterion === "") continue;
      const list = claimedBy.get(item.criterion) ?? [];
      if (!list.includes(id)) list.push(id);
      claimedBy.set(item.criterion, list);
    }
  }
  const seen = new Set<string>();
  for (const [index, item] of replacesEntries(opts.frontmatter).entries()) {
    const m = /^(RFC-\d{4})\/(AC-\d+)$/.exec(item.criterion);
    if (m === null) {
      add(`replaces[${index}].criterion "${item.criterion}" is not of the form RFC-NNNN/AC-N`);
      continue;
    }
    const [, targetId, criterion] = m as unknown as [string, string, string];
    if (targetId === opts.rfcId) add(`replaces[${index}] names a criterion of this RFC itself`);
    if (!amends.includes(targetId)) add(`replaces[${index}] targets ${targetId}, which is not listed in amends`);
    const ids = await criteriaOf(targetId);
    if (ids === null) add(`replaces[${index}] targets ${targetId}, which does not match any existing RFC`);
    else if (!ids.has(criterion)) add(`replaces[${index}] names ${item.criterion}, but ${targetId} declares no ${criterion}`);
    if (!/^(AC-\d+|none)$/.test(item.by)) add(`replaces[${index}].by "${item.by}" must be a criterion id of this RFC (AC-N) or "none"`);
    else if (item.by !== "none" && !ownCriteria.has(item.by)) add(`replaces[${index}].by ${item.by} is not a criterion of ${opts.rfcId}`);
    if (item.reason === "") add(`replaces[${index}] needs a non-empty reason`);
    if (seen.has(item.criterion)) add(`replaces lists ${item.criterion} twice`);
    seen.add(item.criterion);
    const others = (claimedBy.get(item.criterion) ?? []).filter((id) => id !== opts.rfcId);
    if (others.length > 0) add(`${item.criterion} is already replaced by ${others.join(", ")} — a criterion is replaced by at most one RFC`);
  }
}
