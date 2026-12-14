/*
<MODULE_CONTRACT>
<purpose>RFC-0073: machine-environment probe and consent-scoped setup planning for the standalone CLI, with required/recommended/optional capability levels.</purpose>
<non-goals><item>No silent installation, no project-scoped doctor diagnosis, and no verifier trust-boundary claims.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial env probe/setup capability model.</item>
</CHANGE_SUMMARY>
*/

import type { ExecResult } from "../types.ts";
import { currentPlatform, type PlatformId } from "./platform.ts";
import { resolveSh, type ResolveShOptions } from "./resolve-sh.ts";
import { ENV_PROBE_SCHEMA, ENV_SETUP_SCHEMA } from "./env-probe-schema.ts";

export type EnvRequirement = "required" | "recommended" | "optional";
export type EnvCapabilityStatus = "present" | "missing" | "misconfigured" | "unknown" | "not-applicable";

export interface EnvCapability {
  id: string;
  requirement: EnvRequirement;
  status: EnvCapabilityStatus;
  detail: string;
  remediationId?: string;
}

export interface EnvProbeReport {
  schema: typeof ENV_PROBE_SCHEMA;
  platform: PlatformId;
  capabilities: EnvCapability[];
  ok: boolean;
}

export interface EnvSetupItem {
  id: string;
  title: string;
  command: string;
  argv: string[];
  requiresAdmin: boolean;
  status: "pending" | "applied" | "manual" | "skipped" | "failed";
  detail?: string;
}

export interface EnvSetupReport {
  schema: typeof ENV_SETUP_SCHEMA;
  platform: PlatformId;
  dryRun: boolean;
  items: EnvSetupItem[];
  ok: boolean;
}

export type EnvRunner = (command: string, args: string[]) => Promise<ExecResult>;

export interface EnvProbeOptions {
  platform?: PlatformId;
  runner: EnvRunner;
  sh?: ResolveShOptions;
}

async function commandVersion(runner: EnvRunner, command: string, args = ["--version"]): Promise<{ present: boolean; detail: string }> {
  try {
    const result = await runner(command, args);
    if (result.exitCode === 0) {
      const first = (result.stdout.trim() || result.stderr.trim()).split("\n")[0]?.trim();
      return { present: true, detail: first || `${command} executable resolved` };
    }
    return { present: false, detail: (result.stderr.trim() || result.stdout.trim() || `${command} exited ${String(result.exitCode)}`).split("\n")[0]! };
  } catch (error) {
    return { present: false, detail: (error as Error).message };
  }
}

