/* RFC-0026 wave 2a: reference parser — three forms plus malformed refusals. */
import { describe, expect, it } from "vitest";

import { parseProfileRef } from "./profile-ref.ts";

describe("parseProfileRef (RFC-0026)", () => {
  it("parses the qualified canonical form", () => {
    const r = parseProfileRef("forge-astro/astro-site");
    expect(r).toEqual({ ok: true, ref: { kind: "qualified", pluginId: "forge-astro", profileId: "astro-site", versionPin: null } });
  });

  it("parses the qualified form with a version pin", () => {
    const r = parseProfileRef("forge-astro/astro-site@1.4.0");
    expect(r).toEqual({ ok: true, ref: { kind: "qualified", pluginId: "forge-astro", profileId: "astro-site", versionPin: "1.4.0" } });
  });

  it("parses the bare form", () => {
    expect(parseProfileRef("astro-site")).toEqual({ ok: true, ref: { kind: "bare", profileId: "astro-site" } });
  });

  it("parses filesystem path forms", () => {
    for (const p of ["./packages/forge-astro/profiles/astro-site.yaml", "/abs/x.yaml", "relative/dir/x.yaml"]) {
      const r = parseProfileRef(p);
      expect(r.ok && r.ref.kind).toBe("file");
    }
  });

  it("refuses empty and malformed inputs", () => {
    for (const bad of ["", "   ", "a/b/c", "plugin/@1.0.0", "bare@1.0.0", "plugin/prof@notsemver", "UPPER/rest"]) {
      expect(parseProfileRef(bad).ok, `input: ${JSON.stringify(bad)}`).toBe(false);
    }
  });
});
