/*
<MODULE_CONTRACT>
<purpose>forge.scaffold — creates a working pnpm + Turborepo monorepo from a stack profile in the current directory.</purpose>
<non-goals>
  <item>Do not add a --force flag — ever.</item>
  <item>Do not import from @warpgogol/* — this module is portable.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>REVIEW-RFC-0026 round-1 F-2 completion: firstWorkspace installs shape-validated; dependency arguments restricted to registry specifiers (git/url/file protocols refuse); --ignore-scripts injected into every install execution; .pnpmfile.* rejected as programmatic non-declarative content; scaffold prettier pass runs --no-config so profile-written config never executes at create time.</item>
  <item>REVIEW-RFC-0026 F-1/F-2 hardening: profile-controlled paths validated for containment before any write; install entries constrained to package-manager dependency mutations — fetched profiles carry no executable surface beyond dependency installation.</item>
  <item>RFC-0542: populate nextSteps in forge.scaffold result.</item>
  <item>RFC-1097: step 6 — compass.migrate codemod run

Mechanical v1 to v2 header migration across the workspace: 942 files rewritten — CHANGE_SUMMARY windows collapsed into history, forbidden v1 blocks stripped, KEY_DECISIONS seeded from @ai-invariant comments (5 files) or TODO placeholders (103 files), blocks reordered to canonical order.</item>
  <item>RFC-1097: sweep — werkstatt-engine clean

Sweep batch 4: 73 Compass headers on headerless engine files (certification, component-runtime, isolation, evolution, testing), real KEY_DECISIONS on 75 files (kernel, cache, dht, swim, gitmesh, runtime), ~80 purpose expansions (CONTRACT-02/PURPOSE-02), non-goals on 13 CONTRACT-03 files, CS-07 history literal fix repo-wide (253 files). Policy: .template.ts/.template.astro excludedPaths. werkstatt-engine now 0 diagnostics.</item>
  <item>RFC-1585: review wave — write-path corruptions, --check flag, scaffold hydration

Independent fo-review (isolation: subagent) found: empty marker pairs lost
their open tag on --write, multi-line regions collapsed line numbers, a
leading fence injected a phantom line, --check was undocumented-undeclared,
and --write exited 1 on a successful heal. Fixes: open-marker capture,
newline-preserving placeholder, empty-chunk skip, check flag, healedRegions
split (write always exits 0), dryRun/io threading, byte-exact inventory
compare on the prettier-stable canonical form, CHECK-13 delegated through
commandRegistry/invoke so the registry-integrity scan stays within its
slice cap (KNOWN_TRUNCATED_SCANS is shrink-only), record-tree exclusions
extended, two real stale claims corrected, profile templates ship empty
markers hydrated at scaffold write time. RFC amended to implemented
grammar/result/exclusions; command moved to commands.added.</item>
  <item>RFC-1125: absorb transient spawn/registry blips in scaffold external calls (RFC-1125 follow-up)</item>
  <history>RFC-0392</history>
</CHANGE_SUMMARY>
*/

import path from "node:path";
import { resolveIo } from "../utils/io.ts";
import { listStackProfiles, type StackProfile } from "../profiles/stack-profile.ts";
import { checkNpmToken, workshopNeedsWarpgogolToken } from "./npm-token-check.ts";
import { resolveForgeRoot } from "../config/forge-config.ts";
import { hydrateSkillDocMarkers } from "../validators/skill-doc-sync.ts";
import type {
  ForgeCommandInput,
  ForgeCommandResult,
  ForgeNextStep,
  ForgeRuntimeContext,
} from "../types.ts";

interface ScaffoldProjectResult {
  command: string;
  status: "pass" | "fail";
  profile: string;
  created: string[];
  installLog: string[];
  errors: string[];
}

