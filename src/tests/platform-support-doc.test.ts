/*
<MODULE_CONTRACT>
<purpose>RFC-0072: validates the shipped forge/platform-support@1 reference document as a machine-checkable certification inventory, including exact command-family coverage from the live standalone registry.</purpose>
<non-goals>
  <item>Does not certify Windows behavior; certification requires the child-RFC Windows CI evidence named by the inventory rows.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0072: initial platform-support inventory parser and schema/coverage ratchet.</item>
</CHANGE_SUMMARY>
*/

// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";

import { loadForgeCommandModules } from "../command-modules.ts";

type InventoryRow = {
  family?: unknown;
  commands?: unknown;
  tier?: unknown;
  status?: unknown;
  "certified-by"?: unknown;
  refuses?: unknown;
  evidence?: unknown;
  remediation?: unknown;
};

type Inventory = {
  schema?: unknown;
  families?: unknown;
};

const docPath = fileURLToPath(new URL("../../docs/reference/platform-support.md", import.meta.url));

function extractInventoryBlock(markdown: string): string {
  const matches = [...markdown.matchAll(/```yaml\n([\s\S]*?)\n```/g)].filter((m) =>
    m[1]!.includes("schema: forge/platform-support@1"),
  );
  if (matches.length !== 1) {
    throw new Error(`platform-support certification inventory must appear exactly once; found ${matches.length}`);
  }
  return matches[0]![1]!;
}

function validateInventory(inv: Inventory, exportedCommands: readonly string[]): string[] {
  const errors: string[] = [];
  if (inv.schema !== "forge/platform-support@1") errors.push("schema must be forge/platform-support@1");
  if (!Array.isArray(inv.families)) {
    errors.push("families must be an array");
    return errors;
  }

  const liveByFamily = new Map<string, string[]>();
  for (const command of exportedCommands) {
    const family = command.split(".")[0]!;
    liveByFamily.set(family, [...(liveByFamily.get(family) ?? []), command]);
  }
  const rows = inv.families as InventoryRow[];
  const covered = new Map<string, number>();

  for (const [index, row] of rows.entries()) {
    const label = `row ${index} (${String(row.family ?? "<missing>")})`;
    if (typeof row.family !== "string" || row.family.length === 0) {
      errors.push(`${label}: family must be a non-empty string`);
      continue;
    }
    const familyCommands = liveByFamily.get(row.family);
    if (!familyCommands) {
      errors.push(`${label}: inventory covers unknown command family: ${row.family}`);
      continue;
    }
    if (!Array.isArray(row.commands)) {
      errors.push(`${label}: commands must be an array`);
      continue;
    }
    if (!["Tier-U", "Tier-G", "Tier-D"].includes(String(row.tier))) {
      errors.push(`${label}: tier must be Tier-U, Tier-G, or Tier-D`);
    }
    if (!["certified", "refuses"].includes(String(row.status))) {
      errors.push(`${label}: status must be certified or refuses`);
    }

    const rowCommands = row.commands.length === 0 ? familyCommands : row.commands;
    for (const command of rowCommands) {
      if (typeof command !== "string" || command.length === 0) {
        errors.push(`${label}: explicit command entries must be non-empty strings`);
        continue;
      }
      if (!command.startsWith(`${row.family}.`)) {
        errors.push(`${label}: command ${command} does not belong to family ${row.family}`);
        continue;
      }
      if (!familyCommands.includes(command)) {
        errors.push(`${label}: command ${command} is not exported by the live standalone registry`);
        continue;
      }
      const key = `${row.family}\u0000${command}`;
      const prior = covered.get(key);
      if (prior !== undefined) errors.push(`${label}: command ${command} is already covered by row ${prior}`);
      else covered.set(key, index);
    }

    const certifiedBy = row["certified-by"];
    const refuses = row.refuses;
    const hasCertifiedBy = typeof certifiedBy === "string" && /^RFC-\d{4}$/.test(certifiedBy);
    const hasRefuses = typeof refuses === "string" && refuses.startsWith("WIN32-");
    if (hasCertifiedBy && hasRefuses) errors.push(`${label}: certified-by and refuses are mutually exclusive`);
    if (row.status === "certified") {
      if (!hasCertifiedBy) errors.push(`${label}: certified row requires certified-by: RFC-NNNN`);
      if (typeof row.evidence !== "object" || row.evidence === null) {
        errors.push(`${label}: certified row requires concrete evidence`);
      } else {
        const evidence = row.evidence as Record<string, unknown>;
        for (const key of ["kind", "workflow", "run-id", "commit"]) {
          if (typeof evidence[key] !== "string" || evidence[key] === "") {
            errors.push(`${label}: certified evidence requires non-empty ${key}`);
          }
        }
      }
    }
    if (row.status === "refuses") {
      if (!hasRefuses) errors.push(`${label}: refuses row requires refuses: WIN32-*`);
      if (certifiedBy !== null) errors.push(`${label}: refuses row must carry certified-by: null`);
      if (row.evidence !== null) errors.push(`${label}: refuses row must carry evidence: null`);
      if (typeof row.remediation !== "string" || row.remediation.length === 0) {
        errors.push(`${label}: refuses row requires remediation`);
      }
    }
  }

  for (const [family, commands] of [...liveByFamily.entries()].sort()) {
    const uncovered = commands.filter((command) => !covered.has(`${family}\u0000${command}`));
    if (uncovered.length === commands.length) errors.push(`exported command family is uncovered: ${family}`);
    else for (const command of uncovered) errors.push(`exported command is uncovered: ${command}`);
  }
  return errors;
}

