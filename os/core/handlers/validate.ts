/*
<MODULE_CONTRACT>
<purpose>forge.validate — execute validate commands for all artifacts declared in the active stack profile. Supports --dry-run, --json, --artifact filtering, and violation parsing.</purpose>
<non-goals>
  <item>Do not implement dev or build logic — those are separate handlers.</item>
  <item>Do not import from @warpgogol/* — compass handler is intra-package within @warpgogol/forge.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0674: initial forge.validate handler with profile resolution, --dry-run, and per-artifact execution.</item>
  <item>RFC-0677: extended with --artifact filtering, violation parsing (outputFormat: json/plain), passed/allPassed fields.</item>
  <item>RFC-1253: compassDocs section — runs compass.docs.validate when bindings.paths.compassDocs resolves non-empty; errors enter allPassed.</item>
  <item>RFC-1097: step 6 — compass.migrate codemod run

Mechanical v1 to v2 header migration across the workspace: 942 files rewritten — CHANGE_SUMMARY windows collapsed into history, forbidden v1 blocks stripped, KEY_DECISIONS seeded from @ai-invariant comments (5 files) or TODO placeholders (103 files), blocks reordered to canonical order.</item>
  <item>RFC-1097: sweep — werkstatt-engine clean

Sweep batch 4: 73 Compass headers on headerless engine files (certification, component-runtime, isolation, evolution, testing), real KEY_DECISIONS on 75 files (kernel, cache, dht, swim, gitmesh, runtime), ~80 purpose expansions (CONTRACT-02/PURPOSE-02), non-goals on 13 CONTRACT-03 files, CS-07 history literal fix repo-wide (253 files). Policy: .template.ts/.template.astro excludedPaths. werkstatt-engine now 0 diagnostics.</item>
</CHANGE_SUMMARY>
*/

import { exec } from "../../../src/utils/sync-fs.ts";
import { promisify } from "node:util";
import type {
  Diagnostic,
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeRuntimeContext,
} from "../../../src/types.ts";
import { loadForgeConfig, resolveBinding } from "../../../src/config/forge-config.ts";
import { resolveActiveProfile, resolveLifecycleFlags } from "./profile-resolve.ts";
import { runCompassValidation } from "../../compass/handlers/compass-inventory-handler.ts";
import { runCompassDocsValidate } from "../../compass/handlers/compass-docs-validate.ts";
import { resolveProductTarget } from "../../../src/business/targeting.ts";
import { lifecycleBindingRefusal, resolveLifecycleCommand } from "./lifecycle-command.ts";
import { resolveShellForSpawn } from "../../../src/platform/resolve-sh.ts";
import { formatPlatformRefusal } from "../../../src/platform/platform.ts";

const execAsync = promisify(exec);

export interface ValidateViolation {
  file: string;
  line?: number;
  column?: number;
  severity: "error" | "warning";
  message: string;
}

export interface ForgeValidateArtifactResult {
  id: string;
  command: string;
  exitCode: number;
  passed: boolean;
  violations: ValidateViolation[];
  stdout: string;
  stderr: string;
}

export interface ForgeValidateCompassResult {
  passed: boolean;
  checkedFiles: number;
  failures: number;
  diagnostics: Array<{
    ruleId: string;
    severity: string;
    file: string;
    message: string;
    fix: string;
  }>;
}

export interface ForgeValidateCompassDocsResult {
  passed: boolean;
  scanned: { xmlFiles: number; pathsChecked: number; idsChecked: number };
  diagnostics: Diagnostic[];
}

export interface ForgeValidateResult {
  command: "forge.validate";
  profileId: string;
  product?: string;
  diagnostics?: Diagnostic[];
  artifacts: ForgeValidateArtifactResult[];
  allPassed: boolean;
  compass?: ForgeValidateCompassResult;
  compassDocs?: ForgeValidateCompassDocsResult;
}

export function parseViolations(
  output: string,
  outputFormat: "plain" | "json" | undefined,
  violationPattern: string | undefined,
): ValidateViolation[] {
  if (outputFormat === "json") {
    try {
      const parsed = JSON.parse(output) as unknown;
      if (Array.isArray(parsed)) {
        return parsed
          .filter((v): v is Record<string, unknown> => typeof v === "object" && v !== null)
          .map((v) => ({
            file: String(v["file"] ?? ""),
            line: typeof v["line"] === "number" ? v["line"] : undefined,
            column: typeof v["column"] === "number" ? v["column"] : undefined,
            severity: (v["severity"] === "warning" ? "warning" : "error") as "error" | "warning",
            message: String(v["message"] ?? ""),
          }))
          .filter((v) => v.file || v.message);
      }
      return [];
    } catch {
      return [];
    }
  }

  if (outputFormat === "plain" && violationPattern) {
    try {
      const regex = new RegExp(violationPattern, "gm");
      const violations: ValidateViolation[] = [];
      let match: RegExpExecArray | null;
      const MAX_MATCHES = 1000;
      let matchCount = 0;
      while ((match = regex.exec(output)) !== null && matchCount < MAX_MATCHES) {
        matchCount++;
        const groups = match.groups ?? {};
        violations.push({
          file: String(groups["file"] ?? ""),
          line: groups["line"] ? Number(groups["line"]) : undefined,
          column: groups["column"] ? Number(groups["column"]) : undefined,
          severity: (groups["severity"] === "warning" ? "warning" : "error") as "error" | "warning",
          message: String(groups["message"] ?? match[0]),
        });
        if (regex.lastIndex === match.index) regex.lastIndex++;
      }
      return violations;
    } catch {
      return [];
    }
  }

  return [];
}

