/*
<MODULE_CONTRACT>
<purpose>Unit tests for friction.add — vocabulary gate (AC-3) — covers the friction add suite surface and its observable contract.</purpose>
<non-goals>
  <item>Not a contract source of truth — the implementation under test owns the behaviour.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1639: step 5-6 — acceptance tests, system-hub reference, regenerated manifests</item>
</CHANGE_SUMMARY>
*/

import { test, expect, describe, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import YAML from "yaml";

import type { ForgeRuntimeContext } from "../../src/types.ts";
import { gitExec, initRepo } from "../flow/tests/helpers.ts";
import { runFrictionAdd } from "./handlers/friction-add.ts";
import { FRICTION_DIR, loadFrictions } from "./store.ts";
import { ambientIo } from "../../src/utils/io.ts";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "friction-add-test-"));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function ctx(root: string): ForgeRuntimeContext {
  return {
    workspaceRoot: root,
    dryRun: false,
    outputFormat: "json",
    logger: {
      section: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
      success: () => {},
    },
  };
}

const VALID_FLAGS = {
  category: "tooling",
  signature: "gate ran twice on identical input",
  friction: "the integration gate re-ran a clean step",
  measure: "cache the gate verdict",
};

async function recordFiles(root: string): Promise<string[]> {
  const dir = path.join(root, FRICTION_DIR);
  try {
    return (await fs.readdir(dir)).filter((n) => n.endsWith(".yaml"));
  } catch {
    return [];
  }
}

describe("friction.add — vocabulary gate (AC-3)", () => {
  test("a category outside the closed catalog refuses without writing a file", async () => {
    const result = await runFrictionAdd(
      { argv: [], flags: { ...VALID_FLAGS, category: "bogus" } },
      ctx(tmpDir),
    );
    expect(result.exitCode).toBe(1);
    expect(result.data?.errors[0]?.ruleId).toBe("FRICTION-02");
    expect(await recordFiles(tmpDir)).toEqual([]);
  });

  test("a measure-kind outside the catalog refuses without writing a file", async () => {
    const result = await runFrictionAdd(
      { argv: [], flags: { ...VALID_FLAGS, "measure-kind": "bogus" } },
      ctx(tmpDir),
    );
    expect(result.exitCode).toBe(1);
    expect(await recordFiles(tmpDir)).toEqual([]);
  });
});

describe("escalation write contract", () => {
  test("rejects a prose-only escalation before writing in apply and preview", async () => {
    for (const dryRun of [false, true]) {
      const context = { ...ctx(tmpDir), dryRun };
      const result = await runFrictionAdd({ argv: [], flags: { ...VALID_FLAGS, status: "escalated", measure: "please improve this" } }, context);
      expect(result.exitCode).toBe(1);
      expect(result.data?.errors[0]?.ruleId).toBe("FRICTION-08");
      expect(await recordFiles(tmpDir)).toEqual([]);
    }
  });
  test("accepts a named mechanical obligation", async () => {
    const result = await runFrictionAdd({ argv: [], flags: { ...VALID_FLAGS, status: "escalated", measure: "Implement RFC-0040" } }, ctx(tmpDir));
    expect(result.exitCode).toBe(0);
  });
});

describe("signature normalization", () => {
  test("normalizes rule tokens in previews and persisted records", async () => {
    const flags = { ...VALID_FLAGS, signature: "FLOW-INT-14 FRICTION-08" };
    const preview = await runFrictionAdd({ argv: [], flags }, { ...ctx(tmpDir), dryRun: true });
    expect(preview.data?.candidate?.signature).toBe("flow-int-14 friction-08");
    expect(await recordFiles(tmpDir)).toEqual([]);
    const result = await runFrictionAdd({ argv: [], flags }, ctx(tmpDir));
    expect(result.exitCode).toBe(0);
    const record = YAML.parse(await fs.readFile(path.join(tmpDir, FRICTION_DIR, "F-0001.yaml"), "utf8"));
    expect(record.signature).toBe("flow-int-14 friction-08");
  });
});

