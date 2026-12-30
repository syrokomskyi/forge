#!/usr/bin/env node
/*
<MODULE_CONTRACT>
<purpose>CLI bin entrypoint for @warpgogol/forge — minimal command runner that
registers forge modules and dispatches commands. Works autonomously without
@warpgogol/werkstatt-engine.</purpose>
<non-goals>
  <item>Do not implement command logic — delegate to forge os/ modules and src/ handlers.</item>
  <item>Do not replicate the full kernel runtime — minimal dispatch only.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0050: automatic command lifecycle telemetry capture at the CLI execution boundary</item>
  <item>RFC-1568: durable gate-run records, --detach mechanics, and forge CLI wiring</item>
  <item>RFC-1573: step 3 — single forge command-module list

buildRegistry() consumes loadForgeCommandModules() from src/command-modules.ts so the AGENTS generator reads the same list.</item>
  <item>RFC-1573: close review REVIEW-CODE-2026-11-12-01 findings

Restore same-line pkg-health-10 suppressions in forge bin/cli.ts (prettier-ignore) and revert unrelated registry.ts reflows; DETACH-01 also matches call sites (slice cap cut mission.close off before runMissionValidate); exempt marker anchored to a non-global line-comment regex; live-source test pins entrypoint resolution and the flow.cut/mission.close negative control; command-modules test; AC-8 literal comment; RFC Deviations DEV-1..3.</item>
  <item>ADR-0131: pkg-health-10 suppression on the line above the literal

literalEscapesInLine accepts a // pkg-health-10: comment directly above the literal (one-line reach); the publish at-ref scan fetches that line via git show only for candidate lines; bin/cli.ts drops its prettier-ignore lines.</item>
  <item>RFC-1591: typed agent tool surface generated from the command manifest

command.tools.generate projects docs/command-manifest.generated.yaml plus
forge.yaml agentTools.{front,deny} into docs/agent-tools.generated.json
(forge/agent-tools@1); forge agent-tools serve (forge-tools in .mcp.json)
serves it over stdio MCP — three meta tools (command_search /
command_describe / command_run) plus one typed tool per front entry.
Agents now call kernel commands as schema-validated tools instead of
shell strings (F-0037/F-0054/F-0083/F-0116/F-0239 signature).

- flag→JSON-Schema mapping (string/boolean/string[]/enum; flagsOpen keeps
  additionalProperties); required list mirrors the manifest's required
  flags; annotations derive from mutatesState
- command_run refuses AGENT-TOOL-01 on undeclared args (RFC-1514
  nearest-flag suggestion inlined for autonomy), AGENT-TOOL-02 on the
  deny list, AGENT-TOOL-05 on unknown names; detachable commands spawn
  with --detach and return the gate-run id; runner is pnpm exec
  forge where the bin resolves, pnpm exec forge otherwise
- generator refusals: AGENT-TOOL-03 (>40 front), AGENT-TOOL-04 (front
  name absent from the manifest); --check fails on byte drift
- serve regenerates the file in memory on manifestHash drift and warns;
  agent-tools.generated.json joins the flow.integrate step-(3b) owner
  registry
- forge.yaml seeds 20 front + 7 deny entries; agent-operations guide
  prefers typed tools, shell strings stay the no-server fallback
- werkstatt-engine extract excludes build-input-set.test.ts (reads the
  werkstatt-site boilerplate — monorepo-only); fo-session-retro restores
  the 'recurrences' wording the addressed-match routing test pins</item>
  <history>ADR-0129, RFC-0542, RFC-0543, RFC-1140, RFC-1231, RFC-1336, RFC-1365, RFC-1391, RFC-1433, RFC-1464, RFC-1465, RFC-1466, RFC-1468, RFC-1469, RFC-1470, RFC-1472, RFC-1473, RFC-1478, RFC-1486, RFC-1508, RFC-1517</history>
</CHANGE_SUMMARY>
*/

import { captureRuleCounters } from "../src/rule-counters.ts";

import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, realpathSync } from "node:fs";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Logger
// ---------------------------------------------------------------------------

