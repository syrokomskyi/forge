/*
<MODULE_CONTRACT>
<purpose>Monorepo layout contract node (Werkstatt RFC-1649 AC-2): exactly the five
RFC-1645 packages exist with independent semver lines and correct npm identities.
</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const MONOREPO_ROOT = join(import.meta.dirname, "..", "..", "..");
// Monorepo-context suite: the assertions address sibling packages or
// monorepo-root state that does not exist in the extracted standalone layout.
// The discriminating property is the pnpm workspace root marker — positional
// or basename checks fail for clones living under a packages/-shaped path.
const isMonorepoLayout = existsSync(join(MONOREPO_ROOT, "pnpm-workspace.yaml"));

const EXPECTED: Record<string, string> = {
  forge: "@warpgogol/forge",
  "forge-typescript": "@warpgogol/forge-typescript",
  "forge-astro": "@warpgogol/forge-astro",
  "forge-repo-extract": "@warpgogol/forge-repo-extract",
  "forge-system": "@warpgogol/forge-system",
  // B3 audio-intelligence package — incubating at 0.x without an extract
  // config, but resident in the packages tree with its own semver line.
  "forge-motion": "@warpgogol/forge-motion",
};

describe.skipIf(!isMonorepoLayout)("monorepo-layout (RFC-1649 AC-2)", () => {
  it("packages/ contains exactly the resident package set", () => {
    const packagesDir = join(MONOREPO_ROOT, "packages");
    const actual = readdirSync(packagesDir)
      .filter((e) => statSync(join(packagesDir, e)).isDirectory())
      .sort();
    expect(actual).toEqual(Object.keys(EXPECTED).sort());
  });

  it("each package carries its fixed npm identity and an independent version", () => {
    for (const [dir, name] of Object.entries(EXPECTED)) {
      const manifest = join(MONOREPO_ROOT, "packages", dir, "package.json");
      const parsed = JSON.parse(readFileSync(manifest, "utf-8")) as {
        name?: string;
        version?: string;
      };
      expect(parsed.name, `${dir} name`).toBe(name);
      expect(parsed.version, `${dir} version`).toMatch(/^\d+\.\d+\.\d+/);
    }
  });
});