describe("friction.add — write path", () => {
  test("valid input writes F-0001.yaml with the schema fields", async () => {
    const result = await runFrictionAdd(
      { argv: [], flags: { ...VALID_FLAGS, session: "s-1" } },
      ctx(tmpDir),
    );
    expect(result.exitCode).toBe(0);
    expect(result.data?.id).toBe("F-0001");
    const [file] = await recordFiles(tmpDir);
    expect(file).toBe("F-0001.yaml");
    const rec = YAML.parse(
      await fs.readFile(path.join(tmpDir, FRICTION_DIR, "F-0001.yaml"), "utf8"),
    );
    expect(rec.id).toBe("F-0001");
    expect(rec.category).toBe("tooling");
    expect(rec.status).toBe("open");
    expect(rec.recurrences).toBe(0);
    expect(rec.session).toBe("s-1");
  });

  test("--recurrence-of increments the counter without a new id", async () => {
    await runFrictionAdd({ argv: [], flags: { ...VALID_FLAGS, session: "s-1" } }, ctx(tmpDir));
    const bump = await runFrictionAdd(
      { argv: [], flags: { "recurrence-of": "F-0001" } },
      ctx(tmpDir),
    );
    expect(bump.exitCode).toBe(0);
    expect(bump.data?.recurrences).toBe(1);
    const recs = await loadFrictions(tmpDir, ambientIo);
    expect(recs).toHaveLength(1);
    expect(recs[0]?.recurrences).toBe(1);
  });
});

describe("friction.add — --level (RFC-1639 AC-5)", () => {
  test("--level folder stamps level: folder on a ledger-minted record", async () => {
    const repo = await initRepo({ prefix: "friction-level-", branch: "develop" });
    try {
      const result = await runFrictionAdd(
        { argv: [], flags: { ...VALID_FLAGS, session: "s-1", level: "folder" } },
        ctx(repo),
      );
      expect(result.exitCode).toBe(0);
      const rec = YAML.parse(
        await fs.readFile(path.join(repo, FRICTION_DIR, "F-0001.yaml"), "utf8"),
      );
      expect(rec.level).toBe("folder");
    } finally {
      await fs.rm(repo, { recursive: true, force: true });
    }
  });

  test("a level outside the catalog refuses without writing", async () => {
    const result = await runFrictionAdd(
      { argv: [], flags: { ...VALID_FLAGS, level: "global" } },
      ctx(tmpDir),
    );
    expect(result.exitCode).toBe(1);
    expect(result.data?.errors[0]?.ruleId).toBe("FRICTION-03");
    expect(await recordFiles(tmpDir)).toEqual([]);
  });

  test("records without --level omit the field (repo is the default)", async () => {
    const result = await runFrictionAdd(
      { argv: [], flags: { ...VALID_FLAGS, session: "s-1" } },
      ctx(tmpDir),
    );
    expect(result.exitCode).toBe(0);
    const rec = YAML.parse(
      await fs.readFile(path.join(tmpDir, FRICTION_DIR, "F-0001.yaml"), "utf8"),
    );
    expect(rec.level).toBeUndefined();
  });
});

describe("friction.add — concurrent ids (AC-2)", () => {
  test("two worktrees of one repo allocate different ids", async () => {
    const primary = await initRepo({ prefix: "friction-add-", branch: "develop" });
    const wt = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "friction-add-wt-")), "wt");
    const add = await gitExec(primary, ["worktree", "add", wt, "-b", "wt-branch"]);
    expect(add.exitCode).toBe(0);
    try {
      const [a, b] = await Promise.all([
        runFrictionAdd({ argv: [], flags: { ...VALID_FLAGS, session: "s-a" } }, ctx(primary)),
        runFrictionAdd({ argv: [], flags: { ...VALID_FLAGS, session: "s-b" } }, ctx(wt)),
      ]);
      expect(a.exitCode).toBe(0);
      expect(b.exitCode).toBe(0);
      expect(a.data?.id).not.toBe(b.data?.id);
      expect(await recordFiles(primary)).toEqual([`${a.data?.id}.yaml`]);
      expect(await recordFiles(wt)).toEqual([`${b.data?.id}.yaml`]);
    } finally {
      await gitExec(primary, ["worktree", "remove", "--force", wt]);
      await fs.rm(primary, { recursive: true, force: true });
    }
  }, 30_000);
});


