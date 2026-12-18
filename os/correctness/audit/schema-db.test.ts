/*
<MODULE_CONTRACT>
<purpose>T-0031: forge-native local schema discovery — a product with no
wrangler config declares its migration chain through forge.yaml
correctness.schemas; discovery, ordering, failure semantics, and hashing are
the wrangler pipeline's, and wrangler-based discovery is unchanged.</purpose>
<non-goals>
  <item>No git-level snapshot loading — TreeSnapshot is a plain in-memory map.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>T-0031: initial local-schema discovery coverage.</item></CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";

import { schemaHashOf } from "../../../src/correctness/schema-hash.ts";
import { closeSchemas, discoverSchemas } from "./schema-db.ts";
import type { TreeSnapshot } from "./snapshot.ts";

function snap(files: Record<string, string>): TreeSnapshot {
  return { label: "test", files: new Map(Object.entries(files)) };
}

const M1 = "CREATE TABLE owners (id TEXT PRIMARY KEY, name TEXT NOT NULL);";
const M2 = "CREATE TABLE events (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL);\nCREATE INDEX idx_events_owner ON events(owner_id);";

function runnerHash(): string {
  // The runner-side applier applies the same migration bytes in the same
  // order — the attestation hash must converge by construction.
  const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  db.exec(M1);
  db.exec(M2);
  const h = schemaHashOf(db);
  db.close();
  return h;
}

import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

describe("forge-native local schema discovery (T-0031)", () => {
  it("discovers a declared migration chain without any wrangler config", () => {
    const s = snap({
      "forge.yaml": [
        "correctness:",
        "  schemas:",
        "    - name: steward",
        "      migrationsDir: apps/api/migrations",
      ].join("\n"),
      "apps/api/migrations/0001_owners.sql": M1,
      "apps/api/migrations/0002_events.sql": M2,
    });
    const d = discoverSchemas(s);
    try {
      expect(d.failures).toEqual([]);
      expect(d.schemas).toHaveLength(1);
      expect(d.schemas[0]!.name).toBe("steward");
      expect(d.schemas[0]!.configFile).toBe("forge.yaml");
      expect(d.schemas[0]!.migrations).toEqual([
        "apps/api/migrations/0001_owners.sql",
        "apps/api/migrations/0002_events.sql",
      ]);
      expect(d.schemas[0]!.tables.has("owners")).toBe(true);
      expect(d.schemas[0]!.tables.has("events")).toBe(true);
      expect(schemaHashOf(d.schemas[0]!.db)).toBe(runnerHash());
    } finally {
      closeSchemas(d);
    }
  });

  it("applies migrations in filename order, not declaration or key order", () => {
    const s = snap({
      "forge.yaml": "correctness:\n  schemas:\n    - name: x\n      migrationsDir: m\n",
      "m/0002_b.sql": "CREATE TABLE b (id TEXT);",
      "m/0001_a.sql": "CREATE TABLE a (id TEXT);",
    });
    const d = discoverSchemas(s);
    try {
      expect(d.schemas[0]!.migrations).toEqual(["m/0001_a.sql", "m/0002_b.sql"]);
    } finally {
      closeSchemas(d);
    }
  });

  it("leaves wrangler discovery byte-identical when both declarations exist", () => {
    const s = snap({
      "forge.yaml": "correctness:\n  schemas:\n    - name: local\n      migrationsDir: m\n",
      "m/0001_a.sql": M1,
      "apps/svc/wrangler.jsonc": JSON.stringify({
        d1_databases: [{ database_name: "remote", migrations_dir: "migrations" }],
      }),
      "apps/svc/migrations/0001_r.sql": "CREATE TABLE r (id TEXT);",
    });
    const d = discoverSchemas(s);
    try {
      const names = d.schemas.map((x) => x.name).sort();
      expect(names).toEqual(["local", "remote"]);
      const remote = d.schemas.find((x) => x.name === "remote")!;
      expect(remote.packageDir).toBe("apps/svc");
      expect(remote.tables.has("r")).toBe(true);
    } finally {
      closeSchemas(d);
    }
  });

  it("invents no schema when neither wrangler nor a declaration exists", () => {
    const d = discoverSchemas(snap({ "apps/api/migrations/0001.sql": M1 }));
    try {
      expect(d.schemas).toEqual([]);
      expect(d.failures).toEqual([]);
    } finally {
      closeSchemas(d);
    }
  });

  it("reports malformed declarations as config failures", () => {
    const d = discoverSchemas(
      snap({ "forge.yaml": "correctness:\n  schemas:\n    - name: only-name\n" }),
    );
    try {
      expect(d.schemas).toEqual([]);
      expect(d.failures).toHaveLength(1);
      expect(d.failures[0]!.kind).toBe("config");
    } finally {
      closeSchemas(d);
    }
  });

  it("reports a failing migration instead of a partial schema", () => {
    const d = discoverSchemas(
      snap({
        "forge.yaml": "correctness:\n  schemas:\n    - name: x\n      migrationsDir: m\n",
        "m/0001.sql": "CREATE TABLE ok (id TEXT);",
        "m/0002.sql": "INSERT INTO missing VALUES (1);",
      }),
    );
    try {
      expect(d.schemas).toEqual([]);
      expect(d.failures.some((f) => f.kind === "migration" && f.migration === "m/0002.sql")).toBe(
        true,
      );
    } finally {
      closeSchemas(d);
    }
  });
});
