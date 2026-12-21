/*
<MODULE_CONTRACT>
<purpose>RFC-0087 read-only control-plane fleet projection mode of remediation.briefing.</purpose>
<non-goals><item>No writes inside product repositories; no central canonical ledger.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial fleet projection.</item></CHANGE_SUMMARY>
*/

import { join, basename } from "node:path";
import { parse as parseYaml } from "yaml";

import type { ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../../../src/types.ts";
import { resolveIo } from "../../../src/utils/io.ts";
import { remediationEventSchema, remediationFleetProjectionSchema, type StoredRemediationEvent } from "../schemas.ts";
import { deriveRemediationProposals } from "../derive.ts";
import { deriveRemediationState } from "../state.ts";
import { sha256Text } from "../store.ts";
import { remediationEventIntegrityProblem } from "../event-integrity.ts";
import type { RemediationBriefingResult } from "./briefing.ts";

function safeStamp(date: Date): string { return date.toISOString().replace(/:/g, "-").replace(/\./, "-"); }

export async function runRemediationFleetBriefing(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<RemediationBriefingResult>> {
  const io = resolveIo(context.io);
  const fleetRootFlag = String(input.flags["fleet-root"]);
  if (fleetRootFlag.startsWith("/") || fleetRootFlag.includes("..")) {
    return { data: { command: "remediation.briefing", status: "fail", artifacts: [], counts: {}, diagnostics: [{ rule: "REM-FLEET-01", message: "--fleet-root must be workspace-relative and non-escaping" }] }, exitCode: 1, summary: "fleet projection refused" };
  }
  const fleetRoot = join(context.workspaceRoot, fleetRootFlag);
  const diagnostics: Array<{ rule: string; message: string }> = [];
  const products: unknown[] = [];
  try {
    const entries = await io.readdir(fleetRoot);
    for (const entry of entries.filter((e) => e.isDirectory).sort((a, b) => a.name.localeCompare(b.name))) {
      const root = join(fleetRoot, entry.name);
      const head = await io.exec("git", ["rev-parse", "HEAD"], { cwd: root, timeoutMs: 10000 });
      if (head.exitCode !== 0) continue;
      const listing = await io.exec("git", ["ls-tree", "-r", "--name-only", "HEAD", "docs/remediation/events"], { cwd: root, timeoutMs: 10000 });
      const paths = listing.exitCode === 0 ? listing.stdout.split("\n").filter((x) => x.endsWith(".yaml")) : [];
      let eventCount = 0; let error: string | null = listing.exitCode === 0 ? null : `cannot list committed remediation events (git exit ${listing.exitCode})`; const digests: Array<{ path: string; sha256: string }> = [];
      const valid: StoredRemediationEvent[] = [];
      const seenIds = new Set<string>();
      for (const path of paths) {
        const show = await io.exec("git", ["show", `HEAD:${path}`], { cwd: root, timeoutMs: 10000 });
        if (show.exitCode !== 0) { error = `cannot read ${path}`; continue; }
        try {
          const parsed = remediationEventSchema.safeParse(parseYaml(show.stdout));
          if (!parsed.success) error = `schema-invalid event ${path}`;
          else {
            const integrity = remediationEventIntegrityProblem(path, parsed.data, seenIds);
            if (integrity !== null) error = integrity;
            else { eventCount += 1; valid.push({ path, sha256: sha256Text(show.stdout), event: parsed.data }); }
          }
          digests.push({ path, sha256: sha256Text(show.stdout) });
        } catch { error = `invalid YAML event ${path}`; }
      }
      valid.sort((a, b) => a.event.occurredAt.localeCompare(b.event.occurredAt) || a.event.eventId.localeCompare(b.event.eventId));
      const derived = deriveRemediationProposals(valid);
      const state = deriveRemediationState(valid);
      const openDeferred = [...state.findings.values()].filter((f) => f.status === "deferred").length;
      const deferredFindingIds = new Set([...state.findings.values()].filter((f) => f.status === "deferred").map((f) => f.findingId));
      const captureTimes = valid.filter((e) => e.event.eventType === "finding-captured" && deferredFindingIds.has(String(e.event.payload["findingId"] ?? ""))).map((e) => Date.parse(e.event.occurredAt)).filter(Number.isFinite);
      if (error !== null) diagnostics.push({ rule: "REM-FLEET-03", message: `${entry.name}: ${error}` });
      if (derived.errors.length > 0) diagnostics.push({ rule: "REM-FLEET-04", message: `${entry.name}: ${derived.errors[0]}` });
      products.push({
        product: basename(root), root: `${fleetRootFlag}/${entry.name}`, head: head.stdout.trim(), eventCount, proposalCount: derived.proposals.filter((p) => p.lifecycle !== "closed").length, malformed: error, inputEventDigests: digests,
        actionableProposalDigests: derived.proposals.filter((p) => p.lifecycle !== "closed").map((p) => ({ proposalId: p.proposal.proposalId, digest: p.digest, riskTier: p.proposal.riskTier, findingCount: p.proposal.findingIds.length })),
        backlogAgeHours: openDeferred === 0 || captureTimes.length === 0 ? null : Math.max(0, (Date.now() - Math.min(...captureTimes)) / 3_600_000),
        reopenCount: valid.filter((e) => e.event.eventType === "proposal-reopened").length,
        derivationErrors: derived.errors,
      });
    }
    const artifacts: string[] = [];
    if (input.flags["write"] === true) {
      const now = new Date();
      const parsedProjection = remediationFleetProjectionSchema.safeParse({ schema: "forge/remediation-fleet-projection@1", generatedAt: now.toISOString(), products });
      if (!parsedProjection.success) throw new Error(`internal fleet projection contract violation: ${parsedProjection.error.issues[0]?.message ?? "schema-invalid projection"}`);
      const projection = parsedProjection.data;
      const base = `fleet-${safeStamp(now)}`;
      const jsonRel = `docs/remediation/fleet/${base}.json`;
      const mdRel = `docs/remediation/fleet/${base}.md`;
      await io.mkdir(join(context.workspaceRoot, "docs/remediation/fleet"));
      await io.writeFileExclusive(join(context.workspaceRoot, jsonRel), `${JSON.stringify(projection, null, 2)}\n`);
      const lines = ["# Remediation fleet projection", "", `Generated: ${now.toISOString()}`, "", "| product | events | actionable proposals | backlog age hours | reopens | malformed |", "|---|---:|---:|---:|---:|---|"];
      for (const product of projection.products) lines.push(`| ${product.product} | ${product.eventCount} | ${product.actionableProposalDigests.length} | ${product.backlogAgeHours ?? "null"} | ${product.reopenCount} | ${product.malformed ?? "none"} |`);
      await io.writeFileExclusive(join(context.workspaceRoot, mdRel), `${lines.join("\n")}\n`);
      artifacts.push(jsonRel, mdRel);
    }
    return { data: { command: "remediation.briefing", status: diagnostics.length ? "fail" : "pass", artifacts, counts: { products: products.length, artifacts: artifacts.length }, diagnostics, ...( { products } as object) }, exitCode: diagnostics.length > 0 ? 1 : 0, summary: `fleet projection: ${products.length} product(s)` };
  } catch (error) {
    return { data: { command: "remediation.briefing", status: "fail", artifacts: [], counts: {}, diagnostics: [{ rule: "REM-FLEET-02", message: (error as Error).message }] }, exitCode: 1, summary: "fleet projection failed" };
  }
}
