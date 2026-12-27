/*
<MODULE_CONTRACT>
<purpose>RFC-0101: `correctness.value.report` — observational value
measurement over the cwd product's correctness substrate. Read-only
projection; `--write` refuses an existing path (committed baselines are
evidence, never overwritten) and `--compare` refuses cross-version
recomputation.</purpose>
<non-goals>
  <item>No capture, no producers, no verdict influence.</item>
  <item>No significance statistics or causal-claim fields.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0101: correctness.value.report command handler</item>
</CHANGE_SUMMARY>
*/

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
} from "../../../src/types.ts";
import {
  CORRECTNESS_VALUE_REPORT_SCHEMA,
  correctnessValueReportSchema,
  type CorrectnessValueReport,
} from "../../../src/correctness/value-report-schema.ts";
import { computeValueReport } from "../../../src/correctness/value-report.ts";

interface WindowFlag {
  from: string;
  to: string;
}

function parseWindow(raw: string | undefined): WindowFlag | undefined {
  if (raw === undefined) return undefined;
  const m = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(raw.trim());
  if (!m) throw new Error(`--window expects YYYY-MM-DD..YYYY-MM-DD, got: ${raw}`);
  return { from: m[1]!, to: m[2]! };
}

function flag(input: ForgeCommandInput, name: string): string | undefined {
  const v = input.flags[name];
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "true" : undefined;
  return undefined;
}

export async function runCorrectnessValueReport(
  input: ForgeCommandInput,
  _context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<CorrectnessValueReport>> {
  const cwd = process.cwd();
  const product = path.basename(cwd);
  let window: WindowFlag | undefined;
  try {
    window = parseWindow(flag(input, "window"));
  } catch (err) {
    return { summary: (err as Error).message, exitCode: 2 };
  }

  const report = computeValueReport({ root: cwd, product, ...(window !== undefined ? { window } : {}) });

  // --compare: evaluate a later window against a persisted baseline using
  // identical projection definitions — a cross-version comparison refuses.
  const comparePath = flag(input, "compare");
  if (comparePath !== undefined) {
    const full = path.resolve(cwd, comparePath);
    if (!existsSync(full)) {
      return { summary: `--compare baseline not found: ${comparePath}`, exitCode: 2 };
    }
    let baseline: unknown;
    try {
      baseline = JSON.parse(readFileSync(full, "utf8"));
    } catch {
      try {
        // YAML baselines are committed evidence — parse the schema id line only
        const text = readFileSync(full, "utf8");
        const id = /schema:\s*(\S+)/.exec(text)?.[1];
        baseline = id === undefined ? null : { schema: id };
      } catch {
        baseline = null;
      }
    }
    const baselineSchema =
      baseline !== null && typeof baseline === "object"
        ? (baseline as Record<string, unknown>).schema
        : undefined;
    if (baselineSchema !== CORRECTNESS_VALUE_REPORT_SCHEMA) {
      return {
        summary: `--compare refuses: the baseline is not a ${CORRECTNESS_VALUE_REPORT_SCHEMA} document (schema: ${String(baselineSchema)}) — projection definitions may differ; re-baseline instead of silently recomputing`,
        exitCode: 2,
      };
    }
  }

  const writePath = flag(input, "write");
  if (writePath !== undefined) {
    const full = path.resolve(cwd, writePath);
    if (existsSync(full)) {
      return {
        summary: `--write refuses: ${writePath} already exists — committed baselines are evidence and are never overwritten; re-baselining writes a new dated file`,
        exitCode: 2,
      };
    }
    writeFileSync(full, `${JSON.stringify(report, null, 2)}\n`);
    return {
      data: report,
      summary: `baseline written to ${writePath} — commit it as evidence; the projection wrote nothing else`,
      filesModified: [writePath],
    };
  }

  const parsed = correctnessValueReportSchema.safeParse(report);
  if (!parsed.success) {
    return { summary: `report failed its own schema: ${parsed.error.message.slice(0, 200)}`, exitCode: 1 };
  }

  return {
    data: report,
    summary: `correctness value report for ${product} (${report.window.from}..${report.window.to}): ${report.coverage.bundlesRead} bundles, ${Object.keys(report.metrics).length} metrics present`,
  };
}
