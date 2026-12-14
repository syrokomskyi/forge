/*
<MODULE_CONTRACT>
<purpose>RFC-0073: machine-readable schema markers and validators for forge/env-probe@1 and forge/env-setup@1 environment-care reports.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial env report schema module.</item>
</CHANGE_SUMMARY>
*/

import { z } from "zod";

export const ENV_PROBE_SCHEMA = "forge/env-probe@1" as const;
export const ENV_SETUP_SCHEMA = "forge/env-setup@1" as const;

export const envCapabilitySchema = z
  .object({
    id: z.string().min(1),
    requirement: z.enum(["required", "recommended", "optional"]),
    status: z.enum(["present", "missing", "misconfigured", "unknown", "not-applicable"]),
    detail: z.string(),
    remediationId: z.string().min(1).optional(),
  })
  .strict();

export const envProbeReportSchema = z
  .object({
    schema: z.literal(ENV_PROBE_SCHEMA),
    platform: z.enum(["linux", "darwin", "win32"]),
    capabilities: z.array(envCapabilitySchema),
    ok: z.boolean(),
  })
  .strict();

export const envSetupItemSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
    command: z.string().min(1),
    argv: z.array(z.string()).min(1),
    requiresAdmin: z.boolean(),
    status: z.enum(["pending", "applied", "manual", "skipped", "failed"]),
    detail: z.string().optional(),
  })
  .strict();

export const envSetupReportSchema = z
  .object({
    schema: z.literal(ENV_SETUP_SCHEMA),
    platform: z.enum(["linux", "darwin", "win32"]),
    dryRun: z.boolean(),
    items: z.array(envSetupItemSchema),
    ok: z.boolean(),
  })
  .strict();
