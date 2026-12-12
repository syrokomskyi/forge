/*
<MODULE_CONTRACT><purpose>Record completed command rule evaluations without recreating a removed session worktree.</purpose><non-goals><item>No counters for thrown or timed-out commands.</item></non-goals></MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0415: retain integrate counters in the primary checkout.</item></CHANGE_SUMMARY>
*/
import { randomUUID } from "node:crypto";
import type { ForgeCommandDefinition, ForgeCommandResult, WorkspaceIO } from "./types.ts";
import { primaryWorktree } from "../os/flow/worktree-path.ts";
import { computeRunOutcomes, recordRuleEvaluations } from "../os/checks/handlers/counters-journal.ts";

export async function captureRuleCounters<T extends ForgeCommandResult | void>(input: {
  command: ForgeCommandDefinition; cwd: string; io: WorkspaceIO; dryRun: boolean;
  execute: () => Promise<T>; warn?: (message: string) => void;
}): Promise<T> {
  const {command} = input;
  if (input.dryRun || !command.contract || !command.rules?.length) return input.execute();
  let target = input.cwd;
  if (command.name === "flow.integrate") {
    try { target = await primaryWorktree(input.io, input.cwd); }
    catch (error) { input.warn?.(`counters journal target unavailable: ${String(error)}`); return input.execute(); }
  }
  const result = await input.execute();
  if ((result as {timedOut?: boolean} | undefined)?.timedOut === true) return result;
  const data = result?.data as {diagnostics?: unknown} | undefined;
  const ids = new Set<string>();
  if (Array.isArray(data?.diagnostics)) for (const diagnostic of data.diagnostics) {
    if (diagnostic && typeof diagnostic === "object" && typeof diagnostic.ruleId === "string") ids.add(diagnostic.ruleId);
  }
  // A command may short-circuit or skip checks even on success. A declared
  // rule is not proof of evaluation; only observed diagnostics are recorded.
  const rules = command.rules.filter((rule) => ids.has(rule.id) || ids.has(`${command.contract}/${rule.id}`));
  const records = computeRunOutcomes({runId: `${command.name}-${randomUUID()}`, contract: command.contract,
    rules, diagnosticRuleIds: ids, at: new Date().toISOString()});
  const warning = await recordRuleEvaluations(target, records);
  if (warning) input.warn?.(warning);
  return result;
}
