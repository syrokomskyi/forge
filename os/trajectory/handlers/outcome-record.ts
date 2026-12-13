/*
<MODULE_CONTRACT>
<purpose>
RFC-1472: trajectory.outcome.record --recall <id> --helped|--hurt [--note] —
the marginal-utility feedback loop: labels feed utilityScore re-ranking and
per-producer trust (helped/(helped+hurt)).
</purpose>
<non-goals>
  <item>Never extract units or score recalls — this handler only records utility labels.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1475: apply review round-1 findings — vendored-label replay order, real workshopId, cache bypass, TRAJ-06 diagnostics, ENOENT-only journal reads</item>
  <item>RFC-1475: apply review round-2 findings — element-shape index validation, early-return TRAJ-06 diagnostics, declared forge.yaml/journal reads, hardened shard-unit shape</item>
  <item>RFC-1475: apply review round-3 findings — element-type guards on journal/unit arrays, declared yaml journal reads, honest TRAJ-02 empty-vs-malformed messages, RFC deviations recorded</item>
  <item>RFC-1475: apply review round-4 findings — frontmatter element guards, watermark type narrow, verdictRef workspace confinement, strict-boolean journal labels</item>
  <item>RFC-1485: sweep compass headers — forge-os-trajectory</item>
  <history>RFC-1472, RFC-1475</history>
</CHANGE_SUMMARY>
*/

import path from "node:path";
import { parse as yamlParse, stringify as yamlStringify } from "yaml";
import { ambientIo, resolveIo } from "../../../src/utils/io.ts";
import {
  appendJsonl,
  isEnoent,
  journalUnitIds,
  readOutcomesJournal,
  readRecallsJournal,
} from "./journal-io.ts";
import type { ProcedureUnit } from "./trajectory-index.ts";
import { isShardUnit } from "./trajectory-index.ts";
import { createEvidenceStore } from "../../../src/contract/evidence-store.ts";
import { resolveGitCommonDir } from "../../../src/sdk/context.ts";
import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
} from "../../../src/types.ts";

export interface OutcomeData {
  command: "trajectory.outcome.record";
  status: "ok";
  recallId: string;
  helped: number;
  hurt: number;
  unitUpdates: number;
  diagnostics?: { ruleId?: string; severity?: string; message?: string }[];
}

