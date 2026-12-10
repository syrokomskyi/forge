/*
<MODULE_CONTRACT>
<purpose>RFC-0045 item 9 round-2/3: parseCanonicalMarker byte-level parity pins —
the TypeScript twin of the hook's awk stream validation. The byte sequences
here mirror the guard-test variants exactly, so a divergence between the two
implementations surfaces as a failing pin on whichever side drifts.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0045 round-3: initial canonical-parity pins including line-ending mixtures</item>
</CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";

import { parseCanonicalMarker } from "../repo-kind.ts";

const CANONICAL = 'schema: forge/generated@1\ngenerator: "extract"\nsource: "werkstatt"\n';

describe("parseCanonicalMarker — byte-level parity with the hook awk validation", () => {
  it("accepts exactly the canonical shape and requires the trailing newline", () => {
    expect(parseCanonicalMarker(CANONICAL)).toEqual({
      schema: "forge/generated@1",
      generator: "extract",
      source: "werkstatt",
    });
    // Round-4: the trailing newline is mandatory — newline-less content
    // corrupts the hook sentinel line, so tolerance would break parity.
    expect(parseCanonicalMarker(CANONICAL.slice(0, -1))).toBeNull();
  });

  it("rejects every non-canonical variant the guard test pins, byte-identically", () => {
    const rejected: Record<string, string> = {
      "extra-key": `${CANONICAL}extra: true\n`,
      "unquoted-values": "schema: forge/generated@1\ngenerator: extract\nsource: werkstatt\n",
      "sequence-value": 'schema: forge/generated@1\ngenerator: [extract]\nsource: "werkstatt"\n',
      "reordered-lines": 'generator: "extract"\nschema: forge/generated@1\nsource: "werkstatt"\n',
      "quoted-schema-line": 'schema: "forge/generated@1"\ngenerator: "extract"\nsource: "werkstatt"\n',
      "single-quoted-values": "schema: forge/generated@1\ngenerator: 'extract'\nsource: 'werkstatt'\n",
      "trailing-blank-line": `${CANONICAL}\n`,
      "mixed-lf-crlf-values": 'schema: forge/generated@1\ngenerator: "extract"\r\nsource: "werkstatt"\r\n',
      "pure-crlf": 'schema: forge/generated@1\r\ngenerator: "extract"\r\nsource: "werkstatt"\r\n',
      "cr-before-final-lf": 'schema: forge/generated@1\ngenerator: "extract"\nsource: "werkstatt"\r\n',
      "empty-input": "",
      "no-trailing-newline": 'schema: forge/generated@1\ngenerator: "extract"\nsource: "werkstatt"',
      "partial-two-lines": 'schema: forge/generated@1\ngenerator: "extract"\n',
    };
    for (const [name, bytes] of Object.entries(rejected)) {
      expect(parseCanonicalMarker(bytes), `variant ${name} must not validate`).toBeNull();
    }
  });

  it("treats a carriage return inside the quoted value as ordinary content on both sides", () => {
    // `[^"]+` in awk and `[^"]+` in JavaScript capture byte-for-byte the same
    // content — a CR inside the quotes is value bytes, never a line-ending
    // divergence.
    const crInside = 'schema: forge/generated@1\ngenerator: "ext\tract"\nsource: "werkstatt"\n';
    expect(parseCanonicalMarker(crInside)).toEqual({
      schema: "forge/generated@1",
      generator: "ext\tract",
      source: "werkstatt",
    });
  });
});
