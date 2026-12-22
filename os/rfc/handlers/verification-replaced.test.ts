/*
<MODULE_CONTRACT>
<purpose>RFC-0088 AC-8: while an accepted or implemented RFC replaces a
criterion, rfc.verification.emit reports it `replaced` (never `pass`) without
running its probe, and V-37 and V-59 report its missing evidence as info only.</purpose>
<non-goals>
  <item>V-61 shape rules are covered by validate-replaces.test.ts.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0088: AC-8 probe</item>
</CHANGE_SUMMARY>
*/

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import { runRfcValidate } from "./validate.ts";
import { runRfcVerificationEmit } from "../verification-evidence.ts";
import type { RfcValidationResult, RfcVerificationEmitResult } from "../types.ts";
import { commit, makeRepo, quietContext, rfcDoc, rfcPath, type FixtureRepo } from "../tests/terminal-fixtures.ts";

const TEST_FILE = "packages/app/test/marketplace-preview.test.ts";
let fixture: FixtureRepo | undefined;
afterEach(() => {
  fixture?.cleanup();
  fixture = undefined;
});

/** RFC-0004 post-cutoff (V-37 applies); AC-12 bound to the deleted test, AC-13 to a present file. */
function target(): string {
  return rfcDoc({
    id: "RFC-0004",
    status: "implemented",
    createdAt: "2026-12-01",
    amendedBy: ["RFC-0020"],
    criteria: { "AC-12": "THE preview SHALL show the listing", "AC-13": "THE preview SHALL show draft data" },
    probes: { "AC-12": TEST_FILE },
    testAnnotations: { "AC-12": TEST_FILE },
  }).replace(
    "acceptance:\n",
    'acceptance:\n  - probe: file-exists\n    criterion: AC-13\n    path: "packages/app/src/index.ts"\n',
  );
}

function amending(status: "draft" | "accepted"): string {
  return rfcDoc({
    id: "RFC-0020",
    status,
    amends: ["RFC-0004"],
    replaces: [{ criterion: "RFC-0004/AC-12", by: "AC-17", reason: "the card is the listing" }],
    criteria: { "AC-17": "THE card SHALL be the listing" },
  });
}

function repo(status: "draft" | "accepted"): FixtureRepo {
  const f = makeRepo({
    [rfcPath("RFC-0004")]: target(),
    [rfcPath("RFC-0020")]: amending(status),
    [TEST_FILE]: "export {};\n",
    "packages/app/src/index.ts": "export const x = 1;\n",
  });
  commit(f.repo, "implement: RFC-0020 removes the preview page", { [TEST_FILE]: null });
  return f;
}

async function validate(dir: string): Promise<RfcValidationResult> {
  return (await runRfcValidate({ argv: [], flags: {} }, quietContext(dir))).data as RfcValidationResult;
}

describe("RFC-0088 AC-8: replaced criteria", () => {
  it("verification.emit reports the replaced criterion as replaced, not pass, and does not run its probe", async () => {
    fixture = repo("accepted");
    const result = await runRfcVerificationEmit({ argv: [], flags: { id: "RFC-0004", "no-evidence-reuse": true } }, quietContext(fixture.repo));
    const data = result.data as RfcVerificationEmitResult;
    expect(data.emitted.map((e) => [e.rfcId, e.overall])).toEqual([["RFC-0004", "pass"]]);
    const envelope = parseYaml(readFileSync(join(fixture.repo, data.emitted[0]!.file), "utf8")) as {
      probes: Array<{ verdict?: string; replacedBy?: string; detail?: string; probe: { criterion?: string } }>;
    };
    const ac12 = envelope.probes.find((r) => r.probe.criterion === "AC-12");
    expect(ac12?.verdict).toBe("replaced");
    expect(ac12?.replacedBy).toBe("RFC-0020/AC-17");
    // the probe file is gone: had it run, the verdict would be a failure
    expect(ac12?.detail).toContain("replaced by RFC-0020/AC-17");
    expect(envelope.probes.find((r) => r.probe.criterion === "AC-13")?.verdict).toBe("pass");
  });

  it("V-37 and V-59 report the replaced criterion's missing evidence as info only", async () => {
    fixture = repo("accepted");
    const data = await validate(fixture.repo);
    const forAc12 = data.violations.filter((v) => (v.rule === "V-37" || v.rule === "V-59") && v.message.includes("RFC-0004/AC-12"));
    expect(forAc12.map((v) => v.rule).sort()).toEqual(["V-37", "V-59"]);
    expect(forAc12.every((v) => v.severity === "info" && v.message.includes("RFC-0020/AC-17"))).toBe(true);
  });

  it("a draft replacing RFC has no effect: V-37 and V-59 stay errors", async () => {
    fixture = repo("draft");
    const data = await validate(fixture.repo);
    expect(data.violations.some((v) => v.rule === "V-37" && v.severity === "error" && v.message.includes(TEST_FILE))).toBe(true);
    expect(data.violations.some((v) => v.rule === "V-59" && v.severity === "error" && v.message.includes(TEST_FILE))).toBe(true);
  });
});
