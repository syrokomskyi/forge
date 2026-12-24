/*
<MODULE_CONTRACT>
<purpose>RFC-0045 OBS-2/OBS-3 composition coverage pins — the exact
uncertain-territory input shapes exercised end-to-end through flow hook
execution (runFlowScript) and push-policy resolution (readRootOwnedPushConfig)
rather than at the guard-selection and authority-resolution primitive levels
alone. OBS-2: a nested manifest-less path inside uncertain territory must
refuse hook execution end to end — never fall back to self/product-local
hook bytes. OBS-3: one shared containment-unproven scenario must produce a
consistent refusal across both enforcement surfaces.</purpose>
<non-goals>
  <item>No primitive-level coverage — flow-check.posix.test.ts and scripts.test.ts
  own the unit pins this file composes.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0045: OBS-2/OBS-3 composition coverage pins — containment-unproven input shapes through hook execution and push-policy resolution</item>
  <item>multi-product push-anchor fleet defect: pin root-owned per-product roster remotes as the push anchor in multi-product topology.</item>
</CHANGE_SUMMARY>
*/

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { runFlowScript } from "../scripts.ts";
import { readRootOwnedPushConfig } from "../business-policy.ts";
import { collectFlowCheck } from "../handlers/flow-check.ts";
import { gitExec } from "./helpers.ts";

const tempDirs: string[] = [];
async function dir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), "containment-composition-"));
  tempDirs.push(d);
  return d;
}
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const CONTROL_PLANE_YAML =
  "schema: forge/config@1\nbusiness:\n  schema: forge/business@1\n  role: business-control-plane\n  mode: direct\n  forgeVersion: 11.0.0\n  productsDir: products\n  roster: system/business-products.yaml\n";

