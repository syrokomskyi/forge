/*
<MODULE_CONTRACT>
<purpose>Maintains packages/os/site-kernel/src/rfc/handlers/list-create.ts as an authored site-kernel authored module so agents can evolve it without rediscovering local boundaries.</purpose>
<non-goals>
  <item>Do not introduce app-specific runtime composition or deployment behavior into this reusable package source file.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0028: fail-closed shared ID reservation and exclusive RFC materialization</item>
  <item>RFC-1534: --amends flag seeds amends: and merges the draft id into the amended file's amendedBy[] in the same pass (line-level, F-0056); unreadable counterpart downgrades to a pending report.</item>
  <item>RFC-1514: attach corrected invocations to blocking diagnostics so retry is one-shot</item>
  <item>RFC-1536: owning-checkout routing, FLOW-OPEN-01 dirty-primary warning, shared governance-id allocation (RFC+ADR)</item>
  <item>RFC-1546: derive-and-repair recoverable state across flow surfaces (AC-1..AC-5)</item>
  <item>RFC-1536: degrade rfc.create session hint when the enclosing repo is unverifiable</item>
  <history>RFC-0303, RFC-1097, RFC-1138, RFC-1139, RFC-1364, RFC-1467, RFC-1482</history>
</CHANGE_SUMMARY>
*/

import { ambientIo as fs, assertWriteFileExclusive, resolveIo } from "../../../src/utils/io.ts";
import path from "node:path";
import { toKebabCase } from "../../../src/utils/string-utils.ts";
import {
  appendRfcFrontmatterListEntry,
  listRfcFiles,
  readAndParseRfc,
  rfcFileMatchesId,
} from "../frontmatter-io.ts";
import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
} from "../../../src/types.ts";
import type {
  RfcListEntry,
  RfcListResult,
  RfcCreateResult,
  RfcNextIdResult,
  RfcStatus,
  RfcKind,
  RfcScope,
} from "../types.ts";
import { RFC_DIR, RFC_KINDS, RFC_SCOPES, RFC_METADATA_CUTOFF } from "../types.ts";
import { DNA_DOCS, loadInvariantIds, toIsoDate, resolveRfcTemplate } from "./shared.ts";
import { controlPlaneEnforcementActive } from "../../../src/business/dispatch.ts";
import { resolveContainedPhysicalPath } from "../../../src/business/document-rulebook.ts";
import { businessDiscoverySync } from "../../../src/business/runtime.ts";
import { loadBusinessManifest } from "../../../src/business/manifest.ts";
import { reserveNextGovernanceId, writeGovernanceFileExclusive, frontmatterIdValues } from "../next-id.ts";
import { currentBranch } from "../../flow/git.ts";
import { REGEN_FLAGS } from "../../core/archive-regen.ts";
import {
  collectDecisionLog,
  scoreDecisions,
  REPROPOSED_SCORE,
  REVIEW_SCORE,
  TERMINAL_KINDS,
} from "../decision-log.ts";
import type { ConsultedDecision } from "../types.ts";

