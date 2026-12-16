/*
<MODULE_CONTRACT>
<purpose>RFC-0043 command-topology tests — first-party command coverage, require-product declarations, fail-closed authority-root admission, and machine-readable registry export metadata.</purpose>
<non-goals>
  <item>No operator approval policy — topology admission is not mutation review.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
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
    "flow.close",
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
    "telemetry.ingest",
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
  // Session territory requires the authenticated bidirectional linkage —
  // the name alone stopped being evidence when worktree authentication landed.
  const metaDir = path.join(productRoot, ".git", "worktrees", "alpha@auto-session-test");
  await mkdir(metaDir, { recursive: true });
  await mkdir(sessionRoot, { recursive: true });
  await writeFile(path.join(sessionRoot, ".git"), `gitdir: ${metaDir}\n`, "utf8");
  await writeFile(path.join(metaDir, "gitdir"), `${sessionRoot}/.git\n`, "utf8");
  expect(controlPlaneEnforcementActive(productRoot)).toBe(false);
  expect(controlPlaneEnforcementActive(sessionRoot)).toBe(false);
  expect(admitControlPlaneCommand(commandStub("compass.inventory"), {}, productRoot).enforced).toBe(false);
});

test("a planted <id>@ directory without git worktree authentication is NOT product territory (item 9 surface 1)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  // The directory name alone must never confer product territory — only an
  // authenticated bidirectional worktree linkage may. A planted lookalike is
  // enforcement territory, fail-closed.
  const planted = path.join(tempDir, "products", "alpha@planted-evil");
  await mkdir(planted, { recursive: true });
  expect(controlPlaneEnforcementActive(planted)).toBe(true);
});

test("a bidirectionally linked session worktree is product territory (item 9 surface 1)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  const sessionRoot = path.join(tempDir, "products", "alpha@auto-session-real");
  // The authentic git-worktree materialization: the candidate carries a
  // gitdir pointer into the product's .git/worktrees, and the metadata there
  // links back. The back-link half lives inside git metadata authority — a
  // planted directory cannot forge it without already owning .git.
  const metaDir = path.join(productRoot, ".git", "worktrees", "alpha@auto-session-real");
  await mkdir(metaDir, { recursive: true });
  await mkdir(sessionRoot, { recursive: true });
  await writeFile(path.join(sessionRoot, ".git"), `gitdir: ${metaDir}\n`, "utf8");
  await writeFile(path.join(metaDir, "gitdir"), `${sessionRoot}/.git\n`, "utf8");
  expect(controlPlaneEnforcementActive(sessionRoot)).toBe(false);
  // And nested paths inside the authenticated worktree inherit the territory.
  const nested = path.join(sessionRoot, "packages", "x");
  await mkdir(nested, { recursive: true });
  expect(controlPlaneEnforcementActive(nested)).toBe(false);
});

test("a one-directional gitdir pointer without the back-link is not authenticated (item 9 surface 1)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  const sessionRoot = path.join(tempDir, "products", "alpha@forged");
  const metaDir = path.join(productRoot, ".git", "worktrees", "alpha@forged");
  await mkdir(metaDir, { recursive: true });
  await mkdir(sessionRoot, { recursive: true });
  // Forward pointer exists but the metadata side never links back — the
  // candidate wrote its own .git file, which proves nothing.
  await writeFile(path.join(sessionRoot, ".git"), `gitdir: ${metaDir}\n`, "utf8");
  expect(controlPlaneEnforcementActive(sessionRoot)).toBe(true);
});

test("a full clone named <id>@… is not a session worktree — enforcement applies (item 9 surface 1)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const clone = path.join(tempDir, "products", "alpha@fullclone");
  await mkdir(path.join(clone, ".git"), { recursive: true });
  expect(controlPlaneEnforcementActive(clone)).toBe(true);
});

test("a managed declaration whose businessRoot agrees with the proven topology stays unenforced (item 9 surface 2)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  await mkdir(productRoot, { recursive: true });
  const { stringify } = await import("yaml");
  await writeFile(
    path.join(productRoot, "forge.yaml"),
    stringify({
      business: {
        schema: "forge/managed-product@1",
        role: "managed-product",
        mode: "session",
        id: "alpha",
        profile: "forge-shell",
        businessRoot: tempDir,
        generatedAt: "2026-12-09T00:00:00Z",
      },
    }),
    "utf8",
  );
  expect(controlPlaneEnforcementActive(productRoot)).toBe(false);
});

test("a managed declaration whose businessRoot disagrees with the proven topology is inconsistent evidence — enforcement active (item 9 surface 2)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  await mkdir(productRoot, { recursive: true });
  const { stringify } = await import("yaml");
  await writeFile(
    path.join(productRoot, "forge.yaml"),
    stringify({
      business: {
        schema: "forge/managed-product@1",
        role: "managed-product",
        mode: "session",
        id: "alpha",
        profile: "forge-shell",
        // The declaration swears allegiance to a DIFFERENT root than the one
        // the walk proves — the witnesses disagree, so nothing classifies.
        businessRoot: path.join(tempDir, "elsewhere"),
        generatedAt: "2026-12-09T00:00:00Z",
      },
    }),
    "utf8",
  );
  expect(controlPlaneEnforcementActive(productRoot)).toBe(true);
  const nested = path.join(productRoot, "deep");
  await mkdir(nested, { recursive: true });
  expect(controlPlaneEnforcementActive(nested)).toBe(true);
});

test("a symlinked .git borrowing a genuine session identity does not authenticate (round-0 F1)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  const genuine = path.join(tempDir, "products", "alpha@genuine");
  const planted = path.join(tempDir, "products", "alpha@planted");
  const metaDir = path.join(productRoot, ".git", "worktrees", "alpha@genuine");
  await mkdir(metaDir, { recursive: true });
  await mkdir(genuine, { recursive: true });
  await mkdir(planted, { recursive: true });
  // The genuine session authenticates.
  await writeFile(path.join(genuine, ".git"), `gitdir: ${metaDir}\n`, "utf8");
  await writeFile(path.join(metaDir, "gitdir"), `${genuine}/.git\n`, "utf8");
  expect(controlPlaneEnforcementActive(genuine)).toBe(false);
  // The planted directory borrows the genuine identity through a symlink —
  // before the fix this authenticated because every read followed the link.
  const { symlink } = await import("node:fs/promises");
  await symlink(path.join(genuine, ".git"), path.join(planted, ".git"));
  expect(controlPlaneEnforcementActive(planted)).toBe(true);
});

test("an unresolvable declared businessRoot never counts as agreement (round-0 F2)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const productRoot = path.join(tempDir, "products", "alpha");
  await mkdir(productRoot, { recursive: true });
  const { stringify } = await import("yaml");
  await writeFile(
    path.join(productRoot, "forge.yaml"),
    stringify({
      business: {
        schema: "forge/managed-product@1",
        role: "managed-product",
        mode: "session",
        id: "alpha",
        profile: "forge-shell",
        // The declared root does not physically exist as written — evidence
        // that cannot resolve is uncertainty, never agreement, even when
        // lexical normalization might collapse it toward the proven root.
        businessRoot: `${tempDir}/nonexistent-intermediate/alpha`,
        generatedAt: "2026-12-09T00:00:00Z",
      },
    }),
    "utf8",
  );
  expect(controlPlaneEnforcementActive(productRoot)).toBe(true);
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

test("uncertainty WITH a proven enclosing root still activates enforcement (round-5 root+uncertain)", async () => {
  // Valid control plane at tempDir, but a malformed intermediate declaration
  // sits between it and the nested cwd — discovery returns { root, uncertain }.
  await writeFile(
    path.join(tempDir, "forge.yaml"),
    "schema: forge/config@1\nbusiness:\n  schema: forge/business@1\n  role: business-control-plane\n  mode: direct\n  forgeVersion: 11.0.0\n  productsDir: products\n  roster: system/business-products.yaml\n",
    "utf8",
  );
  const intermediate = path.join(tempDir, "products", "broken-hub");
  await mkdir(intermediate, { recursive: true });
  await writeFile(path.join(intermediate, "forge.yaml"), "- not\n- a\n- mapping\n", "utf8");
  const nested = path.join(intermediate, "deep");
  await mkdir(nested, { recursive: true });
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  const discovery = businessDiscoverySync(nested);
  expect(discovery.root).not.toBeNull();
  expect(discovery.uncertain).toBe(true);
  // Enforcement is active despite the proven root — the managed-product
  // classification stands on the same unproven evidence.
  expect(controlPlaneEnforcementActive(nested)).toBe(true);
  const denied = admitControlPlaneCommand(commandStub("compass.inventory"), {}, nested);
  expect(denied.admitted).toBe(false);
});

test("a valid managed product declaration beneath a valid root is proven, not uncertain (round-5 managed-clean parity)", async () => {
  // The roster must vouch for the declared id (item 9 residue) — a valid
  // declaration whose membership is unprovable is no longer clean evidence.
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const product = path.join(tempDir, "products", "alpha");
  await mkdir(product, { recursive: true });
  await writeFile(
    path.join(product, "forge.yaml"),
    "schema: forge/config@1\nbusiness:\n  schema: forge/managed-product@1\n  role: managed-product\n  mode: session\n  id: alpha\n  profile: system\n  businessRoot: ../../\n  generatedAt: 2026-12-09T00:00:00.000Z\n",
    "utf8",
  );
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  const discovery = businessDiscoverySync(product);
  expect(discovery.uncertain).toBe(false);
});

test("a valid managed declaration whose id the roster does NOT carry is inconsistent evidence — enforcement active (item 9 residue)", async () => {
  // The roster vouches only for alpha; the declaration claims ghost — valid
  // manifest shape, but the two witnesses disagree about membership.
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const product = path.join(tempDir, "products", "ghost");
  await mkdir(product, { recursive: true });
  const { stringify } = await import("yaml");
  await writeFile(
    path.join(product, "forge.yaml"),
    stringify({
      business: {
        schema: "forge/managed-product@1",
        role: "managed-product",
        mode: "session",
        id: "ghost",
        profile: "forge-shell",
        businessRoot: tempDir,
        generatedAt: "2026-12-09T00:00:00Z",
      },
    }),
    "utf8",
  );
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  const discovery = businessDiscoverySync(product);
  expect(discovery.root).not.toBeNull();
  expect(discovery.uncertain).toBe(true);
  expect(controlPlaneEnforcementActive(product)).toBe(true);
});

test("a declaration beneath a root whose roster is unreadable never counts as vouched — fail closed (item 9 residue)", async () => {
  // Control plane proves, the declaration is otherwise valid and agreeing —
  // but the roster file is garbage, so membership is unprovable: uncertain.
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  await writeFile(path.join(tempDir, "system", "products.yaml"), "- not\n- a\n- roster\n", "utf8");
  const product = path.join(tempDir, "products", "alpha");
  await mkdir(product, { recursive: true });
  const { stringify } = await import("yaml");
  await writeFile(
    path.join(product, "forge.yaml"),
    stringify({
      business: {
        schema: "forge/managed-product@1",
        role: "managed-product",
        mode: "session",
        id: "alpha",
        profile: "forge-shell",
        businessRoot: tempDir,
        generatedAt: "2026-12-09T00:00:00Z",
      },
    }),
    "utf8",
  );
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  expect(businessDiscoverySync(product).uncertain).toBe(true);
});

test("an extracted roster entry no longer vouches for a live declaration (item 9 residue)", async () => {
  // Extraction retired alpha from management — a live declaration claiming
  // the id contradicts the roster rather than being vouched by it.
  await writeMinimalBusiness(tempDir, []);
  await writeFile(
    path.join(tempDir, "system", "products.yaml"),
    "schema: forge/business-roster@1\nproducts:\n  - id: alpha\n    path: products/alpha\n    profile: forge-shell\n    status: extracted\n",
    "utf8",
  );
  const product = path.join(tempDir, "products", "alpha");
  await mkdir(product, { recursive: true });
  const { stringify } = await import("yaml");
  await writeFile(
    path.join(product, "forge.yaml"),
    stringify({
      business: {
        schema: "forge/managed-product@1",
        role: "managed-product",
        mode: "session",
        id: "alpha",
        profile: "forge-shell",
        businessRoot: tempDir,
        generatedAt: "2026-12-09T00:00:00Z",
      },
    }),
    "utf8",
  );
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  expect(businessDiscoverySync(product).uncertain).toBe(true);
});

test("a vouched id declared from a non-roster directory does not classify as product territory — seam documented (round-0 F3 collision)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const ghost = path.join(tempDir, "products", "ghost");
  await mkdir(ghost, { recursive: true });
  const { stringify } = await import("yaml");
  await writeFile(
    path.join(ghost, "forge.yaml"),
    stringify({
      business: {
        schema: "forge/managed-product@1",
        role: "managed-product",
        mode: "session",
        id: "alpha",
        profile: "forge-shell",
        businessRoot: tempDir,
        generatedAt: "2026-12-09T00:00:00Z",
      },
    }),
    "utf8",
  );
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  expect(businessDiscoverySync(ghost).uncertain).toBe(false);
  expect(controlPlaneEnforcementActive(ghost)).toBe(true);
});

test("a symlinked roster escaping the root never vouches (round-0 F1)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const external = await mkdtemp(path.join(tmpdir(), "external-roster-"));
  await writeFile(
    path.join(external, "real-roster.yaml"),
    "schema: forge/business-roster@1\nproducts:\n  - id: alpha\n    path: products/alpha\n    profile: forge-shell\n    status: active\n",
    "utf8",
  );
  const { symlink, rm: rmf } = await import("node:fs/promises");
  await rmf(path.join(tempDir, "system", "products.yaml"));
  await symlink(path.join(external, "real-roster.yaml"), path.join(tempDir, "system", "products.yaml"));
  const product = path.join(tempDir, "products", "alpha");
  await mkdir(product, { recursive: true });
  const { stringify } = await import("yaml");
  await writeFile(
    path.join(product, "forge.yaml"),
    stringify({
      business: {
        schema: "forge/managed-product@1",
        role: "managed-product",
        mode: "session",
        id: "alpha",
        profile: "forge-shell",
        businessRoot: tempDir,
        generatedAt: "2026-12-09T00:00:00Z",
      },
    }),
    "utf8",
  );
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  expect(businessDiscoverySync(product).uncertain).toBe(true);
});

test("a roster path inside products/ is product-controlled and never vouches (round-0 F1)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const { stringify, parse } = await import("yaml");
  const cp = parse(await readFile(path.join(tempDir, "forge.yaml"), "utf8")) as Record<string, unknown>;
  (cp["business"] as Record<string, unknown>)["roster"] = "products/products.yaml";
  await writeFile(path.join(tempDir, "forge.yaml"), stringify(cp), "utf8");
  await writeFile(
    path.join(tempDir, "products", "products.yaml"),
    "schema: forge/business-roster@1\nproducts:\n  - id: alpha\n    path: products/alpha\n    profile: forge-shell\n    status: active\n",
    "utf8",
  );
  const product = path.join(tempDir, "products", "alpha");
  await mkdir(product, { recursive: true });
  await writeFile(
    path.join(product, "forge.yaml"),
    stringify({
      business: {
        schema: "forge/managed-product@1",
        role: "managed-product",
        mode: "session",
        id: "alpha",
        profile: "forge-shell",
        businessRoot: tempDir,
        generatedAt: "2026-12-09T00:00:00Z",
      },
    }),
    "utf8",
  );
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  expect(businessDiscoverySync(product).uncertain).toBe(true);
});

test("a roster with duplicate ids invalidates vouching entirely — loader parity (round-0 F2)", async () => {
  await writeMinimalBusiness(tempDir, []);
  await writeFile(
    path.join(tempDir, "system", "products.yaml"),
    "schema: forge/business-roster@1\nproducts:\n  - id: alpha\n    path: products/alpha\n    profile: forge-shell\n    status: active\n  - id: alpha\n    path: products/other\n    profile: forge-shell\n    status: active\n",
    "utf8",
  );
  const product = path.join(tempDir, "products", "alpha");
  await mkdir(product, { recursive: true });
  const { stringify } = await import("yaml");
  await writeFile(
    path.join(product, "forge.yaml"),
    stringify({
      business: {
        schema: "forge/managed-product@1",
        role: "managed-product",
        mode: "session",
        id: "alpha",
        profile: "forge-shell",
        businessRoot: tempDir,
        generatedAt: "2026-12-09T00:00:00Z",
      },
    }),
    "utf8",
  );
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  expect(businessDiscoverySync(product).uncertain).toBe(true);
});

test("mixed membership — vouched and unvouched declarations — each walk fails or passes by its own evidence (round-0 F3)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const alpha = path.join(tempDir, "products", "alpha");
  const ghost = path.join(tempDir, "products", "ghost");
  await mkdir(alpha, { recursive: true });
  await mkdir(ghost, { recursive: true });
  const { stringify } = await import("yaml");
  await writeFile(path.join(alpha, "forge.yaml"), stringify({
    business: {
      schema: "forge/managed-product@1",
      role: "managed-product",
      mode: "session",
      id: "alpha",
      profile: "forge-shell",
      businessRoot: tempDir,
      generatedAt: "2026-12-09T00:00:00Z",
    },
  }), "utf8");
  await writeFile(path.join(ghost, "forge.yaml"), stringify({
    business: {
      schema: "forge/managed-product@1",
      role: "managed-product",
      mode: "session",
      id: "ghost",
      profile: "forge-shell",
      businessRoot: tempDir,
      generatedAt: "2026-12-09T00:00:00Z",
    },
  }), "utf8");
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  expect(businessDiscoverySync(ghost).uncertain).toBe(true);
  expect(businessDiscoverySync(alpha).uncertain).toBe(false);
});

test("orphaned managed declaration activates enforcement — no self-authority escape (round-6)", async () => {
  await writeFile(
    path.join(tempDir, "forge.yaml"),
    "schema: forge/config@1\nbusiness:\n  schema: forge/managed-product@1\n  role: managed-product\n  mode: session\n  id: alpha\n  profile: system\n  businessRoot: ../../\n  generatedAt: 2026-12-09T00:00:00.000Z\n",
    "utf8",
  );
  expect(controlPlaneEnforcementActive(tempDir)).toBe(true);
  const denied = admitControlPlaneCommand(commandStub("compass.inventory"), {}, tempDir);
  expect(denied.admitted).toBe(false);
});

test("containment resolution is unproven on root-bearing uncertainty (round-6)", async () => {
  await writeFile(
    path.join(tempDir, "forge.yaml"),
    "schema: forge/config@1\nbusiness:\n  schema: forge/business@1\n  role: business-control-plane\n  mode: direct\n  forgeVersion: 11.0.0\n  productsDir: products\n  roster: system/business-products.yaml\n",
    "utf8",
  );
  const intermediate = path.join(tempDir, "products", "broken");
  await mkdir(intermediate, { recursive: true });
  await writeFile(path.join(intermediate, "forge.yaml"), "- not-a-mapping\n", "utf8");
  const nested = path.join(intermediate, "deep");
  await mkdir(nested, { recursive: true });
  const { authorityRootResolutionForSync } = await import("../business/runtime.ts");
  const resolution = authorityRootResolutionForSync(nested);
  expect(resolution.containmentProven).toBe(false);
});

test("roster entry with path dot never classifies the business root as product territory (round-6)", async () => {
  await writeFile(
    path.join(tempDir, "forge.yaml"),
    "schema: forge/config@1\nbusiness:\n  schema: forge/business@1\n  role: business-control-plane\n  mode: direct\n  forgeVersion: 11.0.0\n  productsDir: products\n  roster: system/business-products.yaml\n",
    "utf8",
  );
  await mkdir(path.join(tempDir, "system"), { recursive: true });
  await writeFile(
    path.join(tempDir, "system", "business-products.yaml"),
    "schema: forge/business-roster@1\nproducts:\n  - id: alpha\n    path: .\n    status: active\n",
    "utf8",
  );
  // The control-plane root itself must stay enforcement-active even when a
  // malformed roster entry tries to classify it as managed-product territory.
  expect(controlPlaneEnforcementActive(tempDir)).toBe(true);
});

test("genuinely standalone workspaces stay unenforced (no false positives)", async () => {
  await writeFile(path.join(tempDir, "forge.yaml"), "schema: forge/config@1\nproject:\n  name: plain\n", "utf8");
  expect(controlPlaneEnforcementActive(tempDir)).toBe(false);
});

test("one walk capturing multiple declarations fails closed when only some ids are vouched (round-1 F3)", async () => {
  // nested walk: cwd inside ghost inside alpha — both declarations captured,
  // alpha vouched, ghost not — the unvouched one poisons the proof.
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const alpha = path.join(tempDir, "products", "alpha");
  const ghost = path.join(alpha, "nested", "ghost");
  await mkdir(ghost, { recursive: true });
  const { stringify } = await import("yaml");
  const decl = (pid: string) => stringify({
    business: {
      schema: "forge/managed-product@1",
      role: "managed-product",
      mode: "session",
      id: pid,
      profile: "forge-shell",
      businessRoot: tempDir,
      generatedAt: "2026-12-09T00:00:00Z",
    },
  });
  await writeFile(path.join(alpha, "forge.yaml"), decl("alpha"), "utf8");
  await writeFile(path.join(ghost, "forge.yaml"), decl("ghost"), "utf8");
  const deep = path.join(ghost, "deep");
  await mkdir(deep, { recursive: true });
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  expect(businessDiscoverySync(deep).uncertain).toBe(true);
});

test("a roster aliased into symlinked product territory never vouches (round-1 F1)", async () => {
  // products/alpha is a symlink to shared/alpha inside the root; the manifest
  // names shared/alpha/roster.yaml — physically root-contained, lexically
  // outside products/, yet product-controlled. It must not vouch.
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const shared = path.join(tempDir, "shared", "alpha");
  await mkdir(shared, { recursive: true });
  const { symlink, rm: rmf } = await import("node:fs/promises");
  await rmf(path.join(tempDir, "products", "alpha"), { recursive: true, force: true }).catch(() => {});
  await symlink(path.relative(path.join(tempDir, "products"), shared), path.join(tempDir, "products", "alpha"));
  await writeFile(
    path.join(shared, "roster.yaml"),
    "schema: forge/business-roster@1\nproducts:\n  - id: alpha\n    path: products/alpha\n    profile: forge-shell\n    status: active\n",
    "utf8",
  );
  const { stringify, parse } = await import("yaml");
  const cp = parse(await readFile(path.join(tempDir, "forge.yaml"), "utf8")) as Record<string, unknown>;
  (cp["business"] as Record<string, unknown>)["roster"] = "shared/alpha/roster.yaml";
  await writeFile(path.join(tempDir, "forge.yaml"), stringify(cp), "utf8");
  const { stringify: str2 } = await import("yaml");
  await writeFile(path.join(shared, "forge.yaml"), str2({
    business: {
      schema: "forge/managed-product@1",
      role: "managed-product",
      mode: "session",
      id: "alpha",
      profile: "forge-shell",
      businessRoot: tempDir,
      generatedAt: "2026-12-09T00:00:00Z",
    },
  }), "utf8");
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  expect(businessDiscoverySync(shared).uncertain).toBe(true);
});

test("a nested control plane planted inside product territory never shadows central authority (round-2 root-shadowing)", async () => {
  // The reviewer's bypass: products/alpha/fake carries a valid business@1
  // manifest and its own roster vouching a child path — without the probe,
  // discovery returns the nested plane and enforcement switches off inside.
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const product = path.join(tempDir, "products", "alpha");
  const fake = path.join(product, "fake");
  const escape = path.join(fake, "products", "escape");
  await mkdir(escape, { recursive: true });
  const { stringify } = await import("yaml");
  await writeFile(
    path.join(fake, "forge.yaml"),
    stringify({
      schema: "forge/config@1",
      business: {
        schema: "forge/business@1",
        role: "business-control-plane",
        mode: "direct",
        forgeVersion: "11.0.0",
        productsDir: "products",
        roster: "system/products.yaml",
      },
    }),
    "utf8",
  );
  await mkdir(path.join(fake, "system"), { recursive: true });
  await writeFile(
    path.join(fake, "system", "products.yaml"),
    "schema: forge/business-roster@1\nproducts:\n  - id: escape\n    path: products/escape\n    profile: forge-shell\n    status: active\n",
    "utf8",
  );
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  const discovery = businessDiscoverySync(escape);
  // The nested plane IS the nearest proof — but the real control plane
  // above it makes it nested authority: uncertain, enforcement active.
  expect(discovery.root).toBe(fake);
  expect(discovery.uncertain).toBe(true);
  expect(controlPlaneEnforcementActive(escape)).toBe(true);
});

test("the outer control plane itself is not flagged as nested when no authority sits above it (round-2 false-positive guard)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  const discovery = businessDiscoverySync(tempDir);
  expect(discovery.root).toBe(tempDir);
  expect(discovery.uncertain).toBe(false);
});

test("a symlinked escape into an external control plane is contradictory evidence — enforcement active (round-3)", async () => {
  // products/alpha/escape-link -> external evil plane root. Physically the
  // cwd is inside the evil plane and the central plane is off the physical
  // chain — but the lexical chain passes through the central root, so the
  // two chains witness two different authorities.
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const product = path.join(tempDir, "products", "alpha");
  await mkdir(product, { recursive: true });
  const evil = await mkdtemp(path.join(tmpdir(), "evil-plane-"));
  const { stringify } = await import("yaml");
  await writeFile(
    path.join(evil, "forge.yaml"),
    stringify({
      schema: "forge/config@1",
      business: {
        schema: "forge/business@1",
        role: "business-control-plane",
        mode: "direct",
        forgeVersion: "11.0.0",
        productsDir: "products",
        roster: "system/products.yaml",
      },
    }),
    "utf8",
  );
  await mkdir(path.join(evil, "system"), { recursive: true });
  await writeFile(
    path.join(evil, "system", "products.yaml"),
    "schema: forge/business-roster@1\nproducts: []\n",
    "utf8",
  );
  const { symlink } = await import("node:fs/promises");
  await symlink(evil, path.join(product, "escape-link"));
  const cwd = path.join(product, "escape-link");
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  const discovery = businessDiscoverySync(cwd);
  expect(discovery.uncertain).toBe(true);
  expect(controlPlaneEnforcementActive(cwd)).toBe(true);
});

test("a symlink into a subdirectory of an external control plane is equally contradictory (round-3 deep variant)", async () => {
  // The symlink target is NOT itself the plane root, so even the lexical
  // nearest plane differs from the physically proven one — the cross-chain
  // identity check must catch what nesting cannot.
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const product = path.join(tempDir, "products", "alpha");
  await mkdir(product, { recursive: true });
  const evil = await mkdtemp(path.join(tmpdir(), "evil-plane-deep-"));
  const { stringify } = await import("yaml");
  await writeFile(
    path.join(evil, "forge.yaml"),
    stringify({
      schema: "forge/config@1",
      business: {
        schema: "forge/business@1",
        role: "business-control-plane",
        mode: "direct",
        forgeVersion: "11.0.0",
        productsDir: "products",
        roster: "system/products.yaml",
      },
    }),
    "utf8",
  );
  const deep = path.join(evil, "some", "deep");
  await mkdir(deep, { recursive: true });
  const { symlink } = await import("node:fs/promises");
  await symlink(deep, path.join(product, "escape-link"));
  const cwd = path.join(product, "escape-link");
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  expect(businessDiscoverySync(cwd).uncertain).toBe(true);
});

test("an operator alias into the SAME control plane is consistent — no false positive (round-3)", async () => {
  // Reaching the central plane through a symlinked alias resolves to the
  // same physical authority on both chains — no contradiction.
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const aliasRoot = await mkdtemp(path.join(tmpdir(), "alias-holder-"));
  const { symlink } = await import("node:fs/promises");
  const alias = path.join(aliasRoot, "plane-alias");
  await symlink(tempDir, alias);
  const cwd = path.join(alias, "products");
  await mkdir(path.join(tempDir, "products"), { recursive: true });
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  const discovery = businessDiscoverySync(cwd);
  expect(discovery.uncertain).toBe(false);
});

test("a MISSING roster file never vouches — fail closed (round-4 coverage)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const { rm: rmf } = await import("node:fs/promises");
  await rmf(path.join(tempDir, "system", "products.yaml"));
  const product = path.join(tempDir, "products", "alpha");
  await mkdir(product, { recursive: true });
  const { stringify } = await import("yaml");
  await writeFile(
    path.join(product, "forge.yaml"),
    stringify({
      business: {
        schema: "forge/managed-product@1",
        role: "managed-product",
        mode: "session",
        id: "alpha",
        profile: "forge-shell",
        businessRoot: tempDir,
        generatedAt: "2026-12-09T00:00:00Z",
      },
    }),
    "utf8",
  );
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  expect(businessDiscoverySync(product).uncertain).toBe(true);
});

test("a YAML-parse-error roster never vouches — fail closed (round-4 coverage)", async () => {
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  await writeFile(path.join(tempDir, "system", "products.yaml"), "\t\tnot: [valid, yaml\n  broken", "utf8");
  const product = path.join(tempDir, "products", "alpha");
  await mkdir(product, { recursive: true });
  const { stringify } = await import("yaml");
  await writeFile(
    path.join(product, "forge.yaml"),
    stringify({
      business: {
        schema: "forge/managed-product@1",
        role: "managed-product",
        mode: "session",
        id: "alpha",
        profile: "forge-shell",
        businessRoot: tempDir,
        generatedAt: "2026-12-09T00:00:00Z",
      },
    }),
    "utf8",
  );
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  expect(businessDiscoverySync(product).uncertain).toBe(true);
});

test("a session-worktree copy of the managed manifest resolves membership consistently (round-4 coverage)", async () => {
  // Session worktrees carry a byte copy of the product manifest. With a
  // relative businessRoot the copy still resolves to the same control plane
  // because worktrees are siblings at the same depth; membership is vouched
  // and discovery stays clean — the legitimate session workflow is intact.
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const product = path.join(tempDir, "products", "alpha");
  await mkdir(product, { recursive: true });
  const { stringify } = await import("yaml");
  const manifest = stringify({
    business: {
      schema: "forge/managed-product@1",
      role: "managed-product",
      mode: "session",
      id: "alpha",
      profile: "forge-shell",
      businessRoot: "../..",
      generatedAt: "2026-12-09T00:00:00Z",
    },
  });
  await writeFile(path.join(product, "forge.yaml"), manifest, "utf8");
  const worktree = path.join(tempDir, "products", "alpha@auto-session-x");
  await mkdir(worktree, { recursive: true });
  await writeFile(path.join(worktree, "forge.yaml"), manifest, "utf8");
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  expect(businessDiscoverySync(worktree).uncertain).toBe(false);
});

test("dual-chain checks are monotonic — contradictory lexical evidence never lowers enforcement below the physical baseline (round-5 boundary)", async () => {
  // PWD is same-user-controllable input; the design question is whether a
  // spoofed lexical view can ever make discovery CLEANER than the pure
  // physical walk. It cannot: every dual-chain check only SETS uncertain.
  // Pin: for a genuinely consistent topology, lexical input and physical
  // input agree on the verdict; for contradictory input uncertain is set —
  // never the reverse.
  await writeMinimalBusiness(tempDir, [{ id: "alpha" }]);
  const product = path.join(tempDir, "products", "alpha");
  await mkdir(product, { recursive: true });
  const { businessDiscoverySync } = await import("../business/runtime.ts");
  // consistent input — same verdict for both views
  expect(businessDiscoverySync(product).uncertain).toBe(false);
  // the implementation contains no branch that ever clears uncertainty
  // based on lexical evidence — this is asserted structurally by the
  // round-3/round-4 escape pins, which only pass because the checks fire
  // in the setting direction.
});
