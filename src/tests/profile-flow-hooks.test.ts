/*
<MODULE_CONTRACT>
<purpose>RFC-1500 AC-4: every built-in stack profile ships the two flow
lifecycle hooks — hooks/integration-gate.sh and hooks/worktree-setup.sh —
as workspace.files entries whose contents are POSIX-sh scripts with a
shebang first line and a clean `sh -n` parse.</purpose>
<non-goals>
  <item>Not a gate-semantics test — the flow runner contract is covered by os/flow tests; this file pins the profile payload only.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1500: step 1 — profile flow hooks contract test</item>
  <item>RFC-1500: step 1 — profile flow hooks</item>
  <item>RFC-1639: revert container-scope contracts — superfolder governance moves to the system hub</item>
</CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { listStackProfiles, loadStackProfile } from "../profiles/stack-profile.ts";

const FORGE_ROOT = join(import.meta.dirname, "..", "..");
const HOOK_PATHS = ["hooks/integration-gate.sh", "hooks/worktree-setup.sh"];

describe("RFC-1500: built-in profiles ship flow hooks (AC-4)", () => {
  const profiles = listStackProfiles(FORGE_ROOT);

  it("loads the core-resident built-in profile", () => {
    // RFC-0026: core carries exactly forge-shell; stack profiles ship from plugins.
    const ids = profiles.map((p) => p.id);
    expect(ids).toContain("forge-shell");
  });

  for (const profile of profiles) {
    describe(`profile ${profile.id}`, () => {
      const files = profile.workspace.files;
      const paths = files.map((f) => f.path);

      it("declares both hook files in workspace.files", () => {
        for (const hookPath of HOOK_PATHS) {
          expect(paths).toContain(hookPath);
        }
      });

      // forge validate exits 1 on a profile without artifacts, so such a gate
      // would refuse every integration as soon as forge is installed.
      it("integration-gate.sh runs forge validate only when the profile declares artifacts", () => {
        const gate = files.find((f) => f.path === "hooks/integration-gate.sh");
        expect(gate).toBeDefined();
        const callsValidate = /\bforge validate\b/.test(gate!.content);
        expect(callsValidate && (profile.artifacts ?? []).length === 0).toBe(false);
      });

      for (const hookPath of HOOK_PATHS) {
        it(`${hookPath} starts with #!/bin/sh and parses with sh -n`, async () => {
          const entry = files.find((f) => f.path === hookPath);
          expect(entry).toBeDefined();
          const content = entry!.content;
          expect(content.startsWith("#!/bin/sh")).toBe(true);

          const dir = await mkdtemp(join(tmpdir(), "flow-hook-"));
          try {
            const scriptPath = join(dir, "hook.sh");
            await writeFile(scriptPath, content, "utf8");
            // sh -n parses without executing — a syntax failure exits non-zero.
            execFileSync("sh", ["-n", scriptPath], { stdio: "pipe" });
          } finally {
            await rm(dir, { recursive: true, force: true });
          }
        });
      }
    });
  }

  it("the system profile gates integrations on system.map.validate", () => {
    // RFC-0026: the system profile migrated into the forge-system plugin.
    const pluginSystem = loadStackProfile(
      join(FORGE_ROOT, "..", "forge-system", "profiles", "system.yaml"),
    );
    const gate = pluginSystem.workspace.files.find((f) => f.path === "hooks/integration-gate.sh");
    expect(gate?.content).toContain("system.map.validate");
  });
});
