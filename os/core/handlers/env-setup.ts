/*
<MODULE_CONTRACT>
<purpose>forge env.setup — consent-scoped remediation of missing required/recommended machine capabilities; automation names item ids through --consent and no item installs silently.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial env.setup handler.</item>
</CHANGE_SUMMARY>
*/

import readline from "node:readline/promises";
import type { ForgeCommandInput, ForgeCommandResult, ForgeRuntimeContext } from "../../../src/types.ts";
import { planEnvSetup, probeEnvironment, type EnvSetupReport } from "../../../src/platform/env.ts";
import { resolveIo } from "../../../src/utils/io.ts";

function consentIds(value: unknown): Set<string> {
  if (typeof value !== "string" || value.trim().length === 0) return new Set();
  return new Set(value.split(",").map((id) => id.trim()).filter(Boolean));
}

export async function runEnvSetup(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<EnvSetupReport>> {
  const io = resolveIo(context.io);
  const dryRun = input.flags["dry-run"] === true;
  const consented = consentIds(input.flags["consent"]);
  const probe = await probeEnvironment({ runner: (command, args) => io.exec(command, args, { timeoutMs: 10_000 }) });
  const items = planEnvSetup(probe);
  const rl = process.stdin.isTTY && !dryRun ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    for (const item of items) {
      if (item.status === "manual") {
        item.detail = item.command;
        continue;
      }
      if (item.argv.length === 0) continue;
      if (dryRun) {
        item.status = "pending";
        item.detail = `dry-run: ${item.command}`;
        continue;
      }
      let decision: "apply" | "manual" | "skip" = consented.has(item.id) ? "apply" : "skip";
      if (!consented.has(item.id) && rl) {
        for (;;) {
          const answer = (await rl.question(`${item.title}\n  ${item.command}${item.requiresAdmin ? " (may require admin)" : ""}\nApply? [Y/m/s] `)).trim();
          if (answer === "Y") { decision = "apply"; break; }
          if (answer === "m") { decision = "manual"; break; }
          if (answer === "s") { decision = "skip"; break; }
        }
      }
      if (decision === "manual") {
        item.status = "manual";
        item.detail = item.command;
      } else if (decision === "skip") {
        item.status = "skipped";
        item.detail = consented.size === 0 && !rl ? "no interactive consent available; use --consent <id> or --dry-run" : "not consented";
      } else {
        const result = await io.exec(item.argv[0]!, item.argv.slice(1), { timeoutMs: 10 * 60_000 });
        if (result.exitCode === 0) {
          item.status = "applied";
          item.detail = result.stdout.trim() || "command exited 0";
        } else {
          item.status = "failed";
          item.detail = (result.stderr.trim() || result.stdout.trim() || `exit ${String(result.exitCode)}`).slice(-2000);
        }
      }
    }
  } finally {
    rl?.close();
  }
  const ok = items.every((item) => item.status !== "failed");
  const report: EnvSetupReport = { schema: "forge/env-setup@1", platform: probe.platform, dryRun, items, ok };
  return {
    data: report,
    exitCode: ok ? 0 : 1,
    summary:
      items.length === 0
        ? "env.setup: no consented remediation needed"
        : `env.setup: ${items.filter((i) => i.status === "applied").length} applied, ${items.filter((i) => i.status === "manual").length} manual, ${items.filter((i) => i.status === "skipped").length} skipped, ${items.filter((i) => i.status === "failed").length} failed`,
  };
}