const logger = {
  section(msg: string, details?: unknown) {
    console.log(`\n■ ${msg}`);
    if (details) console.log(details);
  },
  info(msg: string, details?: unknown) {
    console.log(`  ${msg}`);
    if (details) console.log(details);
  },
  warn(msg: string, details?: unknown) {
    console.warn(`  ⚠ ${msg}`);
    if (details) console.warn(details);
  },
  error(msg: string, details?: unknown) {
    console.error(`  ✖ ${msg}`);
    if (details) console.error(details);
  },
  success(msg: string, details?: unknown) {
    console.log(`  ✓ ${msg}`);
    if (details) console.log(details);
  },
};

// ---------------------------------------------------------------------------
// Minimal registry
// ---------------------------------------------------------------------------

import type {
  ForgeCommandDefinition,
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
  CommandRegistry,
  ForgeRegisteredCommandInfo,
  WorkspaceIO,
} from "../src/types.ts";
import {
  renderNextSteps,
  renderIdeRecommendation,
  generateHelp,
  shapeJsonOutput,
} from "../src/cli-output.ts";
import { nearestCliName, resolveCliFlags } from "../src/cli-flags.ts";
import type {
  ForgeModuleRegistry,
  ForgePipelineStep,
} from "../src/forge-module.ts";
import { loadForgeCommandModules } from "../src/command-modules.ts";
import { adaptCommand, loadConsumerPlugins } from "../src/sdk/cli-bridge.ts";
import { coreContractNodes, coreExecutors } from "../src/contract/core-nodes.ts";
import type { ContractNode } from "../src/contract/types.ts";
import type { Executor } from "../src/contract/evaluator.ts";
import { createRegistryInvoke } from "../src/registry-invoke.ts";
import { captureCommandLifecycle } from "../src/telemetry/capture.ts";
import { resolveIo } from "../src/utils/io.ts";
import { commonGitDir } from "../os/flow/registry.ts";
import {
  admitControlPlaneCommand,
  controlPlaneEnforcementActive,
} from "../src/business/dispatch.ts";
import {
  catalogTopologyForInvocation,
  resolveCommandTopology,
} from "../src/business/command-topology.ts";
import {
  CONTEXT_TARGET_PROBE_ENV,
  probeCliInProduct,
  readProductFlag,
  resolveContextProductTarget,
  runCliInProduct,
  stripProductFlag,
} from "../src/business/context-target.ts";
import {
  GATE_RUN_ID_ENV,
  detachPointerLines,
  detachSelf,
} from "../os/gate-run/detach.ts";
import {
  finishGateRun,
  repoRelativeCwd,
  saveGateRun,
  startGateRun,
} from "../os/gate-run/record.ts";
import type { GateRunRecord } from "../os/gate-run/types.ts";

let activeRuntimeContext: ForgeRuntimeContext | undefined;

class ForgeCliRegistry implements ForgeModuleRegistry, CommandRegistry {
  private commands = new Map<string, ForgeCommandDefinition>();
  private contractRegistrations: Array<{ pluginId: string; node: ContractNode; execute: Executor }> = [];

  registerContractNode(pluginId: string, node: ContractNode, execute: Executor): void {
    this.contractRegistrations.push({ pluginId, node, execute });
  }

  listContractRegistrations(): Array<{ pluginId: string; node: ContractNode; execute: Executor }> {
    return [...this.contractRegistrations];
  }

  registerCommand(command: ForgeCommandDefinition): void {
    this.commands.set(command.name, command);
  }

  registerPipeline(_name: string, _steps: ForgePipelineStep[]): void {
    // CLI mode: pipelines not supported — no-op
  }

  listCommandNames(): string[] {
    return [...this.commands.keys()].sort();
  }

  listCommands(): ForgeRegisteredCommandInfo[] {
    return [...this.commands.values()].map((c) => ({
      name: c.name,
      description: c.description,
      scope: c.scope,
      provider: "workspace" as const,
      mutatesState: c.mutatesState,
      requiresNetwork: c.requiresNetwork,
      acceptsAllFlag: c.acceptsAllFlag,
      timeoutMs: c.timeoutMs,
      expectedDurationMs: c.expectedDurationMs,
      longRunning: c.longRunning,
      hidden: c.hidden,
      flags: c.flags,
      reads: c.reads,
      writes: c.writes,
      generates: c.generates,
      envInputs: c.envInputs,
      contract: c.contract,
      rules: c.rules,
      coverage: c.coverage,
      coverageNote: c.coverageNote,
      topology: resolveCommandTopology(c.name, c.topology),
      plugin: c.plugin,
    }));
  }

