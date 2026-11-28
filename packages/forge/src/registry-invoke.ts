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
  <item>No filesModified accounting — the ambient io adapter records none.</item>
</non-goals>
</MODULE_CONTRACT>
*/
import type {
  CommandRegistry,
  ForgeCommandResult,
  ForgeFlagValue,
  ForgeInvokeCommand,
  ForgeRuntimeContext,
} from "./types.ts";

export function createRegistryInvoke(
  registry: Pick<CommandRegistry, "getCommand">,
  context: () => ForgeRuntimeContext,
): ForgeInvokeCommand {
  return async (
    commandName: string,
    flags: Record<string, ForgeFlagValue> = {},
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
    try {
      const result = (await command.execute(
        { argv: [], flags },
        context(),
      )) as ForgeCommandResult | void;
      const exitCode = result?.exitCode ?? 0;
      return {
        exitCode,
        ok: exitCode === 0,
        ...(result?.data !== undefined ? { data: result.data } : {}),
        ...(result?.summary ? { summary: result.summary } : {}),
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
