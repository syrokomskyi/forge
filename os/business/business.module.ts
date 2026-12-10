/*
<MODULE_CONTRACT>
<purpose>business.module — registers the RFC-0043 business control-plane lifecycle commands into the forge registry: project.create, business.create and the business.project create/adopt/extract family for managed-product governance.</purpose>
<non-goals>
  <item>No handler logic here — implementations live in src/business/lifecycle.ts.</item>
  <item>No Warpgogol-specific migration command.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0047 review r1: honest business.validate export-topology read surface</item>
  <item>RFC-0047 review r3: disclose built-in export topology validation in command copy</item>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import type { ForgeModule } from "../../src/forge-module.ts";
import { runBusinessValidate } from "../../src/business/validate.ts";
import {
  runBusinessDecisionCreate,
  runBusinessDecisionList,
  runBusinessDecisionResolve,
} from "../../src/business/decisions.ts";
import {
  runBusinessCreate,
  runBusinessProjectAdopt,
  runBusinessProjectCreate,
  runBusinessProjectExtract,
  runProjectCreate,
} from "../../src/business/lifecycle.ts";

const profileFlag = {
  kind: "string" as const,
  required: true,
  description: "Stack profile reference used for the created project/product.",
};
const dryRunFlag = {
  kind: "boolean" as const,
  description: "Plan only — write nothing.",
};
const jsonLikeWrites = ["forge.yaml", "system/products.yaml", "products/**", ".forge/business-operations/**", "AGENTS.md", "package.json"];

export async function createForgeBusinessModule(): Promise<ForgeModule> {
  return {
    name: "forge-business",
    version: "0.1.0",
    runtime: "autonomous",
    declarations: [],
    pipelines: [],
    commands: [
      {
        name: "business.decision.create",
        description:
          "Record a serializable operator decision window (RFC-0045). The blocking state of any orchestration task referencing the record is recoverable from committed files alone.",
        scope: "workspace",
        mutatesState: true,
        idempotency: "not-idempotent",
        idempotencyNote: "records are append-only — a duplicate id refuses",
        // Writes land in the consumer-declared business.decisionsDir (default
        // system/decisions) — the static surface names the default; the
        // coverage note carries the configurability.
        writes: ["system/decisions/**"],
        generates: [],
        coverage: "operator",
        coverageNote: "operator decision recording — writes follow the consumer-declared business.decisionsDir (default system/decisions)",
        reads: ["forge.yaml"],
        cacheable: false,
        flags: {
          id: { kind: "string", required: true, description: "Decision id (D-NNNN)." },
          question: { kind: "string", required: true, description: "The decision question." },
          option: { kind: "string[]", required: true, description: "Option as <label>:<consequence>; repeatable." },
          "resolution-path": { kind: "string", description: "Resolution path vocabulary (default operator)." },
        },
        execute: runBusinessDecisionCreate,
      },
      {
        name: "business.decision.resolve",
        description:
          "Write the operator's resolution into a decision record (RFC-0045). The choice must be one of the declared options.",
        scope: "workspace",
        mutatesState: true,
        idempotency: "not-idempotent",
        idempotencyNote: "resolution rewrites the record file",
        writes: ["system/decisions/**"],
        generates: [],
        coverage: "operator",
        coverageNote: "operator decision resolution — writes follow the consumer-declared business.decisionsDir (default system/decisions)",
        reads: ["forge.yaml", "system/decisions/**"],
        cacheable: false,
        flags: {
          id: { kind: "string", required: true, description: "Decision id (D-NNNN)." },
          choice: { kind: "string", required: true, description: "The chosen option label." },
          by: { kind: "string", required: true, description: "The decider." },
          rationale: { kind: "string", description: "Optional rationale." },
        },
        execute: runBusinessDecisionResolve,
      },
      {
        name: "business.decision.list",
        description:
          "List decision records and their pending/resolved blocking state (RFC-0045) — recovered from committed files alone.",
        scope: "workspace",
        mutatesState: false,
        idempotency: "rerun-safe",
        writes: [],
        generates: [],
        coverage: "operator",
        coverageNote: "operator decision recovery — reads follow the consumer-declared business.decisionsDir (default system/decisions)",
        reads: ["forge.yaml", "system/decisions/**"],
        cacheable: false,
        flags: {},
        execute: runBusinessDecisionList,
      },
      {
        name: "business.validate",
        description:
          "Direct-mode root artifact gate (RFC-0045). When exportsDir is declared, evaluates closed-world export-line topology and aggregates its diagnostics; executes the validation surfaces declared in business.validation.surfaces and aggregates them into one verdict; fails closed when no surfaces are declared or a declared surface cannot execute.",
        scope: "workspace",
        // Honest capability: the gate itself writes nothing through io, but it
        // executes consumer-declared shell surfaces with full consumer
        // authority — those can mutate anything, so read-only is a lie.
        mutatesState: true,
        idempotency: "rerun-safe",
        idempotencyNote: "validation surfaces are re-executable consumer commands; the gate itself is stateless",
        writes: [],
        generates: [],
        coverage: "operator",
        coverageNote: "direct-mode root validation gate — declared surfaces execute with full consumer authority (npm-scripts trust model)",
        reads: [
          "forge.yaml",
          "system/**",
          "products/**/pnpm-workspace.yaml",
          "products/**/extract.config.yaml",
          "products/**/package.json",
          "exports/**",
        ],
        cacheable: false,
        flags: {},
        execute: runBusinessValidate,
      },
      {
        name: "project.create",
        description:
          "Create a standalone Forge project in-place (RFC-0043). The standalone result hosts its own npm Forge runtime and uses session mode.",
        scope: "workspace",
        mutatesState: true,
        idempotency: "not-idempotent",
        idempotencyNote: "creation writes a new project manifest and refuses non-empty targets",
        writes: ["**"],
        generates: [],
        coverage: "operator",
        coverageNote: "standalone lightweight project creation",
        reads: ["forge.yaml"],
        cacheable: false,
        flags: {
          profile: profileFlag,
          flow: { kind: "boolean", description: "Adopt the fixed branch flow after creation." },
          "dry-run": dryRunFlag,
        },
        execute: runProjectCreate,
      },
      {
        name: "business.create",
        description:
          "Create an in-place business control plane plus its first managed product (RFC-0043). The root is direct-mode; the product is session-mode and has no product-local Forge runtime.",
        scope: "workspace",
        mutatesState: true,
        idempotency: "not-idempotent",
        idempotencyNote: "creation writes a new control plane and product roster",
        writes: ["**"],
        generates: [],
        coverage: "operator",
        coverageNote: "business control-plane creation",
        reads: ["forge.yaml"],
        cacheable: false,
        flags: {
          "first-product": { kind: "string", required: true, description: "Managed product id (kebab-case)." },
          profile: profileFlag,
          "dry-run": dryRunFlag,
        },
        execute: runBusinessCreate,
      },
      {
        name: "business.project.create",
        description:
          "Create a managed product under products/ in the current business control plane (RFC-0043).",
        scope: "workspace",
        mutatesState: true,
        idempotency: "not-idempotent",
        idempotencyNote: "creation registers a new product id",
        writes: jsonLikeWrites,
        generates: [],
        coverage: "operator",
        coverageNote: "managed product creation",
        reads: ["forge.yaml", "system/products.yaml"],
        cacheable: false,
        flags: {
          id: { kind: "string", required: true, description: "Managed product id (kebab-case)." },
          profile: profileFlag,
          "dry-run": dryRunFlag,
        },
        execute: runBusinessProjectCreate,
      },
      {
        name: "business.project.adopt",
        description:
          "Move a clean standalone git project into products/ and convert it to managed mode (RFC-0043). Refuses active Forge autosessions, linked worktrees, and unresolved dirty state before moving files.",
        scope: "workspace",
        mutatesState: true,
        idempotency: "not-idempotent",
        idempotencyNote: "adoption physically moves the source repository",
        writes: jsonLikeWrites,
        generates: [],
        coverage: "operator",
        coverageNote: "future-business adoption lifecycle",
        reads: ["forge.yaml", "system/products.yaml", "<source>/.git/**"],
        cacheable: false,
        flags: {
          id: { kind: "string", required: true, description: "Managed product id (kebab-case)." },
          from: { kind: "string", required: true, description: "Path to the standalone project to move into products/." },
          "dry-run": dryRunFlag,
        },
        execute: runBusinessProjectAdopt,
      },
      {
        name: "business.project.extract",
        description:
          "Move a managed product out of products/, unregister it, and restore standalone runtime metadata/instructions (RFC-0043).",
        scope: "workspace",
        mutatesState: true,
        idempotency: "not-idempotent",
        idempotencyNote: "extraction physically moves the product repository",
        writes: jsonLikeWrites,
        generates: [],
        coverage: "operator",
        coverageNote: "managed product extraction lifecycle",
        reads: ["forge.yaml", "system/products.yaml", "products/**"],
        cacheable: false,
        flags: {
          id: { kind: "string", required: true, description: "Managed product id (kebab-case)." },
          to: { kind: "string", required: true, description: "Target path outside the business root." },
          "dry-run": dryRunFlag,
        },
        execute: runBusinessProjectExtract,
      },
    ],
  };
}
