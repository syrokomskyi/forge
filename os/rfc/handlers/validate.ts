/*
<MODULE_CONTRACT>
<purpose>RFC validation handler — V-01..V-22 frontmatter, section, and referential integrity checks.</purpose>
<non-goals>
  <item>Do not introduce app-specific runtime composition or deployment behavior into this reusable package source file.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
<item>RFC-1467: block rfc.create on terminal-kind near-duplicates until --revisit acknowledges + V-52 validate mirror</item>
<item>RFC-1489: batch test probes through one instrumented Vitest run + frontmatter corpus reads

runProbeSet is the single shared execution point: barrier-free segments of test probes sharing one effective bound run in one vitest --reporter=json --outputFile process with per-(file,testName) attribution; missing files/reports yield unverified. run/page/proof and all non-test kinds are barriers. --no-batch escapes to the legacy path on acceptance.run, verification.emit and verification.refresh. rfc.validate reads non-target corpus files frontmatter-only via readRfcFrontmatter (64 KiB bound, full-parse fallback); emit/refresh/acceptance corpus scans use the same accessor. Corpus map slimmed to RfcCorpusEntry {fileName, frontmatter}.</item>
<item>RFC-1534: --fix scoped to V-19 amends/amendedBy asymmetries — re-applies the line-level counterpart merge, then drops repaired violations.</item>
<item>RFC-1513: steps 2-4 — batched committed-review reads + run-scoped index

OriginGit gains optional showMany backed by one git cat-file --batch
process (per-spec null on missing objects, wholesale null on spawn or
framing failure). collectCommittedReviews prefers it and keeps the
sequential show loop for stubs. rfc.validate memoizes the index once
per run and V-49 consumes it — identical diagnostics, one batched read.</item>
  <item>RFC-0088: V-59/V-60 branch-delta rules (--base, --no-delta), V-61 replaces integrity, info severity</item>
</CHANGE_SUMMARY>
*/

import path from "node:path";
import * as fs from "node:fs/promises";

import {
  appendRfcFrontmatterListEntry,
  listRfcFiles,
  readAndParseRfc,
  readRfcFrontmatter,
  rfcFileMatchesId,
  type ParsedRfc,
  type RfcCorpusEntry,
} from "../frontmatter-io.ts";
import { controlPlaneEnforcementActive } from "../../../src/business/dispatch.ts";
import { businessDiscoverySync } from "../../../src/business/runtime.ts";
import { loadBusinessManifest } from "../../../src/business/manifest.ts";
import {
  loadDocumentRulebook,
  validateAgainstRulebook,
  type DocumentRulebook,
  resolveContainedPhysicalPath,
} from "../../../src/business/document-rulebook.ts";
import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
} from "../../../src/types.ts";
import type {
  RfcValidationViolation,
  RfcValidationResult,
  Marker,
  ProbeCoverageReport,
} from "../types.ts";
import { RFC_DIR, RFC_KNOWN_KEYS, RFC_PROBE_BINDING_CUTOFF } from "../types.ts";
import { DNA_DOCS, AP_DOCS, loadInvariantIds } from "./shared.ts";
import { collectRfcCommandLifecycleViolations } from "./lifecycle.ts";
import { evaluateAcceptanceCriteria, computeProbeCoverage } from "./validate-rules.ts";
import { validateSingleRfc, checkFrontmatterYamlParse } from "./validate-rules.ts";
import { collectDecisionLog } from "../decision-log.ts";
import { collectCommittedReviews } from "./implement-stamp-deviations.ts";
import { createOriginGit } from "../verification-origin.ts";
import { loadForgeConfig } from "../../../src/config/forge-config.ts";
import { collectDeltaViolations, validateReplaces, type DeltaOutcome } from "./validate-delta.ts";

