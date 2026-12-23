/*
<MODULE_CONTRACT>
<purpose>POSIX journal transport evidence for RFC-0091 — schema-gated append, receipt binding, tolerant reads, and unknown-kind diagnostics.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0091: jot journal evidence tests</item></CHANGE_SUMMARY>
*/

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import type { ForgeRuntimeContext, WorkspaceIO } from "../../../src/types.ts";
import { appendJotJournalLine, JOT_WRITER_PATTERN, readJotJournals, resolveJotWriter, validateJotJournalLine } from "../journal.ts";
import { runFrictionJot } from "../handlers/friction-jot.ts";
import { runHarvestReceipt } from "../handlers/harvest-receipt.ts";
import { createForgeFrictionModule } from "../friction.module.ts";

let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "jot-journal-test-")); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

function ctx(): ForgeRuntimeContext {
  return {
    workspaceRoot: root,
    dryRun: false,
    outputFormat: "json",
    logger: { section: () => {}, info: () => {}, warn: () => {}, error: () => {}, success: () => {} },
  };
}

const jot = {
  schema: "forge/jot-journal@1",
  kind: "jot",
  jotId: "J-aaa111",
  at: "2026-12-23T01:00:00.000Z",
  writer: "direct-main",
  pain: "the gate hid the useful diagnostic",
};

const receipt = {
  schema: "forge/jot-journal@1",
  kind: "triage",
  at: "2026-12-23T02:00:00.000Z",
  writer: "direct-main",
  boundary: "flow.integrate",
  jotsProcessed: 1,
  jotIds: ["J-aaa111"],
  outcomes: [{ type: "friction", id: "F-0001" }, { type: "insight", route: "memory" }, { type: "dropped", reason: "duplicate" }],
};



test("long valid flow-session branches derive a bounded deterministic writer", async () => {
  const slug = "a".repeat(48);
  const branch = `auto/session-261223-01-${slug}`;
  const io = {
    exec: async () => ({ exitCode: 0, stdout: `${branch}\n`, stderr: "" }),
  } as unknown as WorkspaceIO;
  const first = await resolveJotWriter(root, undefined, io);
  const second = await resolveJotWriter(root, undefined, io);
  expect(first).toBe(second);
  expect(first).toMatch(JOT_WRITER_PATTERN);
  expect(first!.length).toBeLessThanOrEqual(63);
  expect(first).not.toBe(`auto-session-261223-01-${slug}`);
});

test("writer commands declare FORGE_JOT_WRITER as optional registry env metadata", async () => {
  const module = await createForgeFrictionModule();
  for (const name of ["friction.jot", "friction.harvest.receipt"]) {
    const command = module.commands.find((entry) => entry.name === name);
    expect(command?.envInputs).toContainEqual({ name: "FORGE_JOT_WRITER", required: false });
  }
});