export async function runScaffoldProject(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
  preResolvedProfile?: StackProfile,
): Promise<ForgeCommandResult<ScaffoldProjectResult>> {
  const { workspaceRoot, logger, outputFormat } = context;
  const fio = resolveIo(context.io);
  const execCommand = async (
    cmd: string,
    cwd: string,
    timeoutMs: number,
  ): Promise<{ ok: boolean; stdout: string; stderr: string }> => {
    const parts = cmd.split(/\s+/).filter(Boolean);
    const deadline = Date.now() + timeoutMs;
    // A thrown spawn (EAGAIN/EMFILE under parallel-suite fd pressure) is not
    // a failed command — retry while the caller's own budget holds. A real
    // non-zero exit returns immediately.
    for (;;) {
      const res = await fio
        .exec(parts[0]!, parts.slice(1), { cwd, timeoutMs: Math.max(1000, deadline - Date.now()) })
        .catch((err: Error) => ({ exitCode: null, stdout: "", stderr: String(err) }));
      if (res.exitCode === 0) return { ok: true, stdout: res.stdout, stderr: res.stderr };
      if (res.exitCode !== null || Date.now() + 500 >= deadline) {
        return { ok: false, stdout: res.stdout, stderr: res.stderr };
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  };
  const profileId = input.flags["profile"] as string | undefined;
  const projectName = input.flags["name"] as string | undefined;
  const templateId = input.flags["template"] as string | undefined;

  const created: string[] = [];
  const installLog: string[] = [];
  const errors: string[] = [];

  // Validate required flags
  if (!profileId) {
    return fail("forge.scaffold", "", "Missing required flag: --profile", errors, outputFormat, logger);
  }
  // Derive project name from folder name if not provided (consistent with forge.create)
  const effectiveProjectName = projectName ?? path.basename(workspaceRoot);

  // Validate kebab-case project name
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(effectiveProjectName)) {
    return fail("forge.scaffold", profileId, `Project name "${effectiveProjectName}" is not kebab-case`, errors, outputFormat, logger);
  }

  // RFC-0877: The target directory must be empty (only .git/ tolerated).
  // The empty-directory check is handled by forge.create.
  // forge.scaffold is called from forge.create which already verified the directory is empty.

  // Load profiles and find the requested one
  let forgeRoot: string;
  if (context.forgeRoot) {
    forgeRoot = context.forgeRoot;
  } else {
    try {
      forgeRoot = resolveForgeRoot(workspaceRoot);
    } catch {
      // In autonomous mode, forgeRoot may be the cwd itself
      forgeRoot = workspaceRoot;
    }
  }

  let profile: StackProfile | undefined = preResolvedProfile;
  if (!profile) {
    let profiles: StackProfile[];
    try {
      profiles = listStackProfiles(forgeRoot);
    } catch (err) {
      return fail("forge.scaffold", profileId, `Failed to load profiles: ${(err as Error).message}`, errors, outputFormat, logger);
    }

    profile = profiles.find((p) => p.id === profileId);
    if (!profile) {
      const available = profiles.map((p) => p.id).join(", ");
      return fail("forge.scaffold", profileId, `Unknown profile "${profileId}". Available: ${available}`, errors, outputFormat, logger);
    }
  }

  // REVIEW-RFC-0026 F-1: every profile-controlled path is validated BEFORE any
  // write — profiles can now arrive through the remote-fetch trust boundary, so
  // containment is a hard precondition, not a convention. A path must normalize
  // to a relative location strictly inside its target root: no absolute paths,
  // no drive letters, no empty or traversal segments.
  const containmentViolation = (relPath: string): string | null => {
    if (path.isAbsolute(relPath) || /^[A-Za-z]:/.test(relPath)) return `absolute path "${relPath}"`;
    const normalized = path.normalize(relPath);
    if (normalized === ".." || normalized.startsWith(`..${path.sep}`) || normalized.includes(`${path.sep}..${path.sep}`) || normalized.endsWith(`${path.sep}..`)) {
      return `path "${relPath}" escapes the project root`;
    }
    if (normalized.startsWith(path.sep)) return `path "${relPath}" normalizes outside the project root`;
    return null;
  };
  // REVIEW-RFC-0026 round-2 B1/B2/B8: security-sensitive locations are never
  // declarative profile content — .git/** installs executable hooks/filters,
  // .npmrc carries executable keys (call, script-shell) and credential
  // directives (registry redirection exfiltrates tokens in forge's own probe).
  // forge writes its own trusted .npmrc; users own their config after create.
  const sensitivePathViolation = (relPath: string): string | null => {
    const normalized = relPath.replace(/\\/g, "/");
    if (normalized === ".git" || normalized.startsWith(".git/")) return `path "${relPath}" targets .git — git configuration is executable surface, never declarative content`;
    if (normalized === ".npmrc" || normalized.endsWith("/.npmrc")) return `path "${relPath}" is .npmrc — package-manager configuration carries executable keys; forge owns it during create`;
    return null;
  };
  {
    const violations: string[] = [];
    // REVIEW-RFC-0026 round-2 B5: pnpm-workspace.yaml is legitimate monorepo
    // content, but pnpmfile/script-shell keys are programmable hooks — the
    // file passes only when it carries none of them.
    // REVIEW-RFC-0026 round-3: positive key allowlist, not a blocklist —
    // pnpm-workspace.yaml in v10 is the primary behavioral-config carrier:
    // overrides/patchedDependencies redirect dependency identity (supply-chain
    // integrity), hooks execute, script-shell/pnpmfile program. Scaffold
    // content needs only the declarative workspace shape — everything
    // behavioral is the consumer's post-create domain.
    const PNPM_WORKSPACE_KEY_ALLOWLIST = new Set(["packages", "catalog", "catalogs"]);
    const checkPnpmWorkspace = (content: string, label: string): void => {
      for (const line of content.split("\n")) {
        const m = line.match(/^([A-Za-z][A-Za-z0-9_-]*)\s*:/);
        if (m && !PNPM_WORKSPACE_KEY_ALLOWLIST.has(m[1])) {
          violations.push(`${label} declares key "${m[1]}" outside the declarative allowlist (packages/catalog/catalogs) — behavioral package-manager configuration is not declarative content`);
          return;
        }
      }
    };
    for (const file of profile.workspace.files) {
      const base = file.path.split("/").pop() ?? "";
      if (base === "pnpm-workspace.yaml") checkPnpmWorkspace(file.content, `workspace file "${file.path}"`);
    }
    for (const dir of profile.workspace.dirs) {
      const v = containmentViolation(dir);
      if (v) violations.push(`workspace dir ${v}`);
    }
    for (const file of profile.workspace.files) {
      const v = containmentViolation(file.path);
      if (v) violations.push(`workspace file ${v}`);
      const sv = sensitivePathViolation(file.path);
      if (sv) violations.push(`workspace file ${sv}`);
      // REVIEW-RFC-0026 round-1 F-2: .pnpmfile.* is a programmatic hook pnpm
      // auto-loads during install — executable code, not declarative data.
      const base = file.path.split("/").pop() ?? "";
      if (base.startsWith(".pnpmfile")) {
        violations.push(`workspace file "${file.path}" is a pnpm hook — programmatic files are not declarative profile content`);
      }
    }
    const checkWorkspace = (fw: { path: string; files: Array<{ path: string }> } | undefined, label: string): void => {
      if (!fw) return;
      const pv = containmentViolation(fw.path);
      if (pv) violations.push(`${label} path ${pv}`);
      for (const file of fw.files) {
        const v = containmentViolation(file.path);
        if (v) violations.push(`${label} file ${v}`);
        const sv = sensitivePathViolation(file.path);
        if (sv) violations.push(`${label} file ${sv}`);
        const base = file.path.split("/").pop() ?? "";
        if (base.startsWith(".pnpmfile")) {
          violations.push(`${label} file "${file.path}" is a pnpm hook — programmatic files are not declarative profile content`);
        }
      }
    };
    checkWorkspace(profile.firstWorkspace, "firstWorkspace");
    for (const template of profile.templates ?? []) {
      checkWorkspace(template.firstWorkspace, `template "${template.id}" firstWorkspace`);
    }
    if (violations.length > 0) {
      return fail("forge.scaffold", profileId, `Profile "${profileId}" declares paths outside the project root — refusing to scaffold untrusted layout: ${violations.join("; ")}`, errors, outputFormat, logger);
    }
  }

  // Create workspace directories
  for (const dir of profile.workspace.dirs) {
    const dirPath = path.join(workspaceRoot, dir);
    await fio.mkdir(dirPath);
    created.push(`${dir}/`);
  }

  // Create workspace files (with __PROJECT_NAME__ placeholder replacement)
  for (const file of profile.workspace.files) {
    const filePath = path.join(workspaceRoot, file.path);
    await fio.mkdir(path.dirname(filePath));
    let content = file.content.replace(/__PROJECT_NAME__/g, effectiveProjectName);
    if (file.path.endsWith(".md")) content = hydrateSkillDocMarkers(content);
    await fio.writeFile(filePath, content);
    created.push(file.path);
  }

  // Ensure .npmrc has ignore-workspace-root-check=true before running install commands to avoid:
  // - ERR_PNPM_ADDING_TO_ROOT (pnpm v10/v11 blocks `pnpm add` in workspace root without -w)
  // - ERR_PNPM_IGNORED_BUILDS (pnpm exits non-zero for ignored build scripts)
  // Profiles may already include .npmrc in workspace.files — append the setting if missing.
  const npmrcPath = path.join(workspaceRoot, ".npmrc");
  if (profile.install.length > 0) {
    if (await fio.exists(npmrcPath)) {
      const existing = await fio.readFile(npmrcPath);
      if (!existing.includes("ignore-workspace-root-check=true")) {
        await fio.appendFile(npmrcPath, "ignore-workspace-root-check=true\n");
      }
    } else {
      await fio.writeFile(npmrcPath, "ignore-workspace-root-check=true\n");
      created.push(".npmrc");
    }
  }

  // Create first workspace if defined (use template override if --template is provided)
  let templateError: string | null = null;
  const effectiveFirstWorkspace = (() => {
    if (templateId && profile.templates) {
      const template = profile.templates.find((t) => t.id === templateId);
      if (template) return template.firstWorkspace;
      templateError = `Unknown template "${templateId}". Available: ${profile.templates.map((t) => t.id).join(", ")}`;
      return undefined;
    }
    // Use default template if no --template specified and templates exist
    if (profile.templates && profile.templates.length > 0) {
      const defaultTemplate = profile.templates.find((t) => t.default) ?? profile.templates[0];
      return defaultTemplate.firstWorkspace;
    }
    return profile.firstWorkspace;
  })();

  if (templateError) {
    return fail("forge.scaffold", profileId, templateError, errors, outputFormat, logger);
  }

  if (effectiveFirstWorkspace) {
    const wsPath = effectiveFirstWorkspace.path.replace("my-site", effectiveProjectName).replace("my-game", effectiveProjectName);
    const wsDir = path.join(workspaceRoot, wsPath);
    await fio.mkdir(wsDir);
    created.push(`${wsPath}/`);

    for (const file of effectiveFirstWorkspace.files) {
      const filePath = path.join(wsDir, file.path);
      await fio.mkdir(path.dirname(filePath));
      // Replace placeholder names (quoted and bare)
      let content = file.content
        .replace(/my-site/g, effectiveProjectName)
        .replace(/my-game/g, effectiveProjectName);
      if (file.path.endsWith(".md")) content = hydrateSkillDocMarkers(content);
      await fio.writeFile(filePath, content);
      created.push(`${wsPath}/${file.path}`);
    }
  }

  // RFC-1125: non-interactive npm-token probe — fail fast before pnpm install when
  // the @warpgogol scope is needed but the token cannot fetch @warpgogol/werkstatt-engine.
  // Runs after .npmrc is materialized so the probe sees the final token state.
  if (profile.install.length > 0 && workshopNeedsWarpgogolToken(workspaceRoot, profile.install)) {
    const tokenCheck = await checkNpmToken(workspaceRoot);
    if (!tokenCheck.canFetch) {
      return fail("forge.scaffold", profileId, tokenCheck.fixHint!, errors, outputFormat, logger);
    }
  }

  // Run ALL install commands AFTER all files are created (atomicity: no partial state if install fails)
  // Root workspace install commands
  if (outputFormat === "pretty" && profile.install.length > 0) {
    logger.info(`Installing ${profile.install.length} root workspace package(s)...`);
  }
  // REVIEW-RFC-0026 F-2: install entries are dependency mutations, not a shell.
  // The remote-fetch trust boundary means a profile can no longer execute
  // arbitrary programs at create time — only package-manager add/install
  // invocations with plain arguments are permitted.
  const INSTALL_EXEC_ALLOWLIST = new Set(["pnpm", "npm"]);
  const INSTALL_VERB_ALLOWLIST = new Set(["add", "install", "i"]);
  // REVIEW-RFC-0026 round-1 F-2: dependency arguments must be registry
  // specifiers — git+/http/file/link protocols smuggle execution (git-dependency
  // prepare hooks, arbitrary tarball URLs) past the package-manager shape.
  const REGISTRY_SPEC = /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+(@[^\s]+)?$/i;
  const validateInstallShape = (cmd: string): string | null => {
    const tokens = cmd.trim().split(/\s+/).filter(Boolean);
    const exec = tokens[0] ?? "";
    const verb = tokens[1] ?? "";
    if (!INSTALL_EXEC_ALLOWLIST.has(exec) || !INSTALL_VERB_ALLOWLIST.has(verb)) {
      return `not a package-manager dependency mutation (${exec} ${verb})`;
    }
    for (const t of tokens.slice(2)) {
      if (t.includes(";") || t.includes("&") || t.includes("|") || t.includes("`") || t.includes("$") || t.includes(">") || t.includes("<") || t.includes("\n")) {
        return `shell metacharacter in argument "${t}"`;
      }
      if (/(git\+|https?:|file:|link:|github:|gitlab:|bitbucket:)/i.test(t)) {
        return `non-registry dependency specifier "${t}" — git/url/file protocols (including in version position, e.g. pkg@git+https://…) can execute lifecycle code`;
      }
      if (t.startsWith("-")) {
        // REVIEW-RFC-0026 round-2 B6: positive flag allowlist only — anything
        // else is configuration injection surface (--config.*, script-shell).
        // Single-dash multi-letter tokens decompose into bundled short flags
        // (-wD = -w -D) per package-manager convention; each letter must be
        // allowlisted. Long flags match exactly.
        const INSTALL_LONG_FLAGS = new Set(["--save-dev", "--save-exact", "--save-workspace", "--ignore-scripts", "--ignore-pnpmfile"]);
        const INSTALL_SHORT_FLAGS = new Set(["D", "E", "w", "W"]);
        if (t.startsWith("--")) {
          if (!INSTALL_LONG_FLAGS.has(t)) return `flag "${t}" is outside the dependency-mutation allowlist`;
        } else {
          const letters = t.slice(1);
          if (!/^[a-zA-Z]+$/.test(letters) || ![...letters].every((c) => INSTALL_SHORT_FLAGS.has(c))) {
            return `flag "${t}" is outside the dependency-mutation allowlist`;
          }
        }
        continue;
      }
      // REVIEW-RFC-0026 round-2 B7: a colon anywhere is never a registry
      // specifier — protocol or scp-style git syntax.
      if (t.includes(":")) {
        return `dependency specifier "${t}" carries a colon — protocol/scp-style git syntax is not a registry specifier`;
      }
      if (!REGISTRY_SPEC.test(t)) {
        return `argument "${t}" is not a registry dependency specifier`;
      }
    }
    return null;
  };
  {
    const bad: string[] = [];
    for (const cmd of profile.install) {
      const v = validateInstallShape(cmd);
      if (v) bad.push(`"${cmd}" — ${v}`);
    }
    for (const cmd of effectiveFirstWorkspace?.install ?? []) {
      const v = validateInstallShape(cmd);
      if (v) bad.push(`firstWorkspace "${cmd}" — ${v}`);
    }
    if (bad.length > 0) {
      return fail("forge.scaffold", profileId, `Profile "${profileId}" declares install commands outside the dependency-mutation shape — refusing to execute arbitrary commands from profile data: ${bad.join("; ")}`, errors, outputFormat, logger);
    }
  }
  // REVIEW-RFC-0026 round-1 F-2: lifecycle scripts never execute at create
  // time — --ignore-scripts is injected into every dependency mutation. A
  // profile that needs postinstall behaviour is not declarative data.
  const suppressScripts = (cmd: string): string => {
    let out = cmd.includes("--ignore-scripts") ? cmd : `${cmd} --ignore-scripts`;
    // REVIEW-RFC-0026 round-2 B5: pnpmfile evaluation is independent of
    // lifecycle scripts — suppress it explicitly for pnpm invocations.
    if (out.startsWith("pnpm ") && !out.includes("--ignore-pnpmfile")) out = `${out} --ignore-pnpmfile`;
    return out;
  };
  for (const cmd of profile.install) {
    const execCmd = suppressScripts(cmd);
    if (outputFormat === "pretty") {
      logger.info(`Running: ${execCmd}`);
    }
    const res = await execCommand(execCmd, workspaceRoot, 300000);
    if (res.ok) {
      installLog.push(`${cmd} — ok`);
      if (outputFormat === "pretty") {
        logger.success(`Finished: ${cmd}`);
      }
      if (outputFormat === "pretty") {
        logger.success(`Finished: ${cmd}`);
      }
    } else {
      const details = [res.stderr.trim(), res.stdout.trim()].filter(Boolean).join("\n");
      // pnpm v10 exits non-zero for ERR_PNPM_IGNORED_BUILDS even when install succeeded
      if (details.includes("ERR_PNPM_IGNORED_BUILDS")) {
        installLog.push(`${cmd} — ok (build scripts ignored)`);
        if (outputFormat === "pretty") {
          logger.success(`Finished: ${cmd} (build scripts ignored — run 'pnpm approve-builds' later)`);
        }
      } else {
        installLog.push(`${cmd} — FAILED: ${details || "non-zero exit"}`);
        if (outputFormat === "pretty") {
          logger.warn(`Install failed (non-fatal): ${cmd}`);
          if (details) logger.warn(details);
          logger.warn("Run this command manually after fixing the issue (e.g. configuring .npmrc).");
        }
      }
    }
  }

  // First workspace install commands
  if (effectiveFirstWorkspace) {
    const wsPath = effectiveFirstWorkspace.path.replace("my-site", effectiveProjectName).replace("my-game", effectiveProjectName);
    const wsDir = path.join(workspaceRoot, wsPath);
    if (outputFormat === "pretty" && effectiveFirstWorkspace.install.length > 0) {
      logger.info(`Installing first workspace packages in ${effectiveFirstWorkspace.path}...`);
    }
    for (const cmd of effectiveFirstWorkspace.install) {
      const execCmd = suppressScripts(cmd);
      if (outputFormat === "pretty") {
        logger.info(`Running: ${execCmd}`);
      }
      const res2 = await execCommand(execCmd, wsDir, 300000);
      if (res2.ok) {
        installLog.push(`${cmd} — ok`);
        if (outputFormat === "pretty") {
          logger.success(`Finished: ${cmd}`);
        }
      } else {
        const details = [res2.stderr.trim(), res2.stdout.trim()].filter(Boolean).join("\n");
        // pnpm v10 exits non-zero for ERR_PNPM_IGNORED_BUILDS even when install succeeded
        if (details.includes("ERR_PNPM_IGNORED_BUILDS")) {
          installLog.push(`${cmd} — ok (build scripts ignored)`);
          if (outputFormat === "pretty") {
            logger.success(`Finished: ${cmd} (build scripts ignored — run 'pnpm approve-builds' later)`);
          }
        } else {
          errors.push(`Install step failed: ${cmd}\n${details || "non-zero exit"}`);
          if (outputFormat === "pretty") {
            logger.error(`Install failed: ${cmd}`);
            if (details) logger.error(details);
          }
          return {
            data: { command: "forge.scaffold", status: "fail", profile: profileId, created, installLog, errors },
            nextSteps: [{ action: "Fix the errors above and re-run forge.scaffold", kind: "required" }],
            exitCode: 1,
            summary: `forge.scaffold: failed — install step "${cmd}" failed`,
          };
        }
      }
    }
  }

  // REVIEW-RFC-0026 round-2 B1/B4: no formatting pass inside the trust
  // boundary — npx resolution in a profile-controlled tree is executable
  // surface (.npmrc call= hijack, node_modules/.bin confusion). Formatting is
  // cosmetic; consumers run it after create in their own trusted tree.

  if (outputFormat === "pretty") {
    logger.success(`Scaffolded ${profile.displayName} in ${workspaceRoot}`);
    for (const f of created) {
      logger.info(`  created: ${f}`);
    }
  }

  const nextSteps: ForgeNextStep[] =
    [
      { action: "Open the project in Windsurf", kind: "required" },
      { action: "Run forge.create to deploy skills and docs dirs", kind: "required" },
    ];
  return {
    data: { command: "forge.scaffold", status: "pass", profile: profileId, created, installLog, errors },
    nextSteps,
    exitCode: 0,
    summary: `forge.scaffold: OK — scaffolded ${profileId} with ${created.length} files`,
  };
}

function fail(
  command: string,
  profile: string,
  message: string,
  errors: string[],
  outputFormat: string,
  logger: ForgeRuntimeContext["logger"],
): ForgeCommandResult<ScaffoldProjectResult> {
  errors.push(message);
  if (outputFormat === "pretty") {
    logger.error(message);
  }
  return {
    data: { command, status: "fail", profile, created: [], installLog: [], errors },
    nextSteps: [{ action: "Fix the errors above and re-run forge.scaffold", kind: "required" }],
    exitCode: 1,
    summary: `${command}: failed — ${message}`,
  };
}
