/*
<MODULE_CONTRACT>
<purpose>RFC-0078: Forge's own command declarations pass the declaration hygiene that hosting kernels (werkstatt command.manifest.validate) apply to the artifact — a mutating command names its writes, a writing command declares generates, and a validator (.validate/.check/.lint/.probe) declares contract and rules.</purpose>
<non-goals>
  <item>No handler execution — declarations only.</item>
  <item>KNOWN_DECLARATION_DEBT is shrink-only; it is not a place to park new defects.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0078: initial declaration hygiene ratchet over loadForgeCommandModules().</item>
  <item>Include .probe commands in validator metadata hygiene and pin env.probe declaration.</item>
</CHANGE_SUMMARY>
*/
// Test-Reason: regression — werkstatt carried five Forge 11.4.2 declaration defects as upstream debt (RFC-0078)
import { describe, expect, it } from "vitest";
import { loadForgeCommandModules } from "../command-modules.ts";

interface Decl {
  name: string;
  mutatesState?: boolean;
  writes?: readonly string[];
  generates?: readonly unknown[];
  contract?: string;
  rules?: readonly unknown[];
}

/** One finding per (rule, command); the rule ids mirror the hosting kernel's. */
function hygieneFindings(commands: readonly Decl[]): string[] {
  const out: string[] = [];
  for (const c of commands) {
    if (c.mutatesState === true && Array.isArray(c.writes) && c.writes.length === 0) {
      out.push(`CMD-MAN-02 ${c.name}`);
    }
    const isGenerate = c.name.endsWith(".generate");
    if ((isGenerate || (c.writes?.length ?? 0) > 0) && c.generates === undefined) {
      out.push(`GENERATES-MISSING ${c.name}`);
    }
    if (/\.(validate|check|lint|probe)$/.test(c.name)) {
      if (c.contract === undefined) out.push(`VALIDATOR-CONTRACT-MISSING ${c.name}`);
      if (c.rules === undefined) out.push(`VALIDATOR-RULES-MISSING ${c.name}`);
    }
  }
  return out.sort();
}

/**
 * Pre-existing declarations outside RFC-0078's scope, none hosted by werkstatt.
 * Shrink-only: fixing one must remove it here (the stale check fails otherwise).
 */
const KNOWN_DECLARATION_DEBT = new Set<string>([
  // Deliberate: the gate runs consumer-declared shell surfaces with full
  // consumer authority, so it cannot name its writes (business.module.ts).
  "CMD-MAN-02 business.validate",
  "VALIDATOR-CONTRACT-MISSING business.validate",
  "VALIDATOR-RULES-MISSING business.validate",
  "GENERATES-MISSING telemetry.export",
  "GENERATES-MISSING telemetry.ingest",
  "GENERATES-MISSING telemetry.migrate",
  "GENERATES-MISSING telemetry.report",
  "GENERATES-MISSING telemetry.rotate",
]);

async function forgeCommands(): Promise<Decl[]> {
  return (await loadForgeCommandModules()).flatMap((m) => m.commands as unknown as Decl[]);
}

describe("command declaration hygiene (RFC-0078)", () => {
  it("has no declaration finding outside the shrink-only debt list", async () => {
    const findings = hygieneFindings(await forgeCommands());
    expect(findings.filter((f) => !KNOWN_DECLARATION_DEBT.has(f))).toEqual([]);
  });

  it("keeps the debt list free of stale entries", async () => {
    const findings = new Set(hygieneFindings(await forgeCommands()));
    expect([...KNOWN_DECLARATION_DEBT].filter((f) => !findings.has(f))).toEqual([]);
  });

  it("declares the five commands werkstatt carried as upstream debt", async () => {
    const byName = new Map((await forgeCommands()).map((c) => [c.name, c]));
    const verify = byName.get("rfc.work.verify");
    expect(verify?.writes).toEqual([".git/forge/work-evidence/**"]);
    expect(verify?.generates).toEqual([]);
    expect(byName.get("rfc.work.complete")?.generates).toEqual([]);
    expect(byName.get("rfc.review.dispatch")?.generates).toEqual([]);
    const ci = byName.get("forge.ci.validate");
    expect(ci?.contract).toBe("forge");
    expect(ci?.rules).toEqual([]);
    const envProbe = byName.get("env.probe");
    expect(envProbe?.contract).toBe("forge");
    expect(envProbe?.rules).toEqual([]);
  });

  it("flags each defect class on a synthetic declaration", () => {
    expect(
      hygieneFindings([
        { name: "x.run", mutatesState: true, writes: [] },
        { name: "x.write", mutatesState: true, writes: ["a/**"] },
        { name: "x.validate", mutatesState: false },
      ]),
    ).toEqual([
      "CMD-MAN-02 x.run",
      "GENERATES-MISSING x.write",
      "VALIDATOR-CONTRACT-MISSING x.validate",
      "VALIDATOR-RULES-MISSING x.validate",
    ]);
  });
});
