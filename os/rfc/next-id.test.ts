/*
<MODULE_CONTRACT>
<purpose>RFC-0028 regression tests for the closed canonical shared reservation
ledger schema and every ledger write path that can mint routing evidence.</purpose>
<non-goals>
  <item>Not a git-allocation integration suite — allocation behavior is covered by the command-level suites.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0028: pin closed root/session/origin schema and write-side validation</item>
</CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveIo } from "../../src/utils/io.ts";
import { appendReservation, readReservations } from "./next-id.ts";

let root: string;

async function writeLedger(body: string): Promise<string> {
  const file = path.join(root, ".git", "forge", "rfc-reservations.yaml");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, body);
  return file;
}

const validRow = `  - kind: system-task
    id: 1
    session: auto/session-a
    at: 2026-12-05T00:00:00.000Z
`;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "forge-next-id-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("shared reservation ledger schema (RFC-0028)", () => {
  it("accepts canonical active reservations", async () => {
    await writeLedger(`reservations:\n${validRow}    originRef: outbox:beta/OB-0001:scenario-x\n`);
    await expect(readReservations(path.join(root, ".git"))).resolves.toHaveLength(1);
  });

  it("rejects unknown root keys", async () => {
    await writeLedger(`reservations:\n${validRow}smuggled: true\n`);
    await expect(readReservations(path.join(root, ".git"))).rejects.toThrow("reservation schema");
  });

  it("rejects empty, whitespace-carrying, and non-branch session identities", async () => {
    for (const session of [
      "''",
      "' auto/session-a'",
      "'auto/session a'",
      "'..'",
      "'auto..bad'",
      "'auto/..bad'",
      "'auto/.bad'",
      "'auto/bad.lock'",
      "'auto//bad'",
      "'/auto/bad'",
      "'auto/bad/'",
      "'auto/bad.'",
      "'auto/bad~1'",
      "'auto/bad^1'",
      "'auto/bad:1'",
      "'auto/bad?1'",
      "'auto/bad*1'",
      "'auto/bad[1'",
      "'auto/bad\\\\1'",
      "'auto/@{bad'",
      "'@'",
      "'-bad'",
    ]) {
      await writeLedger(`reservations:\n  - kind: system-task\n    id: 1\n    session: ${session}\n    at: 2026-12-05T00:00:00.000Z\n`);
      await expect(readReservations(path.join(root, ".git"))).rejects.toThrow("reservation schema");
    }
  });

  it("rejects duplicate kind/id reservations even with distinct origins", async () => {
    await writeLedger(`reservations:
  - kind: system-task
    id: 7
    session: auto/session-a
    at: 2026-12-05T00:00:00.000Z
    originRef: friction:beta:F-0031
  - kind: system-task
    id: 7
    session: auto/session-a
    at: 2026-12-05T00:00:01.000Z
    originRef: friction:beta:F-0032
`);
    await expect(readReservations(path.join(root, ".git"))).rejects.toThrow("reservation schema");
  });

  it("rejects generic origins with empty, padded, or punctuation-only segments", async () => {
    const bad = [
      "outbox:beta//OB-0001",
      "outbox:/beta/OB-0001",
      "outbox:beta/OB-0001/",
      "outbox:beta::OB-0001",
      "outbox: beta/OB-0001",
      "outbox:beta/-/OB-0001",
    ];
    for (const originRef of bad) {
      await writeLedger(`reservations:\n${validRow}    originRef: '${originRef}'\n`);
      await expect(readReservations(path.join(root, ".git"))).rejects.toThrow("reservation schema");
    }
  });

  it("appendReservation validates origin evidence before writing the shared ledger", async () => {
    const io = resolveIo(undefined);
    const result = await appendReservation(
      io,
      root,
      { kind: "system-task", id: 1, session: "auto/session-a", originRef: "outbox:beta//OB-0001" },
      new Set(),
    );
    expect(result.warnings.join("; ")).toContain("reservation schema");
    await expect(readFile(path.join(root, ".git", "forge", "rfc-reservations.yaml"), "utf8")).rejects.toThrow();
  });

  it("appendReservation preserves canonical origin evidence", async () => {
    const io = resolveIo(undefined);
    const result = await appendReservation(
      io,
      root,
      { kind: "system-task", id: 1, session: "auto/session-a", originRef: "outbox:beta/OB-0001" },
      new Set(),
    );
    expect(result.warnings).toEqual([]);
    await expect(readReservations(path.join(root, ".git"))).resolves.toMatchObject([
      { kind: "system-task", id: 1, originRef: "outbox:beta/OB-0001" },
    ]);
  });
});