describe("friction.add — owner routing (RFC-0028 AC-2)", () => {
  test("--owner persists the accountable product id", async () => {
    const result = await runFrictionAdd(
      { argv: [], flags: { ...VALID_FLAGS, session: "s-1", owner: "forge" } },
      ctx(tmpDir),
    );
    expect(result.exitCode).toBe(0);
    const rec = YAML.parse(
      await fs.readFile(path.join(tmpDir, FRICTION_DIR, "F-0001.yaml"), "utf8"),
    );
    expect(rec.owner).toBe("forge");
  });

  test("a non-kebab owner refuses before minting", async () => {
    const result = await runFrictionAdd(
      { argv: [], flags: { ...VALID_FLAGS, owner: "Forge_Core" } },
      ctx(tmpDir),
    );
    expect(result.exitCode).toBe(1);
    expect(result.data?.errors[0]?.ruleId).toBe("FRICTION-01");
    expect(await recordFiles(tmpDir)).toEqual([]);
  });
});

describe("friction.add preview preserves the registry and reservations", () => {
  const create = { argv: [], flags: VALID_FLAGS };
  const recur = { argv: [], flags: { "recurrence-of": "F-0001" } };

  async function fixture() {
    expect((await gitExec(tmpDir, ["init", "-b", "develop"])).exitCode).toBe(0);
    const common = await gitExec(tmpDir, ["rev-parse", "--git-common-dir"]);
    expect(common.exitCode).toBe(0);
    const ledger = path.resolve(tmpDir, common.stdout.trim(), "forge/rfc-reservations.yaml");
    const dir = path.join(tmpDir, FRICTION_DIR);
    await fs.mkdir(dir, { recursive: true });
    async function snapshot() {
      const records: Record<string, string> = {};
      for (const name of (await fs.readdir(dir)).sort()) {
        records[name] = (await fs.readFile(path.join(dir, name))).toString("base64");
      }
      const reservations = await fs.readFile(ledger, "base64").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      return { records, reservations };
    }
    return { snapshot, ledger, preview: { ...ctx(tmpDir), dryRun: true } };
  }

  test("two previews then one creation", async () => {
    const { snapshot, ledger, preview } = await fixture();
    const before = await snapshot();
    for (let i = 0; i < 2; i++) {
      const result = await runFrictionAdd(create, preview);
      expect(await snapshot()).toEqual(before);
      expect(result.exitCode).toBe(0);
      expect(result.data).toMatchObject({ id: null, file: null });
      expect(result.summary).toContain(VALID_FLAGS.signature);
    }
    expect((await runFrictionAdd(create, ctx(tmpDir))).data?.id).toBe("F-0001");
    expect(await fs.readdir(path.join(tmpDir, FRICTION_DIR))).toEqual(["F-0001.yaml"]);
    const record = YAML.parse(await fs.readFile(path.join(tmpDir, FRICTION_DIR, "F-0001.yaml"), "utf8"));
    expect(record).toMatchObject({ ...VALID_FLAGS, id: "F-0001", recurrences: 0 });
    const reservations = YAML.parse(await fs.readFile(ledger, "utf8")).reservations;
    expect(reservations).toEqual([expect.objectContaining({ kind: "friction", id: 1 })]);
  });

  test("recurrence preview then one increment", async () => {
    const { snapshot, preview } = await fixture();
    expect((await runFrictionAdd(create, ctx(tmpDir))).exitCode).toBe(0);
    const before = await snapshot();
    const result = await runFrictionAdd(recur, preview);
    expect(await snapshot()).toEqual(before);
    expect(result.data).toMatchObject({ recurrenceOf: "F-0001", recurrences: 1 });
    expect((await runFrictionAdd(recur, ctx(tmpDir))).exitCode).toBe(0);
    const record = YAML.parse(await fs.readFile(path.join(tmpDir, FRICTION_DIR, "F-0001.yaml"), "utf8"));
    expect(record).toMatchObject({ id: "F-0001", recurrences: 1 });
    expect((await snapshot()).reservations).toBe(before.reservations);
  });

  test("invalid category and missing recurrence target refuse without changes", async () => {
    const { snapshot, preview } = await fixture();
    const before = await snapshot();
    for (const input of [recur, { argv: [], flags: { ...VALID_FLAGS, category: "invalid" } }]) {
      expect((await runFrictionAdd(input, preview)).exitCode).toBe(1);
      expect(await snapshot()).toEqual(before);
    }
  });
});