export async function runRfcValidate(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<RfcValidationResult>> {
  const { workspaceRoot, logger, outputFormat } = context;
  const rfcDirPath = path.join(workspaceRoot, RFC_DIR);

  const rawId = input.flags["id"];
  if (rawId !== undefined && typeof rawId !== "string") {
    throw new Error(`Flag "--id" for command "rfc.validate" requires a single string value.`);
  }
  const targetId = rawId as string | undefined;

  const allFiles = await listRfcFiles(rfcDirPath);
  // Targeting is identity-first, not filename-first: declared schemas bind the
  // frontmatter id, and arbitrarily named files (notes.md carrying BRFC-0001)
  // must be selectable by it. Filename-prefix matching stays the fast path.
  let filesToValidate = allFiles;
  if (targetId) {
    const byName = allFiles.filter((f) => rfcFileMatchesId(f, targetId));
    if (byName.length > 0) {
      filesToValidate = byName;
    } else {
      const targetUpper = targetId.toUpperCase();
      const matched: string[] = [];
      const { parse: parseYamlForTarget } = await import("yaml");
      for (const f of allFiles) {
        try {
          const content = await fs.readFile(path.join(rfcDirPath, f), "utf8");
          const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
          if (!fmMatch) continue;
          const fm = parseYamlForTarget(fmMatch[1] ?? "") as Record<string, unknown> | null;
          const fmId = fm !== null && typeof fm === "object" ? String(fm["id"] ?? "") : "";
          if (fmId !== "" && fmId.toUpperCase() === targetUpper) matched.push(f);
        } catch {
          // Unreadable or unparseable targeting evidence simply does not match.
        }
      }
      filesToValidate = matched;
    }
  }

  if (filesToValidate.length === 0) {
    if (targetId) {
      throw new Error(`No RFC file found for id ${targetId} in ${RFC_DIR}/`);
    }
    logger.info("No RFC files found to validate.");
    return {
      data: { command: "rfc.validate", status: "pass", count: 0, violations: [], markers: [] },
      summary: "No RFC files found to validate",
    };
  }

  // RFC-1489: the corpus map carries frontmatter only — referential rules never
  // read non-target bodies. Full `parsed` (with body) exists only for targets.
  const allParsed: Map<string, RfcCorpusEntry> = new Map();
  const allParsedByFile: Map<string, { fileName: string; parsed: ParsedRfc }> = new Map();
  const corpusIdFiles = new Map<string, string>();
  const corpusDuplicatePairs: Array<[string, string, string]> = [];

  const violations: RfcValidationViolation[] = [];
  const allMarkers: Marker[] = [];
  const coverage: Array<{ rfcId: string; report: ProbeCoverageReport }> = [];

  function addViolation(
    rfcId: string,
    file: string,
    rule: string,
    message: string,
    severity: "error" | "warning" | "info" = "error",
  ): void {
    violations.push({ rfcId, file, rule, message, severity });
  }

  const targetSet = new Set(filesToValidate);
  for (const f of allFiles) {
    const result = targetSet.has(f)
      ? await readAndParseRfc(rfcDirPath, f)
      : await readRfcFrontmatter(rfcDirPath, f);
    if (result) {
      if ("error" in result) {
        checkFrontmatterYamlParse(f, result, addViolation);
        continue;
      }
      const id = String(result.parsed.frontmatter["id"] ?? "");
      // Corpus-wide identity tracking: duplicates must surface even when a
      // targeted --id run selects only one of the colliding files.
      const priorCorpus = corpusIdFiles.get(id);
      if (priorCorpus === undefined) corpusIdFiles.set(id, f);
      else corpusDuplicatePairs.push([id, priorCorpus, f]);
      allParsed.set(id, { fileName: f, frontmatter: result.parsed.frontmatter });
      if (targetSet.has(f)) {
        allParsedByFile.set(f, { fileName: f, parsed: result.parsed });
      }
    }
  }

  const validDnaIds = await loadInvariantIds(workspaceRoot, DNA_DOCS, "DNA");
  const validApIds = await loadInvariantIds(workspaceRoot, AP_DOCS, "AP");
  const knownKeys = new Set<string>(RFC_KNOWN_KEYS);

  const seenIds = new Map<string, string>();
  const seenFilenameNumbers = new Map<number, string>();

  // RFC-1467 V-52: the decision log is collected once per validate run —
  // the getter memoizes so a multi-draft run pays the collection cost once.
  let decisionLogPromise: Promise<Awaited<ReturnType<typeof collectDecisionLog>>> | undefined;
  const decisionLog = () => {
    decisionLogPromise ??= collectDecisionLog(rfcDirPath);
    return decisionLogPromise;
  };

  // RFC-1513: the committed-review index builds at most once per validate run
  // — the getter memoizes so every `## Deviations`-carrying RFC shares one
  // batched read instead of paying per-file `git show` calls (V-49).
  let committedReviewsPromise:
    Promise<Awaited<ReturnType<typeof collectCommittedReviews>>> | undefined;
  const committedReviews = () => {
    committedReviewsPromise ??= (async () => {
      let reviewsDir: string | null = null;
      try {
        reviewsDir = loadForgeConfig(workspaceRoot).bindings?.paths?.reviewsDir ?? "docs/reviews";
      } catch {
        // forge.yaml unreadable → no committed-report index → entries dangle.
      }
      return collectCommittedReviews(createOriginGit(workspaceRoot), reviewsDir);
    })();
    return committedReviewsPromise;
  };

  // RFC-0045 contract 1: schema-aware dispatch. In business-root territory a
  // document whose frontmatter schema matches the declared documents.rfc
  // schema validates against the declared rulebook — never against product
  // template doctrine. The rulebook is loaded once per run; an unreadable or
  // invalid rulebook fails closed as violations on every dispatched document.
  let declaredSchemaId: string | undefined;
  let declaredRulebook: DocumentRulebook | undefined;
  let rulebookLoadError: string | undefined;
  let topologyUncertain = false;
  if (controlPlaneEnforcementActive(workspaceRoot)) {
    const discovery = businessDiscoverySync(workspaceRoot);
    // Uncertainty fails closed in either direction: with no proven root the
    // product doctrine itself may be the wrong authority; beneath a proven
    // root the declarations were read through the same unproven evidence
    // chain creation already refuses. Validation reports, never executes.
    topologyUncertain = discovery.uncertain;
    if (!topologyUncertain && discovery.root !== null) {
      const business = await loadBusinessManifest(discovery.root);
      const declared = business?.documents?.rfc;
      if (declared) {
        declaredSchemaId = declared.schema;
        try {
          declaredRulebook = await loadDocumentRulebook(resolveContainedPhysicalPath(discovery.root, declared.rulebook));
        } catch (error) {
          rulebookLoadError = (error as Error).message;
        }
      }
    }
  }

  // Corpus-wide duplicate identity — emitted once per colliding pair. In
  // declared business territory duplicate governance ids violate regardless
  // of target selection; outside it the legacy V-rule inside validateSingleRfc
  // covers target files, so this only adds the pairs a targeted run would miss.
  // Scoped to declared business territory: there the legacy uniqueness rule
  // never runs (dispatched or V6-refused documents skip it), so corpus-level
  // detection is the only guard. Product doctrine keeps its own target-aware
  // rule without double-reporting.
  if (declaredSchemaId !== undefined && !topologyUncertain) {
    for (const [dupId, firstFile, secondFile] of corpusDuplicatePairs) {
      addViolation(dupId, secondFile, "BIZ-DOC-V7", `duplicate id — already used by ${firstFile}`);
    }
  }

  for (const fileName of filesToValidate) {
    const result = allParsedByFile.get(fileName);
    if (!result) continue;

    if (topologyUncertain) {
      const rfcId = String(result.parsed.frontmatter["id"] ?? "");
      addViolation(
        rfcId,
        fileName,
        "BIZ-DOC-V8",
        "business-territory discovery is uncertain — malformed declaration evidence means no doctrine (product or declared) can be proven authoritative for validation here",
      );
      continue;
    }

    // Fail-closed schema discipline in declared business territory: a document
    // whose schema is missing, absent, or foreign to the declared registry is
    // one the lifecycle cannot execute — it violates rather than falling
    // through to product doctrine, where satisfying legacy rules would
    // launder an unexecutable shape into a pass.
    const docSchemaKey = result.parsed.frontmatter["schema"];
    if (declaredSchemaId !== undefined && docSchemaKey !== declaredSchemaId) {
      const rfcId = String(result.parsed.frontmatter["id"] ?? "");
      addViolation(
        rfcId,
        fileName,
        "BIZ-DOC-V6",
        typeof docSchemaKey === "string"
          ? `document schema ${JSON.stringify(docSchemaKey)} is not the declared business schema ${declaredSchemaId} — the lifecycle cannot validate or execute it here`
          : "document carries no schema declaration — at a business root with a declared documents registry every governance document must declare its schema",
      );
      continue;
    }

    // Schema-dispatched documents bypass the product doctrine entirely.
    const docSchema = result.parsed.frontmatter["schema"];
    if (typeof docSchema === "string" && declaredSchemaId !== undefined && docSchema === declaredSchemaId) {
      const rfcId = String(result.parsed.frontmatter["id"] ?? "");
      if (rulebookLoadError !== undefined) {
        addViolation(rfcId, fileName, "BIZ-DOC-V0", `declared rulebook cannot be interpreted — ${rulebookLoadError}`);
        continue;
      }
      for (const violation of validateAgainstRulebook(
        result.parsed.frontmatter as Record<string, unknown>,
        result.parsed.body,
        declaredRulebook as DocumentRulebook,
      )) {
        addViolation(rfcId, fileName, violation.rule, violation.message, violation.severity);
      }
      continue;
    }

    const markers = await validateSingleRfc(
      fileName,
      result.parsed,
      allParsed,
      seenIds,
      validDnaIds,
      validApIds,
      knownKeys,
      workspaceRoot,
      addViolation,
      seenFilenameNumbers,
      decisionLog,
      committedReviews,
    );
    allMarkers.push(...markers);

    const fm = result.parsed.frontmatter;
    const rfcId = String(fm["id"] ?? "");
    // V-61 (RFC-0088): replaces integrity.
    await validateReplaces({
      rfcId,
      relFile: path.join(RFC_DIR, fileName),
      frontmatter: fm,
      body: result.parsed.body,
      corpus: allParsed,
      rfcDirPath,
      addViolation,
    });
    const createdAt = String(fm["createdAt"] ?? "");
    const isArchived = fileName.startsWith("archive/");
    if (createdAt >= RFC_PROBE_BINDING_CUTOFF && !isArchived) {
      const criteriaEval = evaluateAcceptanceCriteria(result.parsed.body);
      const report = computeProbeCoverage(criteriaEval.criterionIds, fm["acceptance"]);
      coverage.push({ rfcId, report });
    }
  }

  // RFC-0088: branch-delta rules V-59/V-60 — product doctrine only; the
  // control-plane rulebook governs schema-dispatched documents.
  let delta: DeltaOutcome = { evaluated: false, reason: "business-dispatched documents" };
  if (declaredSchemaId === undefined && !topologyUncertain) {
    const baseFlag = input.flags["base"];
    delta = await collectDeltaViolations({
      workspaceRoot,
      corpus: allParsed,
      addViolation,
      ...(typeof baseFlag === "string" && baseFlag !== "" ? { baseFlag } : {}),
      noDelta: input.flags["no-delta"] === true,
      evidenceOnly: input.flags["delta-evidence-only"] === true,
      ...(targetId !== undefined ? { scope: targetId } : {}),
      ...(context.io !== undefined ? { io: context.io } : {}),
    });
  }

  // Product command-lifecycle doctrine interprets the RFC-specific commands
  // fields — schema-dispatched business documents are governed by their
  // rulebook instead and must not receive product violations.
  const lifecycleFiles = topologyUncertain ? [] : filesToValidate.filter((fileName) => {
    if (declaredSchemaId === undefined) return true;
    const parsed = allParsedByFile.get(fileName);
    if (!parsed) return true;
    return parsed.parsed.frontmatter["schema"] !== declaredSchemaId;
  });
  const lifecycle = await collectRfcCommandLifecycleViolations(
    workspaceRoot,
    lifecycleFiles,
    allParsedByFile,
    context.commandRegistry,
  );
  for (const violation of lifecycle.violations) {
    addViolation(
      violation.rfcId,
      violation.file,
      violation.rule,
      violation.message,
      violation.severity,
    );
  }

  // RFC-1534: --fix is scoped to the V-19 amends/amendedBy counterpart only —
  // it re-applies the same line-level merge rfc.create --amends performs, then
  // drops the repaired violations so the run reflects the post-fix state.
  const fix = input.flags["fix"] === true;
  const fixes: Array<{ file: string; key: string; added: string[] }> = [];
  if (fix) {
    const V19_ASYMMETRY =
      /^(\S+)\.(amends|amendedBy) includes (\S+), but \3\.(amends|amendedBy) does not include \1$/;
    const repaired = new Set<RfcValidationViolation>();
    for (const v of violations) {
      if (v.rule !== "V-19") continue;
      const m = v.message.match(V19_ASYMMETRY);
      if (!m) continue;
      const [, fromId, , refId, missingKey] = m;
      const entry = allParsed.get(refId!);
      if (!entry) continue;
      const wrote = await appendRfcFrontmatterListEntry(
        path.join(rfcDirPath, entry.fileName),
        missingKey!,
        [fromId!],
      );
      if (wrote) {
        repaired.add(v);
        fixes.push({ file: `${RFC_DIR}/${entry.fileName}`, key: missingKey!, added: wrote.added });
      }
    }
    for (const v of repaired) violations.splice(violations.indexOf(v), 1);
    if (outputFormat === "pretty") {
      for (const f of fixes) {
        logger.info(`rfc.validate fix: merged ${f.added.join(", ")} into ${f.key} of ${f.file}`);
      }
    }
  }

  const hasErrors = violations.some((v) => v.severity === "error");
  const resultStatus = hasErrors ? "fail" : "pass";

  if (outputFormat === "pretty") {
    if (violations.every((v) => v.severity === "info")) {
      for (const v of violations) logger.info(`[INFO] ${v.rfcId} ${v.rule}: ${v.message}`);
      logger.success(`All ${filesToValidate.length} RFC(s) passed validation.`);
    } else {
      logger.section(`RFC Validation (${filesToValidate.length} file(s))`);
      for (const v of violations) {
        const prefix = v.severity === "error" ? "ERROR" : v.severity === "info" ? "INFO" : "WARN";
        logger[v.severity === "error" ? "error" : v.severity === "info" ? "info" : "warn"](
          `[${prefix}] ${v.rfcId} ${v.rule}: ${v.message}`,
        );
      }
      const errorCount = violations.filter((v) => v.severity === "error").length;
      const warnCount = violations.filter((v) => v.severity === "warning").length;
      const parts: string[] = [];
      if (errorCount > 0) parts.push(`${errorCount} error${errorCount === 1 ? "" : "s"}`);
      if (warnCount > 0) parts.push(`${warnCount} warning${warnCount === 1 ? "" : "s"}`);
      const counts = parts.join(", ");
      if (errorCount > 0) {
        logger.error(counts);
      } else {
        logger.warn(`${counts} — passed`);
      }
    }
  }

  return {
    data: {
      command: "rfc.validate",
      status: resultStatus,
      count: filesToValidate.length,
      violations,
      markers: allMarkers,
      coverage: coverage.length > 0 ? coverage : undefined,
      delta,
      ...(fixes.length > 0 ? { fixes } : {}),
    },
    exitCode: hasErrors ? 1 : 0,
    summary: hasErrors
      ? `${violations.filter((v) => v.severity === "error").length} error${violations.filter((v) => v.severity === "error").length === 1 ? "" : "s"} found`
      : `All ${filesToValidate.length} RFC(s) passed validation`,
    nextSteps: hasErrors
      ? [
          {
            action: `Fix the ${violations.filter((v) => v.severity === "error").length} error${violations.filter((v) => v.severity === "error").length === 1 ? "" : "s"} above, then re-run: pnpm exec forge run rfc.validate`,
            kind: "required",
          },
        ]
      : undefined,
  };
}
