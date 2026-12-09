/*
<MODULE_CONTRACT>
<purpose>RFC-0043 command-topology tests — first-party command coverage, require-product declarations, fail-closed authority-root admission, and machine-readable registry export metadata.</purpose>
<non-goals>
  <item>No operator approval policy — topology admission is not mutation review.</item>
</non-goals>
</MODULE_CONTRACT>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadForgeCommandModules } from "../command-modules.ts";
import {
  CONTROL_PLANE_COMMAND_TOPOLOGY,
  resolveCommandTopology,
} from "../business/command-topology.ts";
import {
  admitControlPlaneCommand,
  controlPlaneEnforcementActive,
} from "../business/dispatch.ts";
import type { ForgeCommandDefinition } from "../types.ts";
import { buildRegistryExport } from "../../os/core/handlers/command-registry-export.ts";
import { writeMinimalBusiness } from "./helpers/business-test.ts";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(tmpdir(), "business-command-topology-test-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

function commandStub(name: string): ForgeCommandDefinition {
  return {
    name,
    description: "fixture",
    scope: "workspace",
    execute: () => ({ exitCode: 0 }),
  };
}

test("every registered core command has an explicit business topology classification", async () => {
  const modules = await loadForgeCommandModules();
  const names = modules.flatMap((module) => module.commands.map((command) => command.name));
  expect(names.length).toBeGreaterThan(150);
  const missing = names.filter((name) => CONTROL_PLANE_COMMAND_TOPOLOGY[name] === undefined);
  expect(missing).toEqual([]);
});

test("require-product classifications are backed by a declared product flag", async () => {
  const modules = await loadForgeCommandModules();
  const commands = new Map(modules.flatMap((module) => module.commands.map((command) => [command.name, command])));
  const targeted = Object.entries(CONTROL_PLANE_COMMAND_TOPOLOGY)
    .filter(
      ([, topology]) =>
        topology.controlPlane === "require-product" && topology.productTargeting === "command",
    )
    .map(([name]) => name);
  expect(targeted.sort()).toEqual([
    "flow.check",
    "flow.discard",
    "flow.open",
    "flow.peers",
    "flow.status",
    "flow.swept.gc",
    "flow.swept.list",
    "flow.version",
    "forge.assets.check",
    "forge.assets.list",
    "forge.build",
    "forge.dev",
    "forge.validate",
  ]);
  for (const name of targeted) {
    expect(commands.get(name)?.flags?.["product"], name).toBeDefined();
  }
});

test("authority-root admission allows reviewed root commands and refuses unsafe or unknown commands", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  expect(controlPlaneEnforcementActive(tempDir)).toBe(true);

  expect(admitControlPlaneCommand(commandStub("forge.doctor"), {}, tempDir).admitted).toBe(true);

  const missingProduct = admitControlPlaneCommand(commandStub("flow.open"), {}, tempDir);
  expect(missingProduct.admitted).toBe(false);
  expect(missingProduct.ruleId).toBe("BIZ-DISPATCH-01");

  expect(
    admitControlPlaneCommand(commandStub("flow.open"), { product: "alpha" }, tempDir).admitted,
  ).toBe(true);

  const denied = admitControlPlaneCommand(commandStub("compass.inventory"), {}, tempDir);
  expect(denied.admitted).toBe(false);
  expect(denied.ruleId).toBe("BIZ-DISPATCH-02");

  const unknown = admitControlPlaneCommand(commandStub("correctness.gate"), {}, tempDir);
  expect(unknown.admitted).toBe(false);
  expect(unknown.ruleId).toBe("BIZ-DISPATCH-03");
});

test("managed product checkouts and governed session worktrees are outside root dispatch enforcement", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  const sessionRoot = path.join(tempDir, "products", "alpha@auto-session-test");
  await mkdir(sessionRoot, { recursive: true });
  expect(controlPlaneEnforcementActive(productRoot)).toBe(false);
  expect(controlPlaneEnforcementActive(sessionRoot)).toBe(false);
  expect(admitControlPlaneCommand(commandStub("compass.inventory"), {}, productRoot).enforced).toBe(false);
});

test("command registry export surfaces effective topology and command-local declarations win", () => {
  const exported = buildRegistryExport([
    {
      name: "compass.inventory",
      description: "fixture",
      scope: "workspace",
      provider: "workspace",
    },
    {
      name: "plug.custom",
      description: "fixture",
      scope: "workspace",
      provider: "workspace",
      plugin: "plug",
      topology: { controlPlane: "allow" },
    },
  ]);
  const compass = exported.commands.find((command) => command.name === "compass.inventory");
  const custom = exported.commands.find((command) => command.name === "plug.custom");
  expect(compass?.topology?.controlPlane).toBe("deny");
  expect(custom?.topology?.controlPlane).toBe("allow");
  expect(resolveCommandTopology("absent.command").controlPlane).toBe("unknown");
});

test("uncertain discovery activates enforcement fail-closed even with no proven root (round-4 systemic)", async () => {
  // Non-mapping forge.yaml — malformed in both discovery implementations.
  await writeFile(path.join(tempDir, "forge.yaml"), "- a\n- sequence\n", "utf8");
  const nested = path.join(tempDir, "deep");
  await mkdir(nested, { recursive: true });
  expect(controlPlaneEnforcementActive(nested)).toBe(true);
  // Unreviewed topology refuses — admission never proceeds unenforced.
  const unknown = admitControlPlaneCommand(commandStub("correctness.gate"), {}, nested);
  expect(unknown.admitted).toBe(false);
  expect(unknown.ruleId).toBe("BIZ-DISPATCH-03");
  const denied = admitControlPlaneCommand(commandStub("compass.inventory"), {}, nested);
  expect(denied.admitted).toBe(false);
  // Reviewed allow-topology commands still admit — enforcement, not paralysis.
  expect(admitControlPlaneCommand(commandStub("forge.doctor"), {}, nested).admitted).toBe(true);
});

test("genuinely standalone workspaces stay unenforced (no false positives)", async () => {
  await writeFile(path.join(tempDir, "forge.yaml"), "schema: forge/config@1\nproject:\n  name: plain\n", "utf8");
  expect(controlPlaneEnforcementActive(tempDir)).toBe(false);
});