function parseSatisfiesFlag(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

async function assertSatisfiesIdsExist(workspaceRoot: string, satisfies: string[]): Promise<void> {
  if (satisfies.length === 0) return;

  const validDnaIds = await loadInvariantIds(workspaceRoot, DNA_DOCS, "DNA");
  const errors: string[] = [];

  for (const id of satisfies) {
    if (!/^DNA-\d+$/.test(id)) {
      errors.push(`Malformed satisfies entry: "${id}". Must match DNA-N.`);
      continue;
    }
    if (!validDnaIds.has(parseInt(id.slice(4), 10))) {
      errors.push(`Unknown DNA invariant: ${id} (not found in ${DNA_DOCS.join(", ")}).`);
    }
  }

  if (errors.length > 0) {
    throw new Error(errors.join(" "));
  }
}

export async function runRfcList(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<RfcListResult>> {
  const { workspaceRoot, logger, outputFormat } = context;
  const rfcDirPath = path.join(workspaceRoot, RFC_DIR);

  const filterStatus = input.flags["status"] as string | undefined;
  const filterKind = input.flags["kind"] as string | undefined;
  const filterOwner = input.flags["owner"] as string | undefined;
  const filterBatch = input.flags["batch"] as string | undefined;

  const files = await listRfcFiles(rfcDirPath);
  const entries: RfcListEntry[] = [];

  for (const fileName of files) {
    const result = await readAndParseRfc(rfcDirPath, fileName);
    if (!result || "error" in result) continue;

    const fm = result.parsed.frontmatter;
    const id = String(fm["id"] ?? "");
    const status = String(fm["status"] ?? "") as RfcStatus;
    const kind = String(fm["kind"] ?? "") as RfcKind;
    const scope = String(fm["scope"] ?? "") as RfcScope;
    const owners = Array.isArray(fm["owners"]) ? (fm["owners"] as string[]) : [];

    if (filterStatus && status !== filterStatus) continue;
    if (filterKind && kind !== filterKind) continue;
    if (filterOwner && !owners.includes(filterOwner)) continue;
    if (filterBatch && String(fm["batch"] ?? "") !== filterBatch) continue;

    entries.push({
      id,
      title: String(fm["title"] ?? ""),
      status,
      kind,
      scope,
      owners,
      createdAt: String(fm["createdAt"] ?? ""),
      updatedAt: String(fm["updatedAt"] ?? ""),
      file: path.join(RFC_DIR, fileName),
      batch: fm["batch"] ? String(fm["batch"]) : undefined,
      dependsOn: Array.isArray(fm["dependsOn"]) ? (fm["dependsOn"] as string[]) : undefined,
    });
  }

  if (outputFormat === "pretty") {
    if (entries.length === 0) {
      logger.info("No RFCs found matching the given filters.");
    } else {
      logger.section(`RFCs (${entries.length})`);
      for (const entry of entries) {
        const ownerStr = entry.owners.join(", ");
        logger.info(
          `${entry.id}  ${entry.status.padEnd(12)} ${entry.kind.padEnd(14)} ${entry.title}  [${ownerStr}]`,
        );
      }
    }
  }

  return {
    data: {
      command: "rfc.list",
      status: "ok",
      count: entries.length,
      entries,
    },
    summary: `${entries.length} RFC(s) found`,
    nextSteps:
      entries.length === 0
        ? [
            {
              action: `Create a new RFC: pnpm exec forge rfc.create --title "..."`,
              kind: "optional",
            },
          ]
        : undefined,
  };
}

export async function runRfcCreate(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<RfcCreateResult>> {
  const { workspaceRoot, logger, outputFormat } = context;
  const rfcDirPath = path.join(workspaceRoot, RFC_DIR);

  const title = input.flags["title"] as string | undefined;
  if (!title) {
    throw new Error(
      'rfc.create requires --title flag, e.g. --title "Add structure.validate command"',
    );
  }

  const kind = (input.flags["kind"] as string | undefined) ?? "architecture";
  const scope = (input.flags["scope"] as string | undefined) ?? "workspace";
  const satisfies = parseSatisfiesFlag(input.flags["satisfies"]);
  // RFC-1534: --amends RFC-NNNN declares the draft amends an existing RFC —
  // the create pass writes the amendedBy counterpart on the amended file in
  // the same pass so V-19 never sees the asymmetry.
  const amendsRaw = input.flags["amends"];
  const amendsId =
    typeof amendsRaw === "string" ? amendsRaw.trim().toUpperCase() || undefined : undefined;

  // RFC-1482: seed commands.proposed/commands.added at authoring time so the
  // draft's acceptance block can carry reachable-probe stubs (V-45) instead of
  // discovering the breach on the first validate cycle.
  const proposed = parseSatisfiesFlag(input.flags["proposed"]);
  const added = parseSatisfiesFlag(input.flags["added"]);

  // Product kind/scope enums apply only under product doctrine. When a
  // declared business schema governs creation, template substitution and the
  // rulebook conformance gate below are the constraints — the product enum
  // vocabulary is not the business document's vocabulary.
  // Doctrine is topology-first: inside business enforcement territory the
  // business registry owns creation whether or not it exists yet — a missing
  // registry is the BIZ-DOC-01 refusal below, never a silent fallthrough to
  // product rules (which would demand product DNA metadata before the typed
  // diagnostic AC-1 requires). Outside enforcement, product doctrine governs.
  const enforcementActive = controlPlaneEnforcementActive(workspaceRoot);
  const productDoctrine = !enforcementActive;
  if (productDoctrine && !RFC_KINDS.includes(kind as RfcKind)) {
    throw new Error(`Invalid kind: ${kind}. Must be one of: ${RFC_KINDS.join(", ")}`);
  }
  if (productDoctrine && !RFC_SCOPES.includes(scope as RfcScope)) {
    throw new Error(`Invalid scope: ${scope}. Must be one of: ${RFC_SCOPES.join(", ")}`);
  }

  const today = toIsoDate(new Date());
  // The --satisfies DNA-metadata requirement is product doctrine: it keys on
  // product kind vocabulary, which does not govern schema-declared business
  // documents. productDoctrine is computed below from the declared registry.
  const requiresSatisfies =
    today >= RFC_METADATA_CUTOFF && (kind === "architecture" || kind === "contract");

  if (productDoctrine && requiresSatisfies && satisfies.length === 0) {
    throw new Error(
      `rfc.create requires --satisfies DNA-N for ${kind} RFCs created on or after ${RFC_METADATA_CUTOFF} (RFC-0331).`,
    );
  }
  if (productDoctrine) await assertSatisfiesIdsExist(workspaceRoot, satisfies);

  // RFC-0045 contract 1: in business-root territory (direct mode) document
  // creation requires a declared documents registry — a schema-less root must
  // never admit a shape the downstream lifecycle cannot execute. Products are
  // unaffected: controlPlaneEnforcementActive is false inside managed product
  // territory, where product doctrine owns the template.
  let templatePath = resolveRfcTemplate(workspaceRoot);
  let declaredSchema: string | undefined;
  if (controlPlaneEnforcementActive(workspaceRoot)) {
    const discovery = businessDiscoverySync(workspaceRoot);
    const businessRoot = discovery.root;
    const business = businessRoot !== null ? await loadBusinessManifest(businessRoot) : null;
    const declared = business?.documents?.rfc;
    // Uncertainty refuses even with a declared registry: the manifest was
    // read through the same unproven evidence chain discovery flagged, so its
    // declarations cannot authorize creation either.
    if (!declared || discovery.uncertain) {
      // Diagnose the ACTUAL cause: uncertainty and a missing registry are
      // different defects with different remedies — conflating them sends the
      // operator to declare a registry they may already have.
      const uncertain = discovery.uncertain;
      const message = uncertain
        ? "business-territory discovery is uncertain — malformed declaration evidence means no registry (even a valid declared one) can authorize document creation here"
        : "business control plane has no declared documents.rfc registry — document creation at this topology lacks the schema capability the downstream lifecycle requires";
      const fixHint = uncertain
        ? "resolve the malformed forge.yaml evidence making discovery uncertain (validate every business-shaped manifest in the chain), then re-run rfc.create"
        : "declare business.documents.rfc (schema, template, rulebook) in the root forge.yaml, then re-run rfc.create";
      const nextAction = uncertain
        ? "resolve malformed declaration evidence in the discovery chain"
        : "declare business.documents.rfc in the root forge.yaml";
      return {
        data: {
          command: "rfc.create",
          status: "blocked",
          blocked: true,
          diagnostics: [
            {
              ruleId: "BIZ-DOC-01",
              severity: "error",
              message,
              fixHint,
            },
          ] as never,
        } as RfcCreateResult,
        exitCode: 1,
        summary: `[rfc.create] refused: BIZ-DOC-01 ${uncertain ? "uncertain business-territory discovery" : "no declared documents.rfc registry at business root"}`,
        nextSteps: [
          {
            action: nextAction,
            kind: "required",
          },
        ],
      };
    }
    templatePath = resolveContainedPhysicalPath(businessRoot as string, declared.template);
    declaredSchema = declared.schema;
  }
  const revisitRequested = typeof input.flags["revisit"] === "string" && (input.flags["revisit"] as string).trim() !== "";
  if (declaredSchema !== undefined && (proposed.length > 0 || added.length > 0 || satisfies.length > 0 || revisitRequested)) {
    // --proposed/--added seed product acceptance-probe doctrine (V-45):
    // commands.* buckets, reachable-probe stubs, the ecosystem manifest regen
    // trigger. A declared business document has no product acceptance block —
    // silently dropping the flags would be a creation-time lie, so creation
    // refuses typed and names the doctrine boundary.
    return {
      data: {
        command: "rfc.create",
        status: "blocked",
        blocked: true,
        diagnostics: [
          {
            ruleId: "BIZ-DOC-02",
            severity: "error",
            message: "--proposed/--added/--satisfies/--revisit are product doctrine (acceptance probes RFC-1482, DNA metadata RFC-0331, decision-log reproposal RFC-1467) — declared business schemas carry neither a product acceptance block nor product DNA vocabulary nor the product decision log, so the flags cannot be honoured honestly",
            fixHint: "drop --proposed/--added/--satisfies/--revisit for declared-schema documents, or express acceptance, lineage, and precedent semantics in the declared rulebook itself",
          },
        ] as never,
      } as RfcCreateResult,
      exitCode: 1,
      summary: "[rfc.create] refused: BIZ-DOC-02 product-doctrine flags in declared territory",
      nextSteps: [
        {
          action: "drop --proposed/--added/--satisfies/--revisit or encode the semantics in the declared rulebook",
          kind: "required",
        },
      ],
    };
  }
  let templateContent: string;
  try {
    templateContent = await fs.readFile(templatePath);
  } catch {
    throw new Error(`RFC template not found at ${templatePath}.`);
  }

  const kebabTitle = toKebabCase(title);

  // RFC-0329: consult decision log before scaffolding. RFC-1467: scoring
  // runs untruncated for the collision bands — the `consultedDecisions`
  // payload stays capped at the display limit.
  // The near-duplicate/revisit machinery is product RFC doctrine: it decides
  // whether creation is allowed and injects product related/Decision content.
  // Declared business schemas do not inherit it — their governance semantics
  // belong to the declared rulebook, not to RFC-1467 reproposal bands.
  let consultedDecisions: ConsultedDecision[] = [];
  let scoredAll: ConsultedDecision[] = [];
  if (declaredSchema === undefined) {
    try {
      const logEntries = await collectDecisionLog(rfcDirPath);
      scoredAll = scoreDecisions(title, logEntries, Number.MAX_SAFE_INTEGER);
      consultedDecisions = scoredAll.slice(0, 5);
    } catch {
      // graceful degradation — never block creation
    }
  }

  if (outputFormat === "pretty") {
    if (consultedDecisions.length > 0) {
      logger.info("Prior decisions to consult:");
      for (const d of consultedDecisions) {
        logger.info(`  ${d.rfcId} [${d.kind}] (score ${d.score}): ${d.title}`);
      }
    } else {
      logger.info("No related prior decisions found.");
    }
  }

  // RFC-1467: near-duplicate gate — terminal-kind hits (rejected-rfc /
  // superseded-rfc) at or above the reproposal threshold block creation
  // until --revisit acknowledges one of the colliding ids; the review band
  // (REVIEW_SCORE..REPROPOSED_SCORE-1) cites hits via `related` + a NEEDS
  // CLARIFICATION marker. rejected-alternative stays informational.
  const revisitRaw = input.flags["revisit"];
  const revisit =
    declaredSchema === undefined && typeof revisitRaw === "string"
      ? revisitRaw.trim().toUpperCase() || undefined
      : undefined;
  // Best-score-per-id — the same RFC can collide via multiple log entries.
  const byId = (hits: ConsultedDecision[]): ConsultedDecision[] => {
    const best = new Map<string, ConsultedDecision>();
    for (const h of hits) {
      const prev = best.get(h.rfcId);
      if (!prev || h.score > prev.score) best.set(h.rfcId, h);
    }
    return [...best.values()].sort((a, b) => b.score - a.score || a.rfcId.localeCompare(b.rfcId));
  };
  const colliding = byId(
    scoredAll.filter((d) => TERMINAL_KINDS.has(d.kind) && d.score >= REPROPOSED_SCORE),
  );
  const collidingIds = colliding.map((d) => d.rfcId);
  // RFC-1514: one-shot correction evidence — the refusal names each
  // precedent's score and which title/text tokens of the proposed title
  // drove it, in pretty text and the machine-readable `colliding[]`.
  const collidingDetail = (entries: ConsultedDecision[]): string =>
    entries
      .map(
        (d) =>
          `${d.rfcId} (score ${d.score}; title tokens: ${d.matchedTitleTokens.join(", ") || "—"}; text tokens: ${d.matchedTextTokens.join(", ") || "—"})`,
      )
      .join("; ");
  const reviewBand = byId(
    scoredAll.filter(
      (d) => TERMINAL_KINDS.has(d.kind) && d.score >= REVIEW_SCORE && d.score < REPROPOSED_SCORE,
    ),
  );
  const reviewBandIds = reviewBand.map((d) => d.rfcId);

  if (revisit && !collidingIds.includes(revisit)) {
    const remedy =
      collidingIds.length > 0
        ? `--revisit must name a colliding precedent — valid candidates: ${collidingIds.join(", ")}.`
        : "No terminal-kind precedent collides with this title — drop --revisit and scaffold normally.";
    if (outputFormat === "pretty") {
      logger.error(`rfc.create refused: ${remedy}`);
      if (colliding.length > 0) logger.error(`collisions: ${collidingDetail(colliding)}`);
    }
    return {
      data: {
        command: "rfc.create",
        status: "blocked",
        blocked: true,
        colliding,
        remedy,
        consultedDecisions,
      },
      summary: `rfc.create refused: ${remedy}`,
      exitCode: 1,
    };
  }

  if (collidingIds.length > 0 && !revisit) {
    const remedy =
      `Re-run with --revisit ${collidingIds[0]} to acknowledge the precedent — the scaffold will cite it ` +
      `in related with a NEEDS CLARIFICATION marker and the draft's Decision must state why it differs ` +
      `from the rejection/supersession rationale. If this is genuinely different work, sharpen the title ` +
      `so it no longer collides at the reproposal threshold (score ≥ ${REPROPOSED_SCORE}). ` +
      `Collisions: ${collidingDetail(colliding)}`;
    if (outputFormat === "pretty") {
      logger.error(
        `rfc.create blocked: ${collidingIds.length} terminal precedent(s) collide — ${collidingDetail(colliding)}`,
      );
      logger.error(remedy);
    }
    return {
      data: {
        command: "rfc.create",
        status: "blocked",
        blocked: true,
        colliding,
        remedy,
        consultedDecisions,
      },
      summary: `rfc.create blocked: terminal precedent ${collidingIds.join(", ")} collides — re-run with --revisit ${collidingIds[0]} to acknowledge`,
      exitCode: 1,
    };
  }

  // Ids cited in the scaffold's `related`: EVERY colliding precedent (a
  // --revisit acknowledges the gate, but sibling collisions still need
  // citation or the draft is born failing V-52) plus every review-band hit.
  const citedIds = [...new Set([...collidingIds, ...reviewBandIds])].sort();

  // RFC-0028: allocation, reservation, and exclusive materialization share
  // the reservation-ledger critical section. A sibling cannot claim the same
  // id, and any shared-evidence or payload failure rolls the claim back rather
  // than materializing duplicate governance identity.
  let nextId = "";
  let relativeFile = "";
  let allocated = false;
  let amendsSync: { amended: string; wroteCounterpart: boolean; warning?: string } | undefined;

  // Declared-schema creation derives its id conventions from the rulebook's
  // idPattern rather than the product RFC-NNNN doctrine. Only the simple
  // ^PREFIX-\d{N}$ shape is supported — anything richer refuses honestly
  // rather than misallocating governance identity.
  let idPrefix = "RFC";
  let idDigits = 4;
  if (declaredSchema !== undefined) {
    const discoveryRb = businessDiscoverySync(workspaceRoot);
    const rulebookPath = resolveContainedPhysicalPath(discoveryRb.root as string, (await loadBusinessManifest(discoveryRb.root as string))?.documents?.rfc?.rulebook ?? "");
    let idPattern: unknown;
    try {
      const { parse: parseYaml } = await import("yaml");
      idPattern = (parseYaml(await fs.readFile(rulebookPath)) as { idPattern?: unknown })?.idPattern;
    } catch {
      idPattern = undefined;
    }
    const patMatch = typeof idPattern === "string" ? idPattern.match(/^\^([A-Za-z]+)-\\d\{(\d+)\}\$$/) : null;
    if (!patMatch) {
      throw new Error(
        `rfc.create: declared rulebook idPattern ${JSON.stringify(idPattern)} is not the supported ^PREFIX-\\d{N}$ shape — schema-aware allocation refuses rather than misallocating governance identity`,
      );
    }
    idPrefix = patMatch[1]!;
    idDigits = parseInt(patMatch[2]!, 10);
  }
  // --amends format validation is doctrine-aware: product doctrine keeps the
  // RFC-NNNN shape; declared territory validates against the declared
  // prefix/width — an identity the corpus cannot carry must be refused before
  // allocation rather than written as a dangling reference.
  // Case-insensitive like every other identity comparison in the lifecycle —
  // a lowercase declared prefix must not make its own ids unreferenceable.
  const amendsShape = new RegExp(`^${idPrefix}-\\d{${idDigits}}$`, "i");
  if (amendsId !== undefined && !amendsShape.test(amendsId)) {
    throw new Error(`rfc.create: --amends must match ${idPrefix}-${"N".repeat(idDigits)} (${idDigits} digits), got "${amendsRaw as string}"`);
  }
  const scanPattern = new RegExp(`^${idPrefix.toLowerCase()}-(\\d{${idDigits}})(?!\\d)`);
  // Frontmatter-carried identity: declared schemas bind the id value, not the
  // filename — a corpus file named arbitrarily still holds allocated identity.
  const idValuePattern = new RegExp(`^${idPrefix}-(\\d{${idDigits}})$`);
  const files = await listRfcFiles(rfcDirPath);
  let maxId = 0;
  for (const f of files) {
    const basename = path.basename(f);
    const match = basename.match(scanPattern);
    if (match) {
      const num = parseInt(match[1]!, 10);
      if (num > maxId) maxId = num;
    }
    if (declaredSchema !== undefined) {
      const absolute = path.join(rfcDirPath, f);
      const content = await fs.readFile(absolute);
      for (const num of frontmatterIdValues(content, idValuePattern, f)) {
        if (num > maxId) maxId = num;
      }
    }
  }
  if (declaredSchema !== undefined && String(maxId + 1).length > idDigits) {
    // Fixed-width identity space exhausted: the next number cannot fit the
    // declared N-digit pattern, so allocation refuses up front instead of
    // burning a durable reservation on a document its own rulebook rejects.
    throw new Error(
      `rfc.create: declared id space ${idPrefix}-\\d{${idDigits}} is exhausted at ${maxId} — the next number does not fit the declared width; widen the rulebook idPattern deliberately`,
    );
  }
  const io = resolveIo(context.io);
  assertWriteFileExclusive(io, "rfc.create");
  const session = await currentBranch(workspaceRoot, io).catch(() => null);

  const buildContent = (rfcId: string): string => {
    let content = templateContent;
    const idPlaceholder = new RegExp(`^id: ${idPrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-0+$`, "m");
    content = content.replace(idPlaceholder, `id: ${rfcId}`);
    content = content.replace(/^title:.*$/m, `title: "${title.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`);
    if (declaredSchema === undefined) {
      // Product doctrine substitution — declared templates own their fields;
      // rewriting kind/scope there would be residual product doctrine inside
      // schema-aware creation.
      content = content.replace(/^kind: \w+$/m, `kind: ${kind}`);
      content = content.replace(/^scope: \w+$/m, `scope: ${scope}`);
    }
    content = content.replace(/^createdAt: YYYY-MM-DD$/m, `createdAt: ${today}`);
    content = content.replace(/^updatedAt: YYYY-MM-DD$/m, `updatedAt: ${today}`);
    if (satisfies.length > 0 && declaredSchema === undefined) {
      // satisfies is product DNA doctrine — declared schemas do not inherit it.
      content = content.replace(
        /^satisfies: \[\]$/m,
        `satisfies:\n${satisfies.map((id) => `  - ${id}`).join("\n")}`,
      );
    }
    if (amendsId) {
      content = content.replace(/^amends: \[\]$/m, `amends:\n  - ${amendsId}`);
    }
    if (proposed.length > 0 && declaredSchema === undefined) {
      content = content.replace(
        /^  proposed: \[\]$/m,
        `  proposed:\n${proposed.map((name) => `    - ${name}`).join("\n")}`,
      );
    }
    if (added.length > 0 && declaredSchema === undefined) {
      content = content.replace(
        /^  added: \[\]$/m,
        `  added:\n${added.map((name) => `    - ${name}`).join("\n")}`,
      );
    }
    const probeSeeds = declaredSchema === undefined ? [...proposed, ...added] : [];
    if (probeSeeds.length > 0) {
      const stubs = probeSeeds
        .map((name) => `  - probe: reachable\n    criterion: AC-1\n    command: "${name}"`)
        .join("\n");
      const closing = content.indexOf("\n---\n");
      if (closing !== -1) {
        content =
          content.slice(0, closing + 1) + `acceptance:\n${stubs}\n` + content.slice(closing + 1);
      }
    }
    if (citedIds.length > 0) {
      const relatedEntries = citedIds.map((id) => `  - ${id}`).join("\n");
      content = /^related:$/m.test(content)
        ? content.replace(/^related:$/m, `related:\n${relatedEntries}`)
        : content.replace(/^related: \[\]$/m, `related:\n${relatedEntries}`);
      const siblingCollisions = collidingIds.filter((id) => id !== revisit);
      const marker = revisit
        ? `> NEEDS CLARIFICATION: ${revisit} is a rejected/superseded precedent acknowledged via --revisit — the Decision must state why this proposal differs from the earlier rejection or supersession rationale.` +
          (siblingCollisions.length > 0
            ? `\n> NEEDS CLARIFICATION: additional terminal precedent(s) ${siblingCollisions.join(", ")} collide at the reproposal threshold — the Decision must also distinguish them.`
            : "") +
          (reviewBandIds.length > 0
            ? `\n> NEEDS CLARIFICATION: near-duplicate precedent(s) ${reviewBandIds.join(", ")} scored in the review band — cite them or distinguish scope in the Decision.`
            : "")
        : `> NEEDS CLARIFICATION: near-duplicate precedent(s) ${reviewBandIds.join(", ")} scored in the review band — cite them or distinguish scope in the Decision.`;
      content = content.replace(/^## Decision$/m, `## Decision\n\n${marker}\n`);
    }
    // The heading placeholder derives from the id conventions in force —
    // hardcoding the product RFC-0000 shape would leave declared-schema
    // documents carrying their template's placeholder heading forever.
    const headingPlaceholder = new RegExp(`^# ${idPrefix}-0+: .+$`, "m");
    return content.replace(headingPlaceholder, `# ${rfcId}: ${title}`);
  };

  const allocation = await reserveNextGovernanceId(
    io,
    workspaceRoot,
    "rfc",
    maxId,
    session,
    undefined,
    async (candidate) => {
      const paddedNum = String(candidate).padStart(idDigits, "0");
      const nextSlug = `${idPrefix.toLowerCase()}-${paddedNum}`;
      nextId = `${idPrefix}-${paddedNum}`;
      const fileName = `${nextSlug}-${kebabTitle}.md`;
      const targetPath = path.join(rfcDirPath, fileName);
      const built = buildContent(nextId);
      if (declaredSchema !== undefined) {
        // The strong invariant: never materialize a document that fails its
        // own declared rulebook. Template substitution is best-effort over
        // arbitrary declared templates; the conformance gate is what makes
        // "declared data, not doctrine" honest.
        const { loadDocumentRulebook, validateAgainstRulebook } = await import("../../../src/business/document-rulebook.ts");
        const fmMatch = built.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
        const { parse: parseYaml } = await import("yaml");
        const fm = fmMatch ? ((parseYaml(fmMatch[1] ?? "") ?? {}) as Record<string, unknown>) : {};
        const body = fmMatch?.[2] ?? built;
        const rbRoot = businessDiscoverySync(workspaceRoot).root as string;
        const rbEntry = (await loadBusinessManifest(rbRoot))?.documents?.rfc;
        const rulebook = await loadDocumentRulebook(resolveContainedPhysicalPath(rbRoot, rbEntry?.rulebook ?? ""));
        // Identity integrity: the generated frontmatter id must BE the
        // allocated id — a template whose id line the substitution did not
        // rewrite (quoted, differently shaped placeholder) would otherwise
        // materialize a stale or duplicate governance identity that still
        // matches the rulebook pattern.
        // Schema binding: the materialized document must declare the schema
        // it was created under — otherwise it is born failing BIZ-DOC-V6 in
        // validation, a creation-time lie about conformance.
        if (fm["schema"] !== declaredSchema) {
          throw new Error(
            `rfc.create: generated schema ${JSON.stringify(fm["schema"])} does not equal the declared schema ${declaredSchema} — the declared template must carry \`schema: ${declaredSchema}\``,
          );
        }
        // Title integrity: substitution over arbitrary declared templates is
        // best-effort; a stale template title must never reach the corpus.
        if (fm["title"] !== title) {
          throw new Error(
            `rfc.create: generated title ${JSON.stringify(fm["title"])} does not equal the requested title ${JSON.stringify(title)} — the declared template's title line could not be substituted`,
          );
        }
        if (amendsId !== undefined) {
          // Relation integrity: a requested --amends that substitution could
          // not carry into the document must never materialize — otherwise
          // the counterpart would gain a backward amendedBy edge against a
          // document lacking the forward relation, a one-sided lie.
          const amendsEntries = Array.isArray(fm["amends"]) ? (fm["amends"] as unknown[]) : [];
          if (!amendsEntries.map(String).includes(amendsId)) {
            throw new Error(
              `rfc.create: generated document does not carry the requested amends ${amendsId} — the declared template needs an \`amends: []\` line for substitution, or the relationship does not belong to this schema`,
            );
          }
        }
        if (fm["id"] !== nextId) {
          throw new Error(
            `rfc.create: generated id ${JSON.stringify(fm["id"])} does not equal the allocated id ${nextId} — the declared template's id placeholder must be an unquoted \`id: ${idPrefix}-0000\`-style line for substitution`,
          );
        }
        const violations = validateAgainstRulebook(fm, body, rulebook);
        if (violations.length > 0) {
          throw new Error(
            `rfc.create: generated content fails the declared rulebook — ${violations.map((v) => `${v.rule} ${v.message}`).join("; ")}`,
          );
        }
      }
      await writeGovernanceFileExclusive(io, targetPath, built);
      relativeFile = path.join(RFC_DIR, fileName);
      allocated = true;
    },
    undefined,
    // Declared-schema allocation scans the custom id shape on shared primary/
    // develop surfaces too — otherwise a custom id landed in primary but absent
    // from this checkout could be allocated twice under a different slug.
    declaredSchema !== undefined ? scanPattern : undefined,
    declaredSchema !== undefined ? idValuePattern : undefined,
    declaredSchema !== undefined ? idDigits : undefined,
  );
  if (allocation.warnings.length > 0) {
    throw new Error(
      `rfc.create: shared governance id allocation or materialization failed closed — ${allocation.warnings.join("; ")}`,
    );
  }
  if (!allocated) {
    throw new Error("rfc.create: shared governance id allocation did not materialize the draft");
  }
  const idSource = allocation.source;
  if (amendsId) {
    let amendedFile: string | undefined;
    for (const f of files) {
      // Declared territory: the frontmatter id IS the identity regardless of
      // filename shape — a filename-prefix prefilter would skip arbitrarily
      // named documents the schema itself legitimizes. Product doctrine keeps
      // the cheap filename gate before the deeper parse.
      if (declaredSchema === undefined && !rfcFileMatchesId(f, amendsId)) continue;
      const r = await readAndParseRfc(rfcDirPath, f);
      if (
        r &&
        "parsed" in r &&
        String(r.parsed.frontmatter["id"] ?? "").toUpperCase() === amendsId &&
        // Declared territory: only a document of the SAME declared schema is a
        // legitimate counterpart — an overlapping id space must never pull a
        // foreign-schema document (or a product RFC) under this rulebook's
        // judgment and mutation.
        (declaredSchema === undefined || r.parsed.frontmatter["schema"] === declaredSchema)
      ) {
        amendedFile = f;
        break;
      }
    }
    let wrote = false;
    let rollbackWarning: string | undefined;
    if (declaredSchema !== undefined && amendedFile !== undefined) {
      // Exact write-validate-rollback: only the ACTUAL merged content is
      // authoritative — simulating the merge diverges from the append helper's
      // real behavior (a scalar amendedBy stays in place while list items are
      // inserted after it) and any pre-computation races the helper's own
      // re-read. So the write happens, the merged result is validated against
      // the declared rulebook, and any newly introduced violation rolls the
      // file back byte-identical: the counterpart is never left nonconforming
      // by this write, and pre-existing violations never block it.
      const counterpartPath = path.join(rfcDirPath, amendedFile);
      try {
        const { loadDocumentRulebook, validateAgainstRulebook } = await import("../../../src/business/document-rulebook.ts");
        const rbRoot = businessDiscoverySync(workspaceRoot).root as string;
        const rbEntry = (await loadBusinessManifest(rbRoot))?.documents?.rfc;
        const rb = await loadDocumentRulebook(resolveContainedPhysicalPath(rbRoot, rbEntry?.rulebook ?? ""));
        const keyViolations = async (raw: string) => {
          // CRLF-aware like the shared frontmatter parser — an LF-only fence
          // regex would class every CRLF counterpart as unparseable on both
          // sides of the merge and silently bypass the violation comparison.
          const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
          if (!m) return new Set(["unparseable"]);
          const { parse: parseYaml } = await import("yaml");
          const fm = (parseYaml(m[1] ?? "") ?? {}) as Record<string, unknown>;
          return new Set(validateAgainstRulebook(fm, m[2] ?? "", rb).map((v) => `${v.rule}:${v.message}`));
        };
        const snapshot = await fs.readFile(counterpartPath);
        // Re-prove identity and schema on the exact bytes about to be amended:
        // the resolution-time check raced any concurrent rewrite of this path,
        // and mutating a foreign-schema document under this rulebook's
        // judgment is worse than skipping the sync.
        {
          const m = snapshot.match(/^---\r?\n([\s\S]*?)\r?\n---/);
          const { parse: parseYaml } = await import("yaml");
          const fmSnap = m ? ((parseYaml(m[1] ?? "") ?? {}) as Record<string, unknown>) : {};
          if (
            String(fmSnap["id"] ?? "").toUpperCase() !== amendsId ||
            fmSnap["schema"] !== declaredSchema
          ) {
            rollbackWarning = "counterpart bytes no longer carry the expected identity/schema at write time — a concurrent rewrite raced the resolution; amendedBy counterpart pending";
            throw new Error("counterpart-identity-mismatch");
          }
        }
        const before = await keyViolations(snapshot);
        const mergedResult = await appendRfcFrontmatterListEntry(counterpartPath, "amendedBy", [nextId]);
        const preMergeContent = mergedResult?.preMergeContent;
        const merged = mergedResult === undefined ? undefined : { added: mergedResult.added };
        if (merged !== undefined) {
          let introduced = true;
          let mergedRaw: string | undefined;
          let mergePresent = false;
          try {
            mergedRaw = await fs.readFile(counterpartPath);
            const after = await keyViolations(mergedRaw);
            introduced = ![...after].every((v) => before.has(v));
            // Race honesty: the content validated must actually carry the
            // merge AND the expected identity/schema — a concurrent overwrite
            // can validate clean while lacking nextId entirely or carrying a
            // foreign document, and claiming the write then would be a lie.
            const m = mergedRaw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
            if (m) {
              const { parse: parseYaml } = await import("yaml");
              const fmNow = (parseYaml(m[1] ?? "") ?? {}) as Record<string, unknown>;
              const entries = Array.isArray(fmNow["amendedBy"]) ? fmNow["amendedBy"] : [];
              mergePresent =
                entries.map(String).includes(nextId) &&
                String(fmNow["id"] ?? "").toUpperCase() === amendsId &&
                fmNow["schema"] === declaredSchema;
            }
          } catch {
            introduced = true;
          }
          if (!introduced && !mergePresent) {
            rollbackWarning = "counterpart write validation read foreign content — a concurrent edit raced the merge; amendedBy counterpart pending";
          }
          if (introduced) {
            // Compare-then-rollback: restore the snapshot only when the file
            // still carries exactly the merged content that was validated —
            // otherwise a concurrent edit landed after the merge and restoring
            // would silently destroy it. A failed or interfered rollback is
            // reported honestly in the payload rather than swallowed.
            try {
              const current = await fs.readFile(counterpartPath);
              if (mergedRaw !== undefined && current === mergedRaw) {
                // Restore the bytes the merge actually built on — the helper
                // re-reads before merging, so preMergeContent already carries
                // any concurrent edit that landed before that re-read;
                // restoring the older snapshot would destroy it.
                await fs.writeFile(counterpartPath, preMergeContent ?? snapshot);
                // Verify-after-restore: the rollback is only honest when the
                // file now carries the snapshot byte-identical — a concurrent
                // writer racing the restore is reported, not hidden.
                const restored = await fs.readFile(counterpartPath);
                // Verify against the bytes actually restored — the helper's
                // pre-merge content, not the older snapshot — so a correctly
                // incorporated concurrent edit does not produce a false alarm.
                const restoreTarget = preMergeContent ?? snapshot;
                rollbackWarning =
                  restored === restoreTarget
                    ? "counterpart write rolled back: the merge introduced a declared-rulebook violation — amendedBy counterpart pending"
                    : "counterpart rollback raced a concurrent writer — the file state is unknown and needs manual reconciliation";
              } else {
                rollbackWarning = "counterpart write introduced a declared-rulebook violation but a concurrent edit intervened — the file was left as-is and needs manual reconciliation";
              }
            } catch {
              rollbackWarning = "counterpart rollback itself failed — the counterpart may carry a declared-rulebook violation and needs manual reconciliation";
            }
          } else if (mergePresent) {
            wrote = true;
          }
        }
      } catch {
        // Rulebook load or io failure fails closed: no admissible write is
        // claimed, and the helper's own atomicity governs any partial state.
      }
    } else if (declaredSchema === undefined) {
      try {
        wrote =
          amendedFile !== undefined &&
          (await appendRfcFrontmatterListEntry(
            path.join(rfcDirPath, amendedFile),
            "amendedBy",
            [nextId],
          )) !== undefined;
      } catch {
        // The RFC draft and its reservation are already durable. A failed
        // counterpart update is advisory and must not roll back identity.
      }
    }
    amendsSync = { amended: amendsId, wroteCounterpart: wrote, ...(rollbackWarning !== undefined ? { warning: rollbackWarning } : {}) };
  }

  // RFC-1546: seeded commands.* buckets invalidate the ecosystem manifest —
  // regenerate in the same invocation so the commit gate doesn't refuse on
  // stale docs/ecosystem.generated.yaml. Advisory: the create succeeded; a
  // missing invoke port or a failed regen only lands in the data payload.
  let manifestRegen: { invoked: boolean; ok: boolean; summary?: string } | undefined;
  if (proposed.length > 0 || added.length > 0) {
    if (context.invoke) {
      const regen = await context.invoke(
        "ecosystem.manifest.generate",
        REGEN_FLAGS["ecosystem.manifest.generate"] ?? {},
      );
      manifestRegen = {
        invoked: true,
        ok: regen.ok !== false && (regen.exitCode === undefined || regen.exitCode === 0),
        ...(regen.summary !== undefined ? { summary: regen.summary } : {}),
      };
      if (!manifestRegen.ok) {
        logger.warn(
          `rfc.create: ecosystem.manifest.generate failed — ${regen.summary ?? `exit ${regen.exitCode}`} — regenerate before committing`,
        );
      }
    } else {
      manifestRegen = { invoked: false, ok: false };
    }
  }

  if (outputFormat === "pretty") {
    logger.success(`Created ${nextId}: ${title}`);
    logger.info(`File: ${relativeFile}`);
    logger.info(`Template: full`);
    if (revisit) {
      logger.info(`Acknowledged precedent via --revisit: ${revisit} (cited in related)`);
    }
    if (reviewBandIds.length > 0) {
      logger.info(
        `Near-duplicate precedent(s) cited in related: ${reviewBandIds.join(", ")} — distinguish or cite them in the Decision`,
      );
    }
    if (amendsSync) {
      if (amendsSync.wroteCounterpart) {
        logger.info(`amends: wrote amendedBy counterpart on the ${amendsSync.amended} file`);
      } else {
        logger.warn(
          `amends: draft created but amendedBy counterpart on ${amendsSync.amended} is pending — write it by hand or run rfc.validate --fix`,
        );
      }
    }
    logger.info("Status: draft (only a human with role 'architecture' may change status)");
  }

  return {
    data: {
      command: "rfc.create",
      status: "ok",
      file: relativeFile,
      id: nextId,
      idSource,
      satisfies,
      consultedDecisions,
      ...(colliding.length > 0 ? { colliding, blocked: false } : {}),
      ...(reviewBand.length > 0 ? { reviewBand } : {}),
      ...(amendsSync ? { amendsSync } : {}),
      ...(manifestRegen ? { manifestRegen } : {}),
    },
    summary: `Created ${nextId}: ${title}`,
    nextSteps: [
      {
        action: `Validate the RFC: pnpm exec forge rfc.validate --id ${nextId}`,
        kind: "optional",
      },
    ],
  };
}

export async function runRfcNextId(
  _input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<RfcNextIdResult>> {
  const { workspaceRoot, logger, outputFormat } = context;
  const rfcDirPath = path.join(workspaceRoot, RFC_DIR);

  const files = await listRfcFiles(rfcDirPath);
  let maxId = 0;
  for (const f of files) {
    const basename = path.basename(f);
    const match = basename.match(/^rfc-(\d{4})/);
    if (match) {
      const num = parseInt(match[1]!, 10);
      if (num > maxId) maxId = num;
    }
  }

  const nextNumber = maxId + 1;
  const paddedNum = String(nextNumber).padStart(4, "0");
  const nextId = `RFC-${paddedNum}`;
  const maxExistingId = maxId > 0 ? `RFC-${String(maxId).padStart(4, "0")}` : "none";

  if (outputFormat === "pretty") {
    logger.info(`Next free RFC number: ${nextId} (scanned ${files.length} files)`);
  }

  return {
    data: {
      command: "rfc.next-id",
      nextId,
      nextNumber,
      maxExistingId,
      scannedFiles: files.length,
    },
    summary: `Next RFC number: ${nextId}`,
    nextSteps: [
      {
        action: `Create the RFC: pnpm exec forge run rfc.create --title "..."`,
        kind: "optional",
      },
    ],
  };
}