describe("containment composition — OBS-2/OBS-3 end-to-end pins", () => {
  it("OBS-2: nested manifest-less path inside uncertain territory refuses hook execution end to end", async () => {
    // The exact pre-fix guard-ordering input shape: the path itself carries
    // no manifest, and the malformed intermediate declaration on the walk
    // makes discovery uncertain. Composition proof: through the real hook
    // execution surface, the product-local bytes that a self-fallback would
    // run never execute — execution refuses loudly instead.
    const territory = await dir();
    await writeFile(join(territory, "forge.yaml"), CONTROL_PLANE_YAML, "utf8");
    const broken = join(territory, "products", "broken");
    await mkdir(broken, { recursive: true });
    await writeFile(join(broken, "forge.yaml"), "- not-a-mapping\n", "utf8");
    const nested = join(broken, "deep");
    await mkdir(join(nested, "hooks"), { recursive: true });
    await writeFile(
      join(nested, "hooks", "integration-gate.sh"),
      '#!/bin/sh\necho ran > "$(dirname "$0")/../ran-marker"\n',
    );
    const branch = await dir();

    const result = await runFlowScript(ambientIo, "integration-gate", {
      primary: nested,
      cwd: branch,
      env: {},
    });

    expect(result.status).toBe("failed");
    expect(result.exitCode).toBeNull();
    expect(result.stderrTail).toContain("uncertain");
    expect(existsSync(join(nested, "ran-marker"))).toBe(false);
  });

  it("OBS-2 composition: the same shape through collectFlowCheck carries no repo-local guard enforcement", async () => {
    // usesBusinessCentralGuard has exactly one consumer: collectFlowCheck's
    // FLOW-03 enforcement selection. The pre-fix ordering escape was
    // behaviorally visible there — a nested manifest-less path inside
    // uncertain territory was validated as if standalone, emitting repo-local
    // guard-installation enforcement (and inviting product-local hook
    // authority). Post-fix the central selection must win: no FLOW-03
    // diagnostics for this shape, because a managed/uncertain topology has
    // no repo-local hook authority to enforce.
    const territory = await dir();
    await writeFile(join(territory, "forge.yaml"), CONTROL_PLANE_YAML, "utf8");
    const broken = join(territory, "products", "broken");
    await mkdir(broken, { recursive: true });
    await writeFile(join(broken, "forge.yaml"), "- not-a-mapping\n", "utf8");
    const repo = join(broken, "deep");
    await mkdir(repo, { recursive: true });
    const init = await gitExec(repo, ["init", "-b", "main"]);
    expect(init.exitCode).toBe(0);
    await gitExec(repo, ["config", "user.email", "composition@test.invalid"]);
    await gitExec(repo, ["config", "user.name", "composition"]);
    await gitExec(repo, ["config", "commit.gpgsign", "false"]);
    // Governed but business-manifest-less: the forge.yaml makes the repo
    // governed in the detection sense (otherwise ungoverned short-circuits
    // before FLOW-03 selection and the pin is vacuous), while carrying no
    // business declaration of its own — the exact pre-fix escape input.
    await writeFile(join(repo, "forge.yaml"), "schema: forge/config@1\nproject:\n  name: nested\n", "utf8");
    await writeFile(join(repo, "seed.txt"), "seed\n", "utf8");
    await gitExec(repo, ["add", "seed.txt", "forge.yaml"]);
    const seed = await gitExec(repo, ["commit", "-m", "seed"]);
    expect(seed.exitCode).toBe(0);

    const { diagnostics } = await collectFlowCheck(repo, ambientIo);
    expect(diagnostics.filter((d) => d.ruleId === "FLOW-03")).toEqual([]);
  });

  it("OBS-2 control: genuinely standalone repo without the guard does emit FLOW-03 repo-local enforcement", async () => {
    // Contrast control: the absent FLOW-03 above keys on the uncertain
    // topology, not on some incidental fixture aspect — a genuinely
    // standalone repo carrying no guard installation is exactly the shape
    // repo-local enforcement exists for.
    const repo = await dir();
    const init = await gitExec(repo, ["init", "-b", "main"]);
    expect(init.exitCode).toBe(0);
    await gitExec(repo, ["config", "user.email", "composition@test.invalid"]);
    await gitExec(repo, ["config", "user.name", "composition"]);
    await gitExec(repo, ["config", "commit.gpgsign", "false"]);
    await writeFile(join(repo, "forge.yaml"), "schema: forge/config@1\nproject:\n  name: standalone\n", "utf8");
    await writeFile(join(repo, "seed.txt"), "seed\n", "utf8");
    await gitExec(repo, ["add", "seed.txt", "forge.yaml"]);
    const seed = await gitExec(repo, ["commit", "-m", "seed"]);
    expect(seed.exitCode).toBe(0);

    const { diagnostics } = await collectFlowCheck(repo, ambientIo);
    expect(diagnostics.some((d) => d.ruleId === "FLOW-03")).toBe(true);
  });

  it("OBS-3: one containment-unproven scenario refuses consistently across hook execution and push-policy resolution", async () => {
    // A parseable forge.yaml carrying a malformed business declaration on the
    // walk — containment unproven for the same single fixture. Both
    // enforcement surfaces must refuse against it: hooks do not execute, and
    // push-policy resolution throws rather than treating the repository as
    // policy-free.
    const territory = await dir();
    await writeFile(
      join(territory, "forge.yaml"),
      "schema: forge/workspace@1\nbusiness:\n  schema: forge/business@1\n  role: not-a-control-plane\n",
      "utf8",
    );
    const primary = join(territory, "products", "alpha");
    await mkdir(join(primary, "hooks"), { recursive: true });
    await writeFile(
      join(primary, "forge.yaml"),
      "schema: forge/workspace@1\nbusiness:\n  role: managed-product\n",
      "utf8",
    );
    await writeFile(
      join(primary, "hooks", "integration-gate.sh"),
      '#!/bin/sh\necho ran > "$(dirname "$0")/../ran-marker"\n',
    );
    const branch = await dir();

    const result = await runFlowScript(ambientIo, "integration-gate", {
      primary,
      cwd: branch,
      env: {},
    });
    expect(result.status).toBe("failed");
    expect(result.stderrTail).toContain("uncertain");
    expect(existsSync(join(primary, "ran-marker"))).toBe(false);

    await expect(readRootOwnedPushConfig(primary)).rejects.toThrow(/uncertain/);
  });

  it("control: genuinely standalone topology executes hooks and resolves policy-free without refusal", async () => {
    // Contrast control for both composition pins: the same surfaces against
    // proven non-business topology must not refuse — the refusals above key
    // on unproven containment, not on an incidental fixture aspect.
    const primary = await dir();
    const branch = await dir();
    await mkdir(join(primary, "hooks"), { recursive: true });
    await writeFile(
      join(primary, "hooks", "worktree-setup.sh"),
      '#!/bin/sh\necho ran > "$(dirname "$0")/../ran-marker"\n',
    );

    const result = await runFlowScript(ambientIo, "worktree-setup", {
      primary,
      cwd: branch,
      env: {},
    });
    expect(result.status).toBe("done");
    expect(existsSync(join(primary, "ran-marker"))).toBe(true);

    await expect(readRootOwnedPushConfig(primary)).resolves.toBeNull();
  });

  it("multi-product push-anchor: managed-product push anchor comes from the root-owned roster remote, not one fleet-wide expectedRemote", async () => {
    const business = await dir();
    await mkdir(join(business, "system"), { recursive: true });
    await mkdir(join(business, "products", "alpha"), { recursive: true });
    await mkdir(join(business, "products", "beta"), { recursive: true });
    await writeFile(
      join(business, "forge.yaml"),
      CONTROL_PLANE_YAML.replace(
        "schema: forge/config@1\n",
        "schema: forge/config@1\npush:\n  expectedRemote: git@example.test:control-plane.git\n",
      ),
      "utf8",
    );
    await writeFile(
      join(business, "system", "business-products.yaml"),
      "schema: forge/business-roster@1\nproducts:\n" +
        "  - id: alpha\n    path: products/alpha\n    remote: git@example.test:alpha.git\n    profile: typescript\n    status: active\n" +
        "  - id: beta\n    path: products/beta\n    remote: git@example.test:beta.git\n    profile: typescript\n    status: active\n",
      "utf8",
    );

    await expect(readRootOwnedPushConfig(join(business, "products", "alpha"))).resolves.toMatchObject({
      businessRoot: business,
      push: { expectedRemote: "git@example.test:alpha.git" },
    });
    await expect(readRootOwnedPushConfig(join(business, "products", "beta"))).resolves.toMatchObject({
      businessRoot: business,
      push: { expectedRemote: "git@example.test:beta.git" },
    });
  });

});
