import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanPluginDependencyDirection } from "../sdk/scan.js";

/** OBS-C-20 round-24 regression: the pinnedProviders exception must validate
   strict semver pins equal to the dependency spec plus non-empty RFC
   provenance — invalid numeric identifiers, malformed prereleases, mismatched
   pins, and missing provenance never bypass PLUG-DEP-02. */
describe("scanPluginDependencyDirection pinnedProviders contract (OBS-C-20)", () => {
  function fixture(depSpec: string, pin: string | null, rfc?: string): string {
    const dir = mkdtempSync(join(tmpdir(), "plugdep-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { "modern-web-guidance": depSpec } }));
    const entry = pin === null
      ? "- name: modern-web-guidance"
      : `- name: modern-web-guidance\n    pin: ${pin}\n    rfc: ${rfc ?? ""}`;
    writeFileSync(join(dir, "forge.plugin.yaml"), `schema: x\npinnedProviders:\n  ${entry}\n`);
    return dir;
  }
  it("accepts a valid exact pin with provenance", () => {
    expect(scanPluginDependencyDirection(fixture("1.0.4", "1.0.4", "RFC-0059"))).toHaveLength(0);
  });
  it("rejects leading-zero numeric identifiers", () => {
    expect(scanPluginDependencyDirection(fixture("01.2.3", "01.2.3", "RFC-0059")).length).toBeGreaterThan(0);
  });
  it("rejects malformed prereleases", () => {
    expect(scanPluginDependencyDirection(fixture("1.2.3-01", "1.2.3-01", "RFC-0059")).length).toBeGreaterThan(0);
    expect(scanPluginDependencyDirection(fixture("1.2.3-a..b", "1.2.3-a..b", "RFC-0059")).length).toBeGreaterThan(0);
  });
  it("rejects mismatched pins and missing provenance", () => {
    expect(scanPluginDependencyDirection(fixture("1.0.4", "1.0.5", "RFC-0059")).length).toBeGreaterThan(0);
    expect(scanPluginDependencyDirection(fixture("1.0.4", "1.0.4", "")).length).toBeGreaterThan(0);
    expect(scanPluginDependencyDirection(fixture("1.0.4", null)).length).toBeGreaterThan(0);
  });
});
