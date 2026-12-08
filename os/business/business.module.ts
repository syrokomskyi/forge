/*
<MODULE_CONTRACT>
<purpose>Register RFC-0043 business control-plane lifecycle commands: project.create, business.create, business.project.create/adopt/extract.</purpose>
<non-goals>
  <item>No handler logic here — implementations live in src/business/lifecycle.ts.</item>
  <item>No Warpgogol-specific migration command.</item>
</non-goals>
</MODULE_CONTRACT>
*/

import type { ForgeModule } from "../../src/forge-module.ts";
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