async function gitConfig(runner: EnvRunner, key: string): Promise<string | null> {
  try {
    const result = await runner("git", ["config", "--get", key]);
    if (result.exitCode !== 0) return null;
    const value = result.stdout.trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function cap(id: string, requirement: EnvRequirement, status: EnvCapabilityStatus, detail: string, remediationId?: string): EnvCapability {
  return remediationId ? { id, requirement, status, detail, remediationId } : { id, requirement, status, detail };
}

export async function probeEnvironment(options: EnvProbeOptions): Promise<EnvProbeReport> {
  const platform = options.platform ?? currentPlatform();
  const runner = options.runner;
  const capabilities: EnvCapability[] = [];

  const git = await commandVersion(runner, "git");
  capabilities.push(cap("git", "required", git.present ? "present" : "missing", git.detail, git.present ? undefined : "winget:Git.Git"));

  const node = await commandVersion(runner, "node");
  capabilities.push(cap("node", "required", node.present ? "present" : "missing", node.detail, node.present ? undefined : "winget:OpenJS.NodeJS.LTS"));

  const sh = resolveSh({ ...(options.sh ?? {}), platform });
  capabilities.push(
    sh.resolved === null
      ? cap("sh", "required", "missing", sh.refusal ? `${sh.refusal.id}: ${sh.refusal.reason}` : "sh is not resolvable", "winget:Git.Git")
      : cap("sh", "required", "present", `${sh.source}: ${sh.resolved}`),
  );

  if (platform === "win32") {
    const longpaths = await gitConfig(runner, "core.longpaths");
    capabilities.push(
      longpaths === "true"
        ? cap("core.longpaths", "required", "present", "git core.longpaths=true")
        : cap("core.longpaths", "required", "misconfigured", `git core.longpaths is ${longpaths ?? "unset"}; Windows checkouts can hit path-length failures`, "gitconfig:core.longpaths"),
    );
  } else {
    capabilities.push(cap("core.longpaths", "required", "not-applicable", "Windows-only capability"));
  }

  const pnpm = await commandVersion(runner, "pnpm");
  capabilities.push(cap("pnpm", "recommended", pnpm.present ? "present" : "missing", pnpm.detail, pnpm.present ? undefined : "corepack:pnpm"));

  const autocrlf = await gitConfig(runner, "core.autocrlf");
  if (autocrlf === "true" || autocrlf === "input") {
    capabilities.push(cap("core.autocrlf", "recommended", "misconfigured", `core.autocrlf=${autocrlf} can corrupt pre-.gitattributes checkouts`, "gitconfig:core.autocrlf"));
  } else {
    capabilities.push(cap("core.autocrlf", "recommended", "present", `core.autocrlf=${autocrlf ?? "unset"} is not a line-ending rewrite risk`));
  }

  const winget = await commandVersion(runner, "winget");
  capabilities.push(cap("winget", "optional", winget.present ? "present" : "missing", winget.detail));

  const jq = await commandVersion(runner, "jq");
  capabilities.push(cap("jq", "optional", jq.present ? "present" : "missing", jq.detail, jq.present ? undefined : "winget:jqlang.jq"));

  const curl = await commandVersion(runner, "curl");
  capabilities.push(cap("curl", "optional", curl.present ? "present" : "missing", curl.detail, curl.present ? undefined : "winget:cURL.cURL"));

  capabilities.push(
    platform === "win32"
      ? cap("developer-mode-symlinks", "optional", "unknown", "read-only probe does not create a symlink; copy/junction fallbacks remain available")
      : cap("developer-mode-symlinks", "optional", "not-applicable", "POSIX symlink semantics are the reference path"),
  );

  const ok = capabilities.every((c) => c.requirement !== "required" || c.status === "present" || c.status === "not-applicable");
  return { schema: ENV_PROBE_SCHEMA, platform, capabilities, ok };
}

const ITEM_DEFS: Record<string, Omit<EnvSetupItem, "status">> = {
  "winget:Git.Git": {
    id: "winget:Git.Git",
    title: "Install or repair Git for Windows",
    command: "winget install -e --id Git.Git",
    argv: ["winget", "install", "-e", "--id", "Git.Git"],
    requiresAdmin: false,
  },
  "winget:OpenJS.NodeJS.LTS": {
    id: "winget:OpenJS.NodeJS.LTS",
    title: "Install Node.js LTS",
    command: "winget install -e --id OpenJS.NodeJS.LTS",
    argv: ["winget", "install", "-e", "--id", "OpenJS.NodeJS.LTS"],
    requiresAdmin: false,
  },
  "gitconfig:core.longpaths": {
    id: "gitconfig:core.longpaths",
    title: "Enable git core.longpaths for this user",
    command: "git config --global core.longpaths true",
    argv: ["git", "config", "--global", "core.longpaths", "true"],
    requiresAdmin: false,
  },
  "gitconfig:core.autocrlf": {
    id: "gitconfig:core.autocrlf",
    title: "Disable automatic CRLF rewriting for this user",
    command: "git config --global core.autocrlf false",
    argv: ["git", "config", "--global", "core.autocrlf", "false"],
    requiresAdmin: false,
  },
  "corepack:pnpm": {
    id: "corepack:pnpm",
    title: "Enable pnpm through Corepack",
    command: "corepack enable pnpm",
    argv: ["corepack", "enable", "pnpm"],
    requiresAdmin: true,
  },
};

export function planEnvSetup(report: EnvProbeReport): EnvSetupItem[] {
  const seen = new Set<string>();
  const items: EnvSetupItem[] = [];
  for (const capability of report.capabilities) {
    if (capability.requirement === "optional") continue;
    if (capability.status !== "missing" && capability.status !== "misconfigured") continue;
    const id = capability.remediationId;
    if (!id || seen.has(id)) continue;
    const def = ITEM_DEFS[id];
    if (!def) continue;
    seen.add(id);
    items.push({ ...def, argv: [...def.argv], status: "pending" });
  }
  return items;
}
