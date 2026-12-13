/*
<MODULE_CONTRACT>
<purpose>forge ci.validate — execute explicitly selected read-only plugin validators against a product checkout using an externally provisioned npm closure. This is non-authoritative CI evidence for managed products: Forge is not installed in the product, no business authority is fabricated, and no lifecycle/attestation/push decision is taken.</purpose>
<non-goals>
  <item>No policy attestation, correctness-gate weakening judgment, integration, signing, or push authority.</item>
  <item>No arbitrary command runner — only plugin commands explicitly requested by the caller and declared as non-mutating offline validators may execute.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>F-0029: initial managed-product external verifier runner.</item>
</CHANGE_SUMMARY>
*/

import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
} from "../../../src/types.ts";
import { adaptCommand, discoverPluginEntries } from "../../../src/sdk/cli-bridge.ts";
import { loadPlugin, type LoadedPlugin } from "../../../src/sdk/loader.ts";
import type { CommandModule } from "../../../src/sdk/types.ts";

interface CiCommandResult {
  command: string;
  plugin: string;
  status: "pass" | "fail" | "error" | "skipped";
  exitCode: number;
  summary: string;
  diagnostics: unknown[];
}

interface CiValidateData {
  command: "ci.validate";
  status: "pass" | "fail";
  closureRoot: string;
  results: CiCommandResult[];
  errors: string[];
}

function result(
  data: CiValidateData,
  exitCode: number,
  summary: string,
): ForgeCommandResult<CiValidateData> {
  return { data, exitCode, summary };
}

function inside(parent: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function physical(input: string): string {
  try {
    return realpathSync(input);
  } catch {
    return path.resolve(input);
  }
}


function isProjectLocalEntry(entry: string): boolean {
  return entry.startsWith("./") || entry.startsWith("../") || entry.startsWith("packages/") || entry.startsWith("/") || entry.includes("..") || entry.includes("\\");
}

function closureDependencies(closureRoot: string): Record<string, string> {
  const pkgPath = path.join(closureRoot, "package.json");
  if (!existsSync(pkgPath)) throw new Error(`verifier closure package.json missing: ${pkgPath}`);
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  };
  return {
    ...(pkg.dependencies ?? {}),
    ...(pkg.devDependencies ?? {}),
    ...(pkg.optionalDependencies ?? {}),
  };
}

function pluginAllowedByClosure(entry: string, dependencies: Record<string, string>): boolean {
  if (isProjectLocalEntry(entry)) return false;
  if (dependencies[entry] !== undefined) return true;
  if (!entry.startsWith("@")) return dependencies[`@warpgogol/${entry}`] !== undefined;
  return false;
}

function requestedCommands(value: unknown): string[] {
  if (typeof value === "string" && value.length > 0) return [value];
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
  return [];
}

function commandIsCiEligible(command: CommandModule): boolean {
  return command.mutatesState === false &&
    (command.writes ?? []).length === 0 &&
    command.requiresNetwork !== true;
}

export async function runCiValidate(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<CiValidateData>> {
  const workspaceRoot = path.resolve(context.workspaceRoot);
  const closureInput = input.flags["closure"];
  const requested = [...new Set(requestedCommands(input.flags["command"]))];
  const errors: string[] = [];
  const results: CiCommandResult[] = [];
  const closureRoot = typeof closureInput === "string" && closureInput.length > 0
    ? path.resolve(closureInput)
    : "";
  const data: CiValidateData = {
    command: "ci.validate",
    status: "fail",
    closureRoot,
    results,
    errors,
  };

  if (closureRoot === "") {
    errors.push("--closure <path> is required");
    return result(data, 1, "ci.validate: fail — missing verifier closure");
  }
  if (!existsSync(closureRoot)) {
    errors.push(`verifier closure does not exist: ${closureRoot}`);
    return result(data, 1, "ci.validate: fail — verifier closure missing");
  }
  if (inside(workspaceRoot, closureRoot)) {
    errors.push("verifier closure must be outside the product checkout");
    return result(data, 1, "ci.validate: fail — closure inside product checkout");
  }
  if (physical(closureRoot) === physical(workspaceRoot)) {
    errors.push("verifier closure must not be the product checkout itself");
    return result(data, 1, "ci.validate: fail — closure is product checkout");
  }
  if (requested.length === 0) {
    errors.push("at least one --command <name> is required");
    return result(data, 1, "ci.validate: fail — no commands requested");
  }

  let dependencies: Record<string, string>;
  try {
    dependencies = closureDependencies(closureRoot);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
    return result(data, 1, "ci.validate: fail — unreadable verifier closure");
  }

  const entries = discoverPluginEntries(workspaceRoot);
  const plugins: LoadedPlugin[] = [];
  for (const entry of entries) {
    if (!pluginAllowedByClosure(entry, dependencies)) {
      errors.push(`plugin entry is not an npm dependency of the verifier closure or is project-local: ${entry}`);
      continue;
    }
    try {
      plugins.push(await loadPlugin(entry, workspaceRoot, {
        workspaceRoot,
        hooks: context.invoke ? { invoke: context.invoke } : {},
      }, { resolutionRoots: [closureRoot] }));
    } catch (error) {
      errors.push(`plugin ${entry} failed to load: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const available = new Map<string, { command: CommandModule; plugin: LoadedPlugin }>();
  for (const plugin of plugins) {
    for (const command of plugin.commands) {
      if (!available.has(command.id)) available.set(command.id, { command, plugin });
    }
  }

  for (const name of requested) {
    const found = available.get(name);
    if (!found) {
      results.push({
        command: name,
        plugin: "",
        status: "error",
        exitCode: 1,
        summary: `${name}: not provided by the verifier closure`,
        diagnostics: [],
      });
      continue;
    }
    if (!commandIsCiEligible(found.command)) {
      results.push({
        command: name,
        plugin: found.plugin.manifest.id,
        status: "error",
        exitCode: 1,
        summary: `${name}: not declared as a non-mutating offline validator`,
        diagnostics: [],
      });
      continue;
    }
    const adapted = adaptCommand(found.command, found.plugin.ctx, found.plugin.manifest.id);
    const executed = await adapted.execute({ argv: [], flags: {} }, context);
    if (executed === undefined) {
      results.push({
        command: name,
        plugin: found.plugin.manifest.id,
        status: "error",
        exitCode: 1,
        summary: `${name}: executor returned no result`,
        diagnostics: [],
      });
      continue;
    }
    const status = (executed.exitCode ?? 1) === 0 ? "pass" : "fail";
    results.push({
      command: name,
      plugin: found.plugin.manifest.id,
      status,
      exitCode: executed.exitCode ?? 1,
      summary: executed.summary ?? `${name}: ${status}`,
      diagnostics: ((executed as { diagnostics?: unknown[] }).diagnostics ?? []) as unknown[],
    });
  }

  const failed = results.filter((entry) => entry.exitCode !== 0).length;
  const ok = errors.length === 0 && failed === 0;
  data.status = ok ? "pass" : "fail";
  const summary = ok
    ? `ci.validate: pass — ${results.length} validator(s) passed through the external verifier closure`
    : `ci.validate: fail — ${failed} validator failure(s), ${errors.length} verifier error(s)`;
  return result(data, ok ? 0 : 1, summary);
}