async function liveCommands(): Promise<string[]> {
  const modules = await loadForgeCommandModules();
  return [...new Set(modules.flatMap((m) => m.commands.map((c) => c.name)).sort())];
}

describe("platform-support reference document (RFC-0072)", () => {
  test("real document carries the required policy literals", () => {
    const markdown = readFileSync(docPath, "utf8");
    for (const literal of [
      "forge/platform-support@1",
      "Tier-U",
      "Tier-G",
      "Tier-D",
      "WIN32-",
      "POSIX-only-surfaces-must-refuse",
      "RFC-0075",
      "## Certification",
    ]) {
      expect(markdown, `platform-support.md is missing required literal ${literal}`).toContain(literal);
    }
  });

  test("real certification inventory parses and covers every live command family exactly once", async () => {
    const markdown = readFileSync(docPath, "utf8");
    const inv = parseYaml(extractInventoryBlock(markdown)) as Inventory;
    const commands = await liveCommands();
    expect(validateInventory(inv, commands)).toEqual([]);
  });

  test("validator rejects a certified row without concrete Windows evidence", async () => {
    const commands = await liveCommands();
    const families = [...new Set(commands.map((command) => command.split(".")[0]!))];
    const inv: Inventory = {
      schema: "forge/platform-support@1",
      families: families.map((family, index) => ({
        family,
        commands: [],
        tier: "Tier-U",
        status: index === 0 ? "certified" : "refuses",
        "certified-by": index === 0 ? "RFC-0073" : null,
        refuses: index === 0 ? null : "WIN32-CERTIFICATION-PENDING",
        evidence: null,
        remediation: index === 0 ? null : "Use WSL or wait for certification.",
      })),
    };
    const errors = validateInventory(inv, commands);
    expect(errors.some((e) => e.includes("certified row requires concrete evidence"))).toBe(true);
  });

  test("validator rejects an uncovered live command family", async () => {
    const commands = await liveCommands();
    const families = [...new Set(commands.map((command) => command.split(".")[0]!))];
    const omitted = families[0]!;
    const inv: Inventory = {
      schema: "forge/platform-support@1",
      families: families.slice(1).map((family) => ({
        family,
        commands: [],
        tier: "Tier-U",
        status: "refuses",
        "certified-by": null,
        refuses: "WIN32-CERTIFICATION-PENDING",
        evidence: null,
        remediation: "Use WSL or wait for certification.",
      })),
    };
    expect(validateInventory(inv, commands)).toContain(`exported command family is uncovered: ${omitted}`);
  });
});