export async function runOutcomeRecord(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<OutcomeData>> {
  const io = resolveIo(context.io ?? ambientIo);
  const root = context.workspaceRoot;
  const recallId = String(input.flags["recall"] ?? "");
  const helped = input.flags["helped"] === true;
  const hurt = input.flags["hurt"] === true;
  const note = String(input.flags["note"] ?? "");
  const unit = String(input.flags["unit"] ?? "");
  const action = String(input.flags["action"] ?? "");
  const evidence = String(input.flags["evidence"] ?? "");
  const tupleCount = [unit, action, evidence].filter((v) => v !== "").length;
  if (helped === hurt) {
    return {
      data: { command: "trajectory.outcome.record", status: "ok", recallId, helped: 0, hurt: 0, unitUpdates: 0 },
      summary: "exactly one of --helped and --hurt is required",
      exitCode: 1,
    };
  }
  if (tupleCount !== 0 && tupleCount !== 3) {
    return {
      data: { command: "trajectory.outcome.record", status: "ok", recallId, helped: 0, hurt: 0, unitUpdates: 0 },
      summary: "--unit, --action, and --evidence must be supplied together",
      exitCode: 1,
    };
  }
  if (tupleCount === 3 && !/^[^/]+\/[^/]+\/(implement|repair|verify|complete-packet|review|stamp)\/[0-9a-f]{40}$/.test(action)) {
    return {
      data: { command: "trajectory.outcome.record", status: "ok", recallId, helped: 0, hurt: 0, unitUpdates: 0 },
      summary: "TRAJ-08 action id must be <rfc>/<packet>/<action>/<full-resulting-commit>",
      exitCode: 1,
    };
  }
  if (!recallId || (!helped && !hurt)) {
    return {
      data: {
        command: "trajectory.outcome.record",
        status: "ok",
        recallId,
        helped: 0,
        hurt: 0,
        unitUpdates: 0,
      },
      summary: "missing --recall or --helped/--hurt",
      exitCode: 1,
    };
  }
  const journalRead = await readRecallsJournal(root, io);
  const outcomesRead = await readOutcomesJournal(root, io);
  for (const warning of [...journalRead.warnings, ...outcomesRead.warnings])
    context.logger.warn(warning);
  const journalTruncated = journalRead.truncated || outcomesRead.truncated;
  const traj06 = journalTruncated
    ? [
        {
          ruleId: "TRAJ-06",
          severity: "warning",
          message:
            "trajectory journal carried a truncated or malformed tail record — partial record dropped, journal survives",
        },
      ]
    : [];
  if (journalTruncated) {
    context.logger.warn(
      "TRAJ-06 trajectory journal carried a truncated or malformed tail record — partial record dropped, journal survives",
    );
  }
  const recall = journalRead.records.find((r) => r.id === recallId);
  if (!recall) {
    return {
      data: {
        command: "trajectory.outcome.record",
        status: "ok",
        recallId,
        helped: 0,
        hurt: 0,
        unitUpdates: 0,
        diagnostics: [
          { ruleId: "TRAJ-05", severity: "error", message: `recall ${recallId} not found` },
          ...traj06,
        ],
      },
      summary: `TRAJ-05 recall ${recallId} not found`,
      exitCode: 1,
    };
  }
  if (tupleCount === 3) {
    if (!journalUnitIds(recall).includes(unit)) {
      return {
        data: { command: "trajectory.outcome.record", status: "ok", recallId, helped: 0, hurt: 0, unitUpdates: 0, diagnostics: [{ ruleId: "TRAJ-09", severity: "error", message: `unit ${unit} is not a member of recall ${recallId}` }] },
        summary: `TRAJ-09 unit ${unit} not returned by recall`,
        exitCode: 1,
      };
    }
    const key = `${recallId}|${unit}|${action}`;
    const prior = outcomesRead.records.find((o) => o.recallId === recallId && o.unit === unit && o.action === action);
    if (prior) {
      const sameLabel = prior.helped === helped && prior.hurt === hurt;
      if (sameLabel && prior.evidence === evidence) {
        return {
          data: { command: "trajectory.outcome.record", status: "ok", recallId, helped: 0, hurt: 0, unitUpdates: 0 },
          summary: `outcome already recorded for ${key}`,
          exitCode: 0,
        };
      }
      return {
        data: { command: "trajectory.outcome.record", status: "ok", recallId, helped: 0, hurt: 0, unitUpdates: 0, diagnostics: [{ ruleId: "TRAJ-10", severity: "error", message: `conflicting outcome attribution for ${key}` }] },
        summary: `TRAJ-10 conflicting outcome attribution`,
        exitCode: 1,
      };
    }
    // Validate the evidence reference as a verifier-owned observation in one
    // of this repository's work-evidence product stores. The artifact itself
    // must bind the same RFC, packet, and resulting commit as the action id.
    const [rfcPart, packetPart, , commitPart] = action.split("/");
    const commonGitDir = await resolveGitCommonDir(root);
    const evidenceRoot = commonGitDir ? path.join(commonGitDir, "forge", "work-evidence") : null;
    let evidenceValid = false;
    try {
      const { readdirSync, existsSync } = await import("node:fs");
      if (evidenceRoot && existsSync(evidenceRoot)) {
        for (const product of readdirSync(evidenceRoot, { withFileTypes: true })) {
          if (!product.isDirectory()) continue;
          const artifactKey = evidence.replace(/^sha256:/, "");
          if (!/^[0-9a-f]{64}$/.test(artifactKey)) continue;
          const store = createEvidenceStore(path.join(evidenceRoot, product.name));
          const bytes = store.readArtifact(artifactKey);
          if (!bytes) continue;
          try {
            const parsed = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
            if (parsed["schema"] === "forge/work-witness@1" && parsed["rfc"] === rfcPart && parsed["packet"] === packetPart && parsed["candidate"] === commitPart) evidenceValid = true;
          } catch { /* malformed artifacts are not evidence */ }
        }
      }
    } catch { /* validation stays false */ }
    if (!evidenceValid) {
      return {
        data: { command: "trajectory.outcome.record", status: "ok", recallId, helped: 0, hurt: 0, unitUpdates: 0, diagnostics: [{ ruleId: "TRAJ-11", severity: "error", message: `evidence reference does not resolve to a verifier-owned observation for ${action}` }] },
        summary: "TRAJ-11 invalid evidence reference",
        exitCode: 1,
      };
    }
  }
  const indexRel = path.join(root, "docs", ".index", "trajectory", "units.yaml");
  const indexSrc = await io.readFile(indexRel).catch((e) => {
    if (isEnoent(e)) return null;
    throw e;
  });
  if (indexSrc === null) {
    return {
      data: {
        command: "trajectory.outcome.record",
        status: "ok",
        recallId,
        helped: 0,
        hurt: 0,
        unitUpdates: 0,
        diagnostics: [
          { ruleId: "TRAJ-01", severity: "error", message: "units index missing" },
          ...traj06,
        ],
      },
      summary: "TRAJ-01 units index missing",
      exitCode: 1,
    };
  }
  let parsed: { sourceWatermark?: string; units?: ProcedureUnit[] } | null;
  try {
    parsed = yamlParse(indexSrc) as typeof parsed;
  } catch {
    parsed = null;
  }
  const units =
    parsed !== null && typeof parsed === "object" && Array.isArray(parsed.units)
      ? parsed.units.filter(isShardUnit)
      : null;
  if (units === null || units.length === 0) {
    return {
      data: {
        command: "trajectory.outcome.record",
        status: "ok",
        recallId,
        helped: 0,
        hurt: 0,
        unitUpdates: 0,
        diagnostics: [
          {
            ruleId: "TRAJ-02",
            severity: "error",
            message: "units index unparseable, empty, or not a unit index — rerun trajectory.index",
          },
          ...traj06,
        ],
      },
      summary: "TRAJ-02 units index unusable",
      exitCode: 1,
    };
  }
  // `recalled` mirrors replay semantics — one count per recall record, so a
  // second label for the same recallId must not double-count until rebuild.
  const firstLabel = !outcomesRead.records.some((o) => o.recallId === recallId);
  let updated = 0;
  // Exposure belongs to the recall itself: every returned unit is exposed at
  // most once, whether or not the actor found that particular unit useful.
  if (firstLabel) {
    for (const uid of journalUnitIds(recall)) {
      const u = units.find((x) => x.id === uid);
      if (u) u.usedBy.recalled++;
    }
  }
  // W01: only event-level attribution carries per-unit utility weight.
  // Backward-compatible recall-level rows remain exposure history, not
  // evidence that any particular returned unit helped or hurt.
  if (tupleCount === 3) {
    const u = units.find((x) => x.id === unit);
    if (u) {
      if (helped) u.usedBy.helped++;
      if (hurt) u.usedBy.hurt++;
      u.utilityScore = u.usedBy.helped - u.usedBy.hurt;
      updated++;
    }
  }
  // RFC-1475 F11 — append-only outcomes.jsonl: appendFile only, never
  // read-modify-write; the eager units.yaml update keeps recall-time
  // trust buckets fresh without an index rebuild (plan step 4).
  await appendJsonl(io, path.join(root, "docs", ".index", "trajectory", "outcomes.jsonl"), {
    recallId,
    helped,
    hurt,
    note,
    ...(tupleCount === 3 ? { unit, action, evidence } : {}),
    at: new Date().toISOString(),
  });
  await io.writeFile(
    indexRel,
    yamlStringify({
      schema: "forge/trajectory-index@1",
      indexVersion: 2,
      sourceWatermark: parsed?.sourceWatermark,
      units,
    }) + "\n",
  );
  return {
    data: {
      command: "trajectory.outcome.record",
      status: "ok",
      recallId,
      helped: helped ? 1 : 0,
      hurt: hurt ? 1 : 0,
      unitUpdates: updated,
      diagnostics: traj06.length > 0 ? traj06 : undefined,
    },
    summary: `recorded ${helped ? "helped" : "hurt"} for ${recallId} — ${updated} unit(s) updated`,
    exitCode: 0,
  };
}