export async function runValidate(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<ForgeCommandResult<ForgeValidateResult>> {
  const { logger } = context;
  let workspaceRoot = context.workspaceRoot;
  let effectiveContext = context;
  let productId: string | undefined;
  const productTarget = await resolveProductTarget(context.workspaceRoot, input.flags["product"], { forgeRoot: context.forgeRoot });
  if (productTarget.businessRoot !== null) {
    if (productTarget.diagnostics.length > 0) {
      return {
        data: {
          command: "forge.validate",
          profileId: "",
          artifacts: [],
          allPassed: false,
          diagnostics: productTarget.diagnostics,
        },
        exitCode: 1,
        summary: `forge.validate: refused — ${productTarget.diagnostics[0]?.ruleId ?? "BIZ-TARGET"} ${productTarget.diagnostics[0]?.message ?? "product target refusal"}`,
        nextSteps: productTarget.diagnostics[0]?.fixHint
          ? [{ action: productTarget.diagnostics[0].fixHint, kind: "required" }]
          : [],
      };
    }
    if (productTarget.productRoot !== null && productTarget.product !== null) {
      workspaceRoot = productTarget.productRoot;
      productId = productTarget.product.id;
      effectiveContext = { ...context, workspaceRoot };
    }
  }
  const { dryRun, profileIdOverride } = resolveLifecycleFlags(input, effectiveContext);
  const artifactFilter =
    typeof input.flags["artifact"] === "string" ? (input.flags["artifact"] as string) : undefined;

  const resolved = resolveActiveProfile(workspaceRoot, effectiveContext.forgeRoot, profileIdOverride);
  if (!resolved) {
    return {
      data: {
        command: "forge.validate",
        profileId: "",
        ...(productId ? { product: productId } : {}),
        artifacts: [],
        allPassed: false,
      },
      exitCode: 1,
      summary: "No active profile found. Set `profile` in forge.yaml or use --profile <id>.",
      nextSteps: [{ action: "Set profile in forge.yaml or use --profile <id>", kind: "required" }],
    };
  }

  const { profile } = resolved;

  if (!profile.artifacts || profile.artifacts.length === 0) {
    return {
      data: {
        command: "forge.validate",
        profileId: profile.id,
        ...(productId ? { product: productId } : {}),
        artifacts: [],
        allPassed: false,
      },
      exitCode: 1,
      summary: `Profile ${profile.id} does not declare any artifacts.`,
      nextSteps: [{ action: `Add artifacts section to profile ${profile.id}`, kind: "required" }],
    };
  }

  if (artifactFilter) {
    const found = profile.artifacts.find((a) => a.id === artifactFilter);
    if (!found) {
      return {
        data: {
          command: "forge.validate",
          profileId: profile.id,
          artifacts: [],
          allPassed: false,
        },
        exitCode: 1,
        summary: `Artifact ${artifactFilter} not declared in profile ${profile.id}.`,
        nextSteps: [{ action: `Check artifacts in profile ${profile.id}`, kind: "required" }],
      };
    }
  }

  const artifactsToValidate = artifactFilter
    ? profile.artifacts.filter((a) => a.id === artifactFilter)
    : profile.artifacts;

  const validateCommands = new Map<string, string>();
  for (const artifact of artifactsToValidate) {
    if (!artifact.validate) continue;
    const resolution = resolveLifecycleCommand(workspaceRoot, effectiveContext, artifact.validate.command);
    if (resolution.command === null) {
      const refusal = lifecycleBindingRefusal("forge.validate", `artifact ${artifact.id}`, resolution.bindingKey ?? "validate");
      return {
        data: {
          command: "forge.validate",
          profileId: profile.id,
          ...(productId ? { product: productId } : {}),
          artifacts: [],
          allPassed: false,
        },
        exitCode: 1,
        summary: refusal.summary,
        nextSteps: refusal.nextSteps,
      };
    }
    validateCommands.set(artifact.id, resolution.command);
  }

  if (dryRun) {
    const commands = artifactsToValidate
      .filter((a) => a.validate)
      .map((a) => ({ artifactId: a.id, command: validateCommands.get(a.id)! }));
    logger.info(`[dry-run] forge.validate — profile: ${profile.id}`);
    for (const cmd of commands) {
      logger.info(`  ${cmd.artifactId}: ${cmd.command}`);
    }
    return {
      data: {
        command: "forge.validate",
        profileId: profile.id,
        ...(productId ? { product: productId } : {}),
        artifacts: commands.map((c) => ({
          id: c.artifactId,
          command: c.command,
          exitCode: 0,
          passed: true,
          violations: [],
          stdout: "",
          stderr: "",
        })),
        allPassed: true,
        compass: {
          passed: true,
          checkedFiles: 0,
          failures: 0,
          diagnostics: [],
        },
      },
      summary: `[dry-run] ${commands.length} validate command(s) resolved`,
    };
  }

  const shellResolution = resolveShellForSpawn();
  if (shellResolution.shell === null) {
    return {
      exitCode: 1,
      summary: formatPlatformRefusal(shellResolution.refusal!),
    };
  }

  const results: ForgeValidateArtifactResult[] = [];

  for (const artifact of artifactsToValidate) {
    if (!artifact.validate) {
      logger.warn(`Skipping artifact ${artifact.id}: no validate command declared`);
      results.push({
        id: artifact.id,
        command: "",
        exitCode: 0,
        passed: true,
        violations: [],
        stdout: "",
        stderr: "skipped: no validate command",
      });
      continue;
    }

    const cmd = validateCommands.get(artifact.id);
    if (cmd === undefined) continue;
    const outputFormat = artifact.validate.outputFormat;
    const violationPattern = artifact.validate.violationPattern;
    try {
      const { stdout, stderr } = await execAsync(cmd, { cwd: workspaceRoot, timeout: 30_000, shell: shellResolution.shell === true ? undefined : (shellResolution.shell ?? undefined) });
      const violations = parseViolations(stdout + "\n" + stderr, outputFormat, violationPattern);
      results.push({
        id: artifact.id,
        command: cmd,
        exitCode: 0,
        passed: true,
        violations,
        stdout,
        stderr,
      });
      logger.success(`  ${artifact.id}: OK`);
    } catch (err) {
      const e = err as { code?: number; stdout?: string; stderr?: string; message: string };
      const rawStdout = e.stdout ?? "";
      const rawStderr = e.stderr ?? e.message;
      const violations = parseViolations(
        rawStdout + "\n" + rawStderr,
        outputFormat,
        violationPattern,
      );
      results.push({
        id: artifact.id,
        command: cmd,
        exitCode: e.code ?? 1,
        passed: false,
        violations,
        stdout: rawStdout,
        stderr: rawStderr,
      });
      logger.error(`  ${artifact.id}: FAILED (exit ${e.code ?? 1})`);
    }
  }

  const artifactsAllPassed = results.every((r) => r.passed);

  let compassResult: ForgeValidateCompassResult | undefined;
  try {
    const compassResponse = await runCompassValidation({ argv: [], flags: {} }, effectiveContext);
    if (compassResponse.data) {
      compassResult = {
        passed: (compassResponse.exitCode ?? 0) === 0,
        checkedFiles: compassResponse.data.checkedFiles,
        failures: compassResponse.data.failures,
        diagnostics: compassResponse.data.diagnostics,
      };
    }
  } catch {
    // compass.validate not available in this workspace — skip
  }

  // RFC-1253: corpus validation by resolved binding — errors enter allPassed.
  let compassDocsResult: ForgeValidateCompassDocsResult | undefined;
  try {
    const config = loadForgeConfig(workspaceRoot, effectiveContext.forgeRoot);
    const bound = resolveBinding(config, "paths.compassDocs");
    if (Array.isArray(bound) && bound.length > 0) {
      const docsResponse = await runCompassDocsValidate({ argv: [], flags: {} }, effectiveContext);
      if (docsResponse.data) {
        compassDocsResult = {
          passed: (docsResponse.exitCode ?? 0) === 0,
          scanned: docsResponse.data.scanned,
          diagnostics: docsResponse.data.diagnostics,
        };
      }
    }
  } catch {
    // forge.yaml missing/unreadable — binding unresolved; skip section
  }

  const allPassed =
    artifactsAllPassed && (compassResult?.passed ?? true) && (compassDocsResult?.passed ?? true);

  const summaryParts: string[] = [
    allPassed
      ? `forge.validate: all ${results.length} artifact(s) passed`
      : `forge.validate: ${results.filter((r) => !r.passed).length} artifact(s) failed`,
  ];
  if (compassResult) {
    summaryParts.push(
      compassResult.passed
        ? `compass: OK (${compassResult.checkedFiles} files)`
        : `compass: ${compassResult.failures} failure(s)`,
    );
  }
  if (compassDocsResult) {
    summaryParts.push(
      compassDocsResult.passed
        ? `compassDocs: OK (${compassDocsResult.scanned.xmlFiles} files)`
        : `compassDocs: ${compassDocsResult.diagnostics.filter((d) => d.severity === "error").length} error(s)`,
    );
  }

  return {
    data: {
      command: "forge.validate",
      profileId: profile.id,
      ...(productId ? { product: productId } : {}),
      artifacts: results,
      allPassed,
      compass: compassResult,
      compassDocs: compassDocsResult,
    },
    exitCode: allPassed ? 0 : 1,
    summary: summaryParts.join("; "),
  };
}
