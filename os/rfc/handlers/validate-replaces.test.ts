/*
<MODULE_CONTRACT>
<purpose>RFC-0088 AC-7: V-61 `replaces:` integrity — target listed in amends,
target criterion exists, `by` is a criterion of the replacing RFC or `none`,
non-empty reason, at most one replacing RFC per criterion.</purpose>
<non-goals>
  <item>The effect of a replacement is covered by verification-replaced.test.ts.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0088: AC-7 probe</item>
</CHANGE_SUMMARY>
*/

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { runRfcValidate } from "./validate.ts";
import type { RfcValidationResult } from "../types.ts";
import { quietContext, rfcDoc, rfcPath, writeFiles } from "../tests/terminal-fixtures.ts";

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const target = (amendedBy: string[]) =>
  rfcDoc({ id: "RFC-0004", status: "implemented", amendedBy, criteria: { "AC-12": "THE preview SHALL show the listing", "AC-13": "THE preview SHALL show draft data" } });

async function v61(files: Record<string, string>): Promise<string[]> {
  dir = mkdtempSync(join(tmpdir(), "forge-v61-"));
  writeFiles(dir, files);
  const result = await runRfcValidate({ argv: [], flags: { "no-delta": true } }, quietContext(dir));
  return (result.data as RfcValidationResult).violations.filter((v) => v.rule === "V-61" && v.severity === "error").map((v) => v.message);
}

const amending = (replaces: Array<{ criterion: string; by: string; reason: string }>, amends = ["RFC-0004"]) =>
  rfcDoc({ id: "RFC-0020", status: "accepted", amends, replaces, criteria: { "AC-17": "THE card SHALL be the listing" } });

describe("RFC-0088 AC-7: V-61 replaces integrity", () => {
  it("a well-formed replacement passes", async () => {
    expect(await v61({
      [rfcPath("RFC-0004")]: target(["RFC-0020"]),
      [rfcPath("RFC-0020")]: amending([
        { criterion: "RFC-0004/AC-12", by: "AC-17", reason: "the card is the listing" },
        { criterion: "RFC-0004/AC-13", by: "none", reason: "the preview is gone" },
      ]),
    })).toEqual([]);
  });

  it("a target missing from amends is an error", async () => {
    const messages = await v61({
      [rfcPath("RFC-0004")]: target([]),
      [rfcPath("RFC-0020")]: amending([{ criterion: "RFC-0004/AC-12", by: "AC-17", reason: "r" }], []),
    });
    expect(messages.some((m) => m.includes("not listed in amends"))).toBe(true);
  });

  it("a criterion the target lacks is an error", async () => {
    const messages = await v61({
      [rfcPath("RFC-0004")]: target(["RFC-0020"]),
      [rfcPath("RFC-0020")]: amending([{ criterion: "RFC-0004/AC-99", by: "AC-17", reason: "r" }]),
    });
    expect(messages.some((m) => m.includes("RFC-0004 declares no AC-99"))).toBe(true);
  });

  it("a by that is neither a criterion of this RFC nor none is an error", async () => {
    const messages = await v61({
      [rfcPath("RFC-0004")]: target(["RFC-0020"]),
      [rfcPath("RFC-0020")]: amending([
        { criterion: "RFC-0004/AC-12", by: "AC-55", reason: "r" },
        { criterion: "RFC-0004/AC-13", by: "later", reason: "r" },
      ]),
    });
    expect(messages.some((m) => m.includes("AC-55 is not a criterion of RFC-0020"))).toBe(true);
    expect(messages.some((m) => m.includes('"later" must be a criterion id'))).toBe(true);
  });

  it("an empty reason is an error", async () => {
    const messages = await v61({
      [rfcPath("RFC-0004")]: target(["RFC-0020"]),
      [rfcPath("RFC-0020")]: amending([{ criterion: "RFC-0004/AC-12", by: "AC-17", reason: "" }]),
    });
    expect(messages.some((m) => m.includes("non-empty reason"))).toBe(true);
  });

  it("a criterion replaced by two RFCs is an error", async () => {
    const messages = await v61({
      [rfcPath("RFC-0004")]: target(["RFC-0020", "RFC-0021"]),
      [rfcPath("RFC-0020")]: amending([{ criterion: "RFC-0004/AC-12", by: "AC-17", reason: "r" }]),
      [rfcPath("RFC-0021")]: rfcDoc({
        id: "RFC-0021",
        status: "accepted",
        amends: ["RFC-0004"],
        replaces: [{ criterion: "RFC-0004/AC-12", by: "none", reason: "r" }],
      }),
    });
    expect(messages.some((m) => m.includes("already replaced by RFC-0021"))).toBe(true);
    expect(messages.some((m) => m.includes("already replaced by RFC-0020"))).toBe(true);
  });
});
