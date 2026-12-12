/*
<MODULE_CONTRACT>
<purpose>
RFC-1306 for the standalone CLI: a ForgeRuntimeContext.invoke port backed by
the forge CLI's own command registry (core modules + consumer plugins). The
CLI is the command host, so sibling-command invocation is in-process: the
child resolves by name (`x.y` or `forge.x.y`), runs with the caller's
context, and reports the minimal ForgeInvokeResult shape.
</purpose>
<non-goals>
  <item>No flag parsing — flags arrive already typed from the caller.</item>
</non-goals>
<CHANGE_SUMMARY>
  <item>RFC-0050: nested command lifecycle telemetry capture</item>
  <item>RFC-1656: timeout-aware invocation — callers may pass an explicit budget and command metadata supplies the default, matching the kernel executor's fail-report semantics without pretending in-process async work can be force-killed.</item>
  <item>RFC-1656: carry child filesModified through the invoke result when the command host reports it.</item>
</CHANGE_SUMMARY>
</MODULE_CONTRACT>
*/
import { captureRuleCounters } from "./rule-counters.ts";

import type {
  CommandRegistry,
  ForgeCommandResult,
  ForgeFlagValue,
  ForgeInvokeCommand,
  ForgeRuntimeContext,
} from "./types.ts";
import { captureCommandLifecycle } from "./telemetry/capture.ts";
import { resolveIo } from "./utils/io.ts";


export function createRegistryInvoke(
  registry: Pick<CommandRegistry, "getCommand">,
  context: () => ForgeRuntimeContext,
): ForgeInvokeCommand {
  return async (
    commandName: string,
    flags: Record<string, ForgeFlagValue> = {},
    options = {},
  ) => {
    const command =
      registry.getCommand(commandName) ??
      registry.getCommand(`forge.${commandName}`);
    if (!command) {
      return {
        exitCode: 1,
        ok: false,
        summary: `invoke: unknown command ${commandName}`,
      };
    }
    const timeoutMs = options.timeoutMs ?? command.timeoutMs;
    const execute = () =>
      captureRuleCounters({command, cwd: context().workspaceRoot, io: resolveIo(context().io), dryRun: context().dryRun === true || flags["dry-run"] === true,
      warn: (message) => context().logger?.warn?.(message), execute: () => captureCommandLifecycle<ForgeCommandResult | void>({
        io: resolveIo(context().io),
        cwd: context().workspaceRoot,
        commandName: command.name,
        argvCount: 0,
        outputFormat: context().outputFormat,
        warn: (message) => context().logger?.warn?.(message),
        execute: async () => {
          const commandPromise = Promise.resolve(
            command.execute(
              { argv: [], flags },
              context(),
            ) as ForgeCommandResult | void,
          );
          if (timeoutMs === undefined || timeoutMs <= 0) return await commandPromise;
          let timer: NodeJS.Timeout | undefined;
          const timeoutResult = new Promise<ForgeCommandResult & { timedOut?: boolean }>((resolve) => {
            timer = setTimeout(() => resolve({
              exitCode: 1,
              summary: `invoke ${command.name} timed out after ${timeoutMs}ms`,
              timedOut: true,
            }), timeoutMs);
          });
          try {
            return await Promise.race([commandPromise, timeoutResult]);
          } finally {
            if (timer) clearTimeout(timer);
          }
        },
      })});
    try {
      const result = await execute();
      const exitCode = result?.exitCode ?? 0;
      return {
        exitCode,
        ok: exitCode === 0,
        ...(result?.data !== undefined ? { data: result.data } : {}),
        ...(result?.summary ? { summary: result.summary } : {}),
        ...(result?.filesModified !== undefined
          ? { filesModified: result.filesModified }
          : {}),
        ...((result as { timedOut?: boolean } | undefined)?.timedOut === true ? { timedOut: true } : {}),
      };
    } catch (error) {
      return {
        exitCode: 1,
        ok: false,
        summary: `invoke ${commandName} failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  };
}
