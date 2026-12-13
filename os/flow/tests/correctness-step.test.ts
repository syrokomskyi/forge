/*
<MODULE_CONTRACT>
<purpose>Direct unit coverage for runCorrectnessStep containment: uncertain
business-territory discovery must refuse fail-closed rather than fall back to
a product-local forge binary as gate authority (RFC-0045 round-3 review).</purpose>
<non-goals>
  <item>No end-to-end integration coverage — flow-integrate-correctness-gate tests own it.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { runCorrectnessStep } from "../correctness-step.ts";

const tempDirs: string[] = [];
async function dir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), "correctness-step-test-"));
  tempDirs.push(d);
  return d;
}
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("runCorrectnessStep — containment (RFC-0045)", () => {
  it("refuses fail-closed when business-territory discovery is uncertain, even with a product-local binary present", async () => {
    const territory = await dir();
    await writeFile(
      join(territory, "forge.yaml"),
      "schema: forge/workspace@1\nbusiness:\n  schema: forge/business@1\n  role: not-a-control-plane\n",
    );
    const primary = join(territory, "products", "alpha");
    await mkdir(join(primary, "node_modules", ".bin"), { recursive: true });
    await writeFile(
      join(primary, "forge.yaml"),
      "schema: forge/workspace@1\nbusiness:\n  role: managed-product\n",
    );
    // The trap: a product-local binary exists and would silently become the
    // gate authority under the pre-fix fallback.
    await writeFile(join(primary, "node_modules", ".bin", "forge"), "#!/bin/sh\nexit 0\n");
    const worktree = await dir();

    const result = await runCorrectnessStep(ambientIo, {
      primary,
      worktree,
      base: "develop",
    });
    expect(result.status).toBe("not-run");
    expect(result.refusal?.message).toContain("uncertain");
    expect(result.refusal?.message).toContain("cannot prove it is its own authority");
  });

  it("treats a genuinely standalone checkout as its own proven authority", async () => {
    const primary = await dir();
    await mkdir(join(primary, "node_modules", ".bin"), { recursive: true });
    await writeFile(join(primary, "node_modules", ".bin", "forge"), "#!/bin/sh\nexit 0\n");
    const worktree = await dir();

    const result = await runCorrectnessStep(ambientIo, {
      primary,
      worktree,
      base: "develop",
    });
    // Proven standalone containment reaches the binary probe — the refusal,
    // if any, is about the gate outcome, never about unproven authority.
    expect(result.refusal?.message ?? "").not.toContain("cannot prove it is its own authority");
  });

  it("runs an explicitly supplied base-authority CLI through node instead of the primary install", async () => {
    const primary = await dir();
    const authority = join(primary, "authority-cli.js");
    await writeFile(authority, "console.log(JSON.stringify({status:'pass',bundlePath:null,acceptedWeakening:null}));\n");
    const worktree = await dir();

    const result = await runCorrectnessStep(ambientIo, {
      primary,
      worktree,
      base: "develop",
      authorityCliPath: authority,
    });
    expect(result.status).toBe("pass");
    expect(result.refusal).toBeUndefined();
  });
});