describe("forge/jot-journal@1 transport", () => {
  test("append validates before writing and refuses invalid lines without creating a file", async () => {
    await expect(appendJotJournalLine(root, { ...jot, writer: "UPPER" }, ambientIo)).rejects.toThrow(/writer/);
    await expect(fs.stat(path.join(root, ".agents", "jots"))).rejects.toMatchObject({ code: "ENOENT" });
    await appendJotJournalLine(root, jot, ambientIo);
    const text = await fs.readFile(path.join(root, ".agents", "jots", "direct-main.ndjson"), "utf8");
    expect(text.endsWith("\n")).toBe(true);
    expect(JSON.parse(text)).toEqual(jot);
  });

  test("receipt validation binds derived count, unique jot ids, and closed outcome vocabulary", async () => {
    expect(validateJotJournalLine({ ...receipt, jotsProcessed: 2 }).line).toBeUndefined();
    expect(validateJotJournalLine({ ...receipt, jotIds: ["J-aaa111", "J-aaa111"], jotsProcessed: 2 }).line).toBeUndefined();
    expect(validateJotJournalLine({ ...receipt, outcomes: [{ type: "dropped", reason: "boring" }] }).line).toBeUndefined();
    expect(validateJotJournalLine(receipt).line).toMatchObject({ kind: "triage", jotsProcessed: 1 });
  });

  test("unknown kinds name the offending kind in the schema diagnostic", async () => {
    const result = validateJotJournalLine({ ...jot, kind: "epiphany" });
    expect(result.line).toBeUndefined();
    expect(result.issues[0]?.message).toContain('"epiphany"');
    expect(result.issues[0]?.message).toContain("jot|triage");
  });

  test("tolerant read skips malformed and schema-invalid lines while preserving valid earlier lines", async () => {
    await fs.mkdir(path.join(root, ".agents", "jots"), { recursive: true });
    const file = path.join(root, ".agents", "jots", "direct-main.ndjson");
    await fs.writeFile(file, [
      JSON.stringify(jot),
      "{not-json",
      JSON.stringify({ ...jot, jotId: "J-bbb222", pain: undefined }),
      JSON.stringify({ ...jot, jotId: "J-ccc333", at: "2026-12-23T03:00:00.000Z" }),
    ].join("\n") + "\n");
    const read = await readJotJournals(root, ambientIo);
    expect(read.entries.map((entry) => entry.line.kind === "jot" ? entry.line.jotId : "")).toEqual(["J-aaa111", "J-ccc333"]);
    expect(read.malformedLines).toBe(1);
    expect(read.schemaInvalidLines).toBe(1);
  });


  test("a JSON-parseable unterminated final line is crash residue, not a valid observation", async () => {
    await fs.mkdir(path.join(root, ".agents", "jots"), { recursive: true });
    const file = path.join(root, ".agents", "jots", "direct-main.ndjson");
    await fs.writeFile(file, `${JSON.stringify(jot)}\n${JSON.stringify({ ...jot, jotId: "J-tail01", at: "2026-12-23T03:00:00.000Z" })}`);
    const read = await readJotJournals(root, ambientIo);
    expect(read.entries).toHaveLength(1);
    expect(read.entries[0]?.line).toMatchObject({ jotId: "J-aaa111" });
    expect(read.truncatedTail).toBe(true);
    expect(read.malformedLines).toBe(0);
  });

  test("friction.jot appends one validated line and dry-run writes nothing", async () => {
    const dry = await runFrictionJot({ argv: [], flags: { writer: "direct-main", pain: "first pain", "dry-run": true, at: jot.at, "jot-id": jot.jotId } }, ctx());
    expect(dry.exitCode).toBe(0);
    expect(dry.data?.dryRun).toBe(true);
    await expect(fs.stat(path.join(root, ".agents", "jots"))).rejects.toMatchObject({ code: "ENOENT" });
    const result = await runFrictionJot({ argv: [], flags: { writer: "direct-main", pain: "first pain", at: jot.at, "jot-id": jot.jotId } }, ctx());
    expect(result.exitCode).toBe(0);
    const read = await readJotJournals(root, ambientIo);
    expect(read.entries).toHaveLength(1);
    expect(read.entries[0]?.line).toMatchObject({ ...jot, pain: "first pain" });
  });

  test("friction.harvest.receipt appends exactly one validated receipt per invocation", async () => {
    const first = await runHarvestReceipt({ argv: [], flags: { writer: "direct-main", boundary: "flow.integrate", "jot-id": "J-aaa111", outcome: ["friction:F-0001", "insight:memory", "dropped:duplicate"], at: receipt.at } }, ctx());
    expect(first.exitCode).toBe(0);
    const second = await runHarvestReceipt({ argv: [], flags: { writer: "direct-main", boundary: "flow.integrate", "jot-id": "J-aaa111", outcome: ["friction:F-0001", "insight:memory", "dropped:duplicate"], at: receipt.at } }, ctx());
    expect(second.exitCode).toBe(0);
    const read = await readJotJournals(root, ambientIo);
    const receipts = read.entries.filter((entry) => entry.line.kind === "triage");
    expect(receipts).toHaveLength(2);
    expect(receipts[0]?.line).toMatchObject({ jotsProcessed: 1, jotIds: ["J-aaa111"] });
  });
});