  getCommand(name: string): ForgeCommandDefinition | undefined {
    return this.commands.get(name);
  }
}

// ---------------------------------------------------------------------------
// Flag parsing — schema-driven, in src/cli-flags.ts (RFC-0260 kernel parity)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Module registration
// ---------------------------------------------------------------------------

async function buildRegistry(options: { workspaceRoot?: string } = {}): Promise<ForgeCliRegistry> {
  const consumerRoot = options.workspaceRoot ?? process.cwd();
  const registry = new ForgeCliRegistry();
  const coreNodes = coreContractNodes();
  const coreExecs = coreExecutors(() => {
    throw new Error("core graph introspection unavailable during CLI registration");
  });
  for (const node of coreNodes) {
    const execute = coreExecs[node.executorRef];
    if (execute) registry.registerContractNode("core", node, execute);
  }

  const modules = await loadForgeCommandModules();

  for (const mod of modules) {
    for (const cmd of mod.commands) {
      registry.registerCommand(cmd);
    }
    for (const pipe of mod.pipelines) {
      registry.registerPipeline(pipe.name, pipe.steps);
    }
  }

  // RFC-1648 WP-6 — consumer plugins load through the standard SDK path and
  // register as first-class commands. Failures are loud on stderr, never silent.
  try {
    const invoke = createRegistryInvoke(registry, () => {
      if (!activeRuntimeContext) {
        throw new Error("plugin invoke unavailable before the CLI runtime context is ready");
      }
      return activeRuntimeContext;
    });
    const { plugins, report } = await loadConsumerPlugins(consumerRoot, {
      hooks: { invoke },
    });
    for (const plugin of plugins) {
      for (const cmd of plugin.commands) {
        registry.registerCommand(
          adaptCommand(cmd, plugin.ctx, plugin.manifest.id),
        );
      }
      for (const contractNode of plugin.contractNodes ?? []) {
        registry.registerContractNode(plugin.manifest.id, contractNode.node, contractNode.execute);
      }
    }
    for (const failure of report.failed) {
      process.stderr.write(
        `[forge] plugin load failed: ${failure.entry} — ${failure.error}\n`,
      );
    }
  } catch (err) {
    process.stderr.write(
      `[forge] plugin discovery error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
  }

  return registry;
}

// ---------------------------------------------------------------------------
// Output rendering (RFC-0542: self-documenting forge command output contract)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Version — sourced from package.json at runtime (RFC-0543)
// ---------------------------------------------------------------------------

function readVersion(): string {
  // Source: packages/forge/bin/cli.ts → packages/forge/package.json (one up)
  // Compiled: dist/bin/cli.js → package.json (two up)
  // Candidates probe bin/ and dist/bin/ layouts; in extract ../.. lands on the package root.
  // pkg-health-10: bin/ and dist/bin/ probe layouts (ADR-0131 line-above placement)
  for (const up of ["..", "../.."]) {
    const pkgPath = join(__dirname, up, "package.json");
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        version?: string;
      };
      if (pkg.version) return pkg.version;
    } catch {
      // try next candidate
    }
  }
  return "0.0.0-unknown";
}

const VERSION = readVersion();

function resolveForgeRootFromCli(): string | undefined {
  // Source: packages/forge/bin/cli.ts → packages/forge/ (one up)
  // Compiled: dist/bin/cli.js → packages/forge/ (two up)
  // Candidates probe bin/ and dist/bin/ layouts; in extract ../.. lands on the package root.
  // pkg-health-10: bin/ and dist/bin/ probe layouts (ADR-0131 line-above placement)
  for (const up of ["..", "../.."]) {
    const pkgPath = join(__dirname, up, "package.json");
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        name?: string;
      };
      if (pkg.name === "@warpgogol/forge") return join(__dirname, up);
    } catch {
      // try next candidate
    }
  }
  return undefined;
}

/**
 * ADR-0129 (F-0187): `forge run <cmd>` and bare kernel-command names get a
 * pointer to the workshop host instead of a bare "Unknown command". Fires
 * only when `docs/command-manifest.generated.yaml` exists and lists the
 * name — forge-only consumer repos (no manifest) keep the old output.
 */
/**
 * The operator-facing cwd, preferring the shell's lexical PWD when it
 * verifiably resolves to the same physical directory as process.cwd().
 */
function lexicalCwd(): string {
  const cwd = process.cwd();
  const pwd = process.env["PWD"];
  if (pwd !== undefined && pwd.length > 0 && pwd.startsWith("/")) {
    try {
      if (realpathSync(pwd) === realpathSync(cwd)) return pwd;
    } catch {
      // unresolvable PWD — fall back to the physical cwd
    }
  }
  return cwd;
}

function kernelCommandHint(
  commandName: string,
  workspaceRoot: string,
): string | undefined {
  const hint =
    "Kernel commands run through the workshop host: pnpm exec forge <cmd>";
  if (commandName === "run") return hint;
  try {
    const manifest = readFileSync(
      join(workspaceRoot, "docs/command-manifest.generated.yaml"),
      "utf8",
    );
    if (
      new RegExp(
        `^\\s*- name: ${commandName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`,
        "m",
      ).test(manifest)
    ) {
      return hint;
    }
  } catch {
    // no manifest — unchanged output
  }
  return undefined;
}

function printCommandHelp(
  registry: ForgeCliRegistry,
  commandName: string,
): void {
  const resolved = resolveCommandName(commandName, registry);
  const cmd = resolved ? registry.getCommand(resolved) : undefined;
  if (!resolved || !cmd) {
    logger.error(`Unknown command: ${commandName}`);
    const hint = kernelCommandHint(commandName, process.cwd());
    if (hint) logger.info(hint);
    logger.info(`Run 'forge --help' for available commands.`);
    process.exit(1);
  }
  const displayName = resolved.replace(/^forge\./, "");
  console.log(`forge ${displayName}`);
  console.log(`\n  ${cmd.description}`);
  if (cmd.flags && Object.keys(cmd.flags).length > 0) {
    console.log("\nFlags:");
    for (const [flagName, flagSpec] of Object.entries(cmd.flags)) {
      const required = flagSpec.required ? " (required)" : "";
      const values = flagSpec.enum ? ` Values: ${flagSpec.enum.join(", ")}.` : "";
      console.log(`  --${flagName}${required}  ${flagSpec.description}${values}`);
    }
  }
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Command-name resolution (RFC-0699)
// ---------------------------------------------------------------------------

function resolveCommandName(
  commandName: string,
  registry: ForgeCliRegistry,
): string | undefined {
  if (registry.getCommand(commandName)) {
    if (commandName.startsWith("forge.")) {
      const unqualified = commandName.slice("forge.".length);
      logger.warn(
        "'" + commandName + "' is deprecated; use '" + unqualified + "'",
      );
    }
    return commandName;
  }
  const qualified = "forge." + commandName;
  if (registry.getCommand(qualified)) {
    return qualified;
  }
  return undefined;
}

async function reenterInProduct(
  commandName: string,
  rest: string[],
  workspaceRoot: string,
  productFlag: unknown,
): Promise<number> {
  const target = await resolveContextProductTarget(workspaceRoot, productFlag, {
    forgeRoot: resolveForgeRootFromCli(),
  });
  if (target.diagnostics.length > 0) {
    const first = target.diagnostics[0]!;
    logger.error(`[${commandName}] ${first.ruleId} ${first.message}`);
    if (first.fixHint) logger.error(`  fix: ${first.fixHint}`);
    return 1;
  }
  return runCliInProduct({
    cliEntry: fileURLToPath(import.meta.url),
    commandName,
    argv: stripProductFlag(rest),
    productRoot: target.productRoot,
  });
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const argv = process.argv.slice(2);

  if (
    argv.length === 0 ||
    (argv[0] === "--help" && argv.length === 1) ||
    argv[0] === "-h"
  ) {
    const registry = await buildRegistry();
    console.log(generateHelp(registry));
    process.exit(0);
  }

  if (argv[0] === "--help" && argv.length >= 2) {
    const registry = await buildRegistry();
    printCommandHelp(registry, argv[1]);
    return;
  }

  if (argv[0] === "--version" || argv[0] === "-v") {
    console.log(`forge ${VERSION}`);
    process.exit(0);
  }

  // RFC-1591: `forge agent-tools serve` is a CLI verb pair, not a registry
  // command. It accepts no extra argv: silently ignoring a workspace-looking
  // flag here would expose commands against a different context than intended.
  if (argv[0] === "agent-tools" && argv[1] === "serve") {
    if (argv.length > 2) {
      const diagnostic = {ruleId: argv[2]!.startsWith("--") ? "KERNEL-FLAG-01" : "KERNEL-ARG-01", severity: "error",
        message: `agent-tools serve accepts no additional CLI arguments (received ${argv[2]}).`,
        fixHint: "Run agent-tools serve without additional arguments in the intended approved workspace; the host may configure FORGE_WORKSPACE_ROOT explicitly."};
      if (argv.includes("--json") || argv.includes("--json=true")) console.log(JSON.stringify({command: "agent-tools serve", status: "error", exitCode: 1, diagnostics: [diagnostic], nextSteps: []}, null, 2));
      else logger.error(diagnostic.message);
      await exitAfterFlush(1);
    }
    const { serveAgentTools } = await import("../os/agent-tools/serve.ts");
    await serveAgentTools({
      workspaceRoot: process.env["FORGE_WORKSPACE_ROOT"] ?? process.cwd(),
    });
    return;
  }

  const commandName = argv[0];
  const rest = argv.slice(1);
  // The operator's cwd is lexical evidence: shells preserve the navigation
  // path in PWD while process.cwd() resolves to the physical location. The
  // dual-chain authority consistency check (RFC-0045 item 9 residue) can
  // only fire when the lexical form survives to discovery — prefer PWD when
  // it verifiably resolves to the same directory, exactly the trust pattern
  // shells themselves use. A mismatched or unresolvable PWD is ignored.
  const workspaceRoot = resolve(lexicalCwd());

  // Internal metadata probe used by context targeting. It runs only in the
  // re-entered child process inside the product checkout; operators never set
  // this variable themselves.
  if (process.env[CONTEXT_TARGET_PROBE_ENV] === "1") {
    const probeRegistry = await buildRegistry({ workspaceRoot });
    const probeResolved = resolveCommandName(commandName, probeRegistry);
    const probeCommand = probeResolved ? probeRegistry.getCommand(probeResolved) : undefined;
    const probeTopology = probeCommand
      ? resolveCommandTopology(probeCommand.name, probeCommand.topology)
      : undefined;
    process.stdout.write(`${JSON.stringify({
      known: probeCommand !== undefined,
      resolved: probeResolved,
      topology: probeTopology,
    })}\n`);
    process.exit(0);
  }

  // Catalogued context-targeted commands re-enter before the root registry is
  // built: no product command scan or execution happens in authority territory.
  const rawTopology = catalogTopologyForInvocation(commandName);
  const rawProduct = readProductFlag(rest);
  if (
    controlPlaneEnforcementActive(workspaceRoot) &&
    rawTopology?.controlPlane === "require-product" &&
    rawTopology.productTargeting === "context" &&
    rawProduct !== undefined
  ) {
    process.exit(await reenterInProduct(commandName, rest, workspaceRoot, rawProduct));
  }

  // RFC-0045 dual scope: an optional-context command runs at the root by
  // default, but a present --product re-enters the product honestly rather
  // than being accepted cosmetically (CTP-10 evidence: forge.doctor emitted
  // root diagnostics for a product token before this classification).
  if (
    controlPlaneEnforcementActive(workspaceRoot) &&
    rawTopology?.controlPlane === "allow" &&
    rawTopology.productTargeting === "optional-context" &&
    rawProduct !== undefined
  ) {
    process.exit(await reenterInProduct(commandName, rest, workspaceRoot, rawProduct));
  }

  const registry = await buildRegistry({ workspaceRoot });
  const resolved = resolveCommandName(commandName, registry);
  const command = resolved ? registry.getCommand(resolved) : undefined;

  if (!command) {
    // A product-local plugin is invisible to the root registry by construction.
    // Probe it in a child process already rooted in the product; never import
    // product plugin code into the authority-root process just for discovery.
    if (rawProduct !== undefined && controlPlaneEnforcementActive(workspaceRoot)) {
      const target = await resolveContextProductTarget(workspaceRoot, rawProduct, {
        forgeRoot: resolveForgeRootFromCli(),
      });
      if (target.diagnostics.length > 0) {
        const first = target.diagnostics[0]!;
        logger.error(`[${commandName}] ${first.ruleId} ${first.message}`);
        if (first.fixHint) logger.error(`  fix: ${first.fixHint}`);
        process.exit(1);
      }
      const probe = await probeCliInProduct({
        cliEntry: fileURLToPath(import.meta.url),
        commandName,
        productRoot: target.productRoot,
      });
      const lastLine = probe.stdout.trim().split("\n").filter(Boolean).at(-1) ?? "";
      let metadata: { known?: boolean; resolved?: string; topology?: { controlPlane?: string; productTargeting?: string } } = {};
      try {
        metadata = JSON.parse(lastLine) as typeof metadata;
      } catch {
        metadata = {};
      }
      if (
        metadata.known === true &&
        metadata.topology?.controlPlane === "require-product" &&
        metadata.topology.productTargeting === "context"
      ) {
        process.exit(await reenterInProduct(metadata.resolved ?? commandName, rest, workspaceRoot, rawProduct));
      }
      // RFC-0045 dual scope: plugin-declared optional-context commands
      // re-enter exactly like first-party catalogued ones — a present
      // --product must never be accepted cosmetically.
      if (
        metadata.known === true &&
        metadata.topology?.controlPlane === "allow" &&
        metadata.topology.productTargeting === "optional-context"
      ) {
        process.exit(await reenterInProduct(metadata.resolved ?? commandName, rest, workspaceRoot, rawProduct));
      }
      if (probe.stderr) process.stderr.write(probe.stderr);
    }
    const nearby = nearestCliName(commandName, registry.listCommandNames().map((name) => name.replace(/^forge\./, "")));
    const hint = kernelCommandHint(commandName, process.cwd());
    const diagnostic = {ruleId: "KERNEL-CMD-01", severity: "error", message: `Unknown command: ${commandName}`,
      fixHint: hint ?? (nearby ? `Did you mean forge ${nearby}?` : "Run forge --help for available commands."),
      ...(nearby ? {didYouMeanCommand: nearby} : {})};
    if (rest.includes("--json") || rest.includes("--json=true")) {
      console.log(JSON.stringify({command: commandName, status: "error", exitCode: 1, diagnostics: [diagnostic], nextSteps: []}, null, 2));
      await exitAfterFlush(1);
    }
    logger.error(diagnostic.message);
    logger.info(diagnostic.fixHint);
    process.exit(1);
  }

  const { flags, diagnostics } = resolveCliFlags(rest, command, registry.listCommandNames());
  // F-0540: help renders before required-flag validation — the operator cannot
  // discover a command's contract when discovering it already demands the
  // mandatory flags the help text exists to explain. Help is documentation,
  // never execution, so flag errors do not gate it.
  if (flags["help"] === true) {
    printCommandHelp(registry, commandName);
    return;
  }

  const flagErrors = diagnostics.filter((d) => d.severity === "error");
  if (flagErrors.length > 0) {
    if (flags["json"] === true) {
      console.log(JSON.stringify({status: "error", exitCode: 1, summary: `${command.name}: invalid flags`, diagnostics, nextSteps: []}, null, 2));
      await exitAfterFlush(1);
    }
    logger.error(
      `[${command.name}] ${flagErrors.length} flag error${flagErrors.length === 1 ? "" : "s"}`,
    );
    for (const diagnostic of diagnostics) {
      logger.error(`  ${diagnostic.ruleId} · ${diagnostic.message}`);
      if (diagnostic.fixHint) {
        logger.error(`  fix: ${diagnostic.fixHint}`);
      }
    }
    process.exit(1);
  }

  const admission = admitControlPlaneCommand(command, flags, workspaceRoot);
  if (!admission.admitted) {
    logger.error(`[${command.name}] ${admission.ruleId} ${admission.message}`);
    if (admission.fixHint) logger.error(`  fix: ${admission.fixHint}`);
    process.exit(1);
  }

  const topology = resolveCommandTopology(command.name, command.topology);
  if (
    admission.enforced &&
    topology.controlPlane === "require-product" &&
    topology.productTargeting === "context"
  ) {
    process.exit(await reenterInProduct(resolved!, rest, workspaceRoot, flags["product"]));
  }

  const outputFormat = flags["json"] === true ? "json" : "pretty";
  const dryRun = flags["dry-run"] === true;

  const input: ForgeCommandInput = { argv: rest, flags };
  const resolvedForgeRoot = resolveForgeRootFromCli();
  if (outputFormat === "pretty" && commandName === "forge.create") {
    logger.info(`forge root: ${resolvedForgeRoot ?? "(not resolved)"}`);
  }

  const context: ForgeRuntimeContext = {
    workspaceRoot,
    forgeRoot: resolvedForgeRoot,
    logger,
    dryRun,
    outputFormat,
    commandRegistry: registry,
  };
  // RFC-1306: the CLI is the command host — sibling invocation runs through
  // its own registry (core + plugins), so invoke-dependent commands work
  // standalone instead of failing closed.
  context.invoke = createRegistryInvoke(registry, () => context);
  activeRuntimeContext = context;

  // RFC-1568: --detach on a non-detachable command refuses GATE-RUN-01 before
  // any work; under --dry-run GATE-RUN-02. On a detachable command the parent
  // re-spawns itself detached, prints the pointer block, and exits 0 — the
  // outcome lives in the durable gate-run record.
  if (flags["detach"] === true && command.flags?.["detach"] === undefined) {
    const io = resolveIo(undefined);
    if (command.detachable !== true) {
      logger.error(
        `[${commandName}] GATE-RUN-01 --detach requires the command to declare \`detachable: true\` — ${commandName} does not`,
      );
      process.exit(1);
    }
    if (dryRun) {
      logger.error(
        `[${commandName}] GATE-RUN-02 --detach with --dry-run detaches nothing — run the dry-run attached`,
      );
      process.exit(1);
    }
    const common = await commonGitDir(io, workspaceRoot);
    const record = await startGateRun({
      commonGitDir: common,
      command: commandName,
      argv: rest.filter((t) => t !== "--detach" && !t.startsWith("--detach=")),
      cwd: repoRelativeCwd(common, workspaceRoot),
      detached: true,
      io,
    });
    const detached = await detachSelf({
      entry: process.argv[1] ?? "",
      argv: [
        commandName,
        ...rest.filter((t) => t !== "--detach" && !t.startsWith("--detach=")),
      ],
      record,
      commonGitDir: common,
    });
    record.pid = detached.pid;
    await saveGateRun(common, record, io);
    if (outputFormat === "json") {
      console.log(
        JSON.stringify(
          {
            data: {
              runId: detached.runId,
              pid: detached.pid,
              logPath: detached.logPath,
            },
            nextSteps: [],
          },
          null,
          2,
        ),
      );
    } else {
      for (const line of detachPointerLines(
        detached,
        common,
        "pnpm exec forge gate.run.status",
      )) {
        console.log(line);
      }
    }
    process.exit(0);
  }

  // RFC-1568: durable gate-run record for attached executions of detachable
  // commands; the detached child adopts the parent's record via env handoff.
  const ioForRecord = command.detachable === true ? resolveIo(undefined) : null;
  let gateRun: {
    common: string;
    record: GateRunRecord;
    io: WorkspaceIO;
  } | null = null;
  if (ioForRecord !== null && command.detachable === true) {
    try {
      const common = await commonGitDir(ioForRecord, workspaceRoot);
      const adoptedId = process.env[GATE_RUN_ID_ENV];
      gateRun = {
        common,
        io: ioForRecord,
        record: await startGateRun({
          commonGitDir: common,
          command: commandName,
          argv: rest,
          cwd: repoRelativeCwd(common, workspaceRoot),
          detached: adoptedId !== undefined,
          io: ioForRecord,
          ...(adoptedId !== undefined ? { runId: adoptedId } : {}),
        }),
      };
    } catch (error) {
      logger.warn(
        `[gate-run] record start failed (gate still runs): ${(error as Error).message}`,
      );
    }
  }

  try {
    const result = (await captureCommandLifecycle({
      io: resolveIo(undefined),
      cwd: workspaceRoot,
      commandName: command.name,
      argvCount: rest.length,
      dryRun,
      outputFormat,
      warn: (message) => logger.warn(message),
      execute: () => captureRuleCounters({command, cwd: workspaceRoot, io: resolveIo(undefined), dryRun,
        warn: (message) => logger.warn(message), execute: async () => (await command.execute(input, context)) as ForgeCommandResult | void}),
    })) as ForgeCommandResult | void;
    if (result && outputFormat === "json") {
      const output = shapeJsonOutput(result);
      console.log(JSON.stringify(output, null, 2));
    } else if (result && outputFormat === "pretty") {
      if (result.summary) {
        console.log(result.summary);
      }
      const nextStepsText = renderNextSteps(result.nextSteps);
      if (nextStepsText) {
        console.log(nextStepsText);
      }
      if (commandName === "forge.create") {
        console.log(renderIdeRecommendation());
      }
    }
    const exitCode = result?.exitCode ?? 0;
    if (gateRun !== null) {
      try {
        const resultData = result?.data;
        const dataRecord = resultData !== null && typeof resultData === "object" && !Array.isArray(resultData)
          ? resultData as {
              phaseTimings?: GateRunRecord["phaseTimings"];
              unattributedMs?: number;
              gate?: { reportPath?: unknown };
            }
          : undefined;
        const reportPath = typeof dataRecord?.gate?.reportPath === "string"
          ? dataRecord.gate.reportPath
          : undefined;
        await finishGateRun(
          gateRun.common,
          gateRun.record,
          {
            exitCode,
            ...(result?.summary ? { summary: result.summary } : {}),
            ...(reportPath !== undefined ? { reportPath } : {}),
            ...(dataRecord?.phaseTimings !== undefined ? { phaseTimings: dataRecord.phaseTimings } : {}),
            ...(dataRecord?.unattributedMs !== undefined ? { unattributedMs: dataRecord.unattributedMs } : {}),
          },
          gateRun.io,
        );
      } catch (recordError) {
        logger.warn(
          `[gate-run] record finish failed: ${(recordError as Error).message}`,
        );
      }
    }
    await exitAfterFlush(exitCode);
  } catch (error) {
    if (gateRun !== null) {
      try {
        // RFC-0097: a propagating error still carries the accumulated
        // timings — coverage survives exactly the failures where it matters.
        const thrown = error as {
          flowPhaseTimings?: GateRunRecord["phaseTimings"];
          flowUnattributedMs?: number;
        };
        await finishGateRun(
          gateRun.common,
          gateRun.record,
          {
            exitCode: 1,
            ...(thrown.flowPhaseTimings !== undefined
              ? { phaseTimings: thrown.flowPhaseTimings }
              : {}),
            ...(thrown.flowUnattributedMs !== undefined
              ? { unattributedMs: thrown.flowUnattributedMs }
              : {}),
          },
          gateRun.io,
        );
      } catch {
        // warn-only — never mask the real error below
      }
    }
    logger.error(
      error instanceof Error ? error.message : String(error),
      error instanceof Error && error.stack ? error.stack : undefined,
    );
    process.exit(1);
  }
}

/**
 * Exit once stdout has drained. A piped stdout is asynchronous: process.exit()
 * right after printing a large --json report dropped everything past the
 * ~64 KiB pipe buffer, so consumers parsed a truncated envelope.
 */
async function exitAfterFlush(code: number): Promise<never> {
  await new Promise<void>((resolve) =>
    process.stdout.write("", () => resolve()),
  );
  process.exit(code);
}

main().catch((error) => {
  logger.error(
    error instanceof Error ? error.message : String(error),
    error instanceof Error && error.stack ? error.stack : undefined,
  );
  process.exit(1);
});
