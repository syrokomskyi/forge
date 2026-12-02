/* RFC-0026 wave 2a: namespace resolution — order, ambiguity, removed ids, fetch seam. */
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { resolveProfileRef, scanNamespace, REMOVED_PROFILES } from "./resolve.ts";
import type { StackProfile } from "./stack-profile.ts";

function fakeProfile(id: string): StackProfile {
  return {
    schema: "forge/stack-profile@1",
    id,
    displayName: id,
    detect: { anyOf: ["package.json"] },
    workspace: { dirs: ["src"], files: [] },
    install: [],
  } as StackProfile;
}

describe("resolveProfileRef (RFC-0026)", () => {
  const core = { owner: "core", dir: "/x", profiles: [fakeProfile("forge-shell")] };
  const astro = { owner: "forge-astro", dir: "/y", profiles: [fakeProfile("astro-site")] };
  const ts = { owner: "forge-typescript", dir: "/z", profiles: [fakeProfile("typescript"), fakeProfile("astro-site")] };

  it("qualified form resolves inside its plugin namespace", () => {
    const r = resolveProfileRef({ kind: "qualified", pluginId: "forge-astro", profileId: "astro-site", versionPin: null }, [core, astro]);
    expect(r).toMatchObject({ ok: true, owner: "forge-astro" });
  });

  it("qualified form against an unresolvable plugin yields needsFetch — never scans elsewhere", () => {
    const r = resolveProfileRef({ kind: "qualified", pluginId: "forge-system", profileId: "system", versionPin: null }, [core, astro]);
    expect(r).toMatchObject({ ok: false, needsFetch: true, pluginId: "forge-system", profileId: "system" });
  });

  it("bare form resolves unambiguously across namespaces", () => {
    const r = resolveProfileRef({ kind: "bare", profileId: "forge-shell" }, [core, astro]);
    expect(r).toMatchObject({ ok: true, owner: "core" });
  });

  it("bare form matching two namespaces refuses CREATE-PROFILE-02 listing collisions", () => {
    const r = resolveProfileRef({ kind: "bare", profileId: "astro-site" }, [core, astro, ts]);
    expect(r).toMatchObject({ ok: false, ruleId: "CREATE-PROFILE-02" });
    if (!r.ok && r.ruleId === "CREATE-PROFILE-02") {
      expect(r.collisions).toContain("forge-astro/astro-site");
      expect(r.collisions).toContain("forge-typescript/astro-site");
    }
  });

  it("removed ids refuse CREATE-PROFILE-01 carrying the removal reason", () => {
    for (const id of Object.keys(REMOVED_PROFILES)) {
      const r = resolveProfileRef({ kind: "bare", profileId: id }, [core]);
      expect(r).toMatchObject({ ok: false, ruleId: "CREATE-PROFILE-01" });
      if (!r.ok && r.ruleId === "CREATE-PROFILE-01") expect(r.removalReason).toBeTruthy();
    }
  });

  it("unknown ids refuse CREATE-PROFILE-01 with null removal reason", () => {
    const r = resolveProfileRef({ kind: "bare", profileId: "nope-never-existed" }, [core]);
    expect(r).toMatchObject({ ok: false, ruleId: "CREATE-PROFILE-01", removalReason: null });
  });

  it("file form loads the yaml directly", () => {
    const dir = mkdtempSync(join(tmpdir(), "forge-profref-"));
    mkdirSync(join(dir, "p"), { recursive: true });
    writeFileSync(
      join(dir, "p", "x.yaml"),
      "schema: forge/stack-profile@1\nid: x\ndisplayName: X\ndetect:\n  anyOf:\n    - package.json\nworkspace:\n  dirs:\n    - src\n  files: []\n",
    );
    const r = resolveProfileRef({ kind: "file", path: join(dir, "p", "x.yaml") }, []);
    expect(r).toMatchObject({ ok: true, owner: "file" });
  });

  it("scanNamespace reads yaml files and tolerates missing dirs", () => {
    expect(scanNamespace("core", "/definitely/missing")).toMatchObject({ profiles: [] });
  });
});
