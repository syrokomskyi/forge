/*
Plugin command metadata — a CommandModule's declarative fields (flags, IO
globs, envInputs, rules, coverage) are validated fail-closed at load, carried
into the CLI registry, and exported by forge.command.registry.export.
*/
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { buildRegistryExport } from "../os/core/handlers/command-registry-export.ts";
import {
  adaptCommand,
  loadConsumerPlugins,
  pluginMetadata,
} from "../src/sdk/cli-bridge.ts";
import { commandMetadataProblems } from "../src/sdk/command-metadata.ts";
import type { CommandModule } from "../src/sdk/types.ts";

const run = async () => ({ status: "pass" as const });

function command(extra: Partial<CommandModule>): CommandModule {
  return {
    id: "demo.cmd",
    scope: "workspace",
    description: "demo",
    run,
    ...extra,
  };
}

function consumerWith(commandSource: string): {
  root: string;
  cleanup: () => void;
} {
  const root = mkdtempSync(join(tmpdir(), "forge-plugin-metadata-"));
  const pluginDir = join(root, "tools", "meta-plugin");
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    join(pluginDir, "forge.plugin.yaml"),
    [
      "schema: forge:plugin-manifest/v1",
      "id: meta-plugin",
      "version: 1.0.0",
      'forgeRange: ">=10.0.0"',
      "capabilities:",
      "  filesystem: read",
      "registers:",
      "  commands:",
      "    - cmd.mjs",
      "",
    ].join("\n"),
  );
  writeFileSync(join(pluginDir, "cmd.mjs"), commandSource);
  writeFileSync(
    join(root, "forge.yaml"),
    "plugins:\n  - ./tools/meta-plugin\n",
  );
  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe("commandMetadataProblems", () => {
  it("accepts a command without metadata and a fully declared one", () => {
    expect(commandMetadataProblems(command({}))).toEqual([]);
    expect(
      commandMetadataProblems(
        command({
          flags: {
            id: { kind: "string", required: true, description: "System id." },
          },
          reads: ["../systems-cache/*/system-config.yaml"],
          writes: ["fleet/fleet.sites.yaml"],
          mutatesState: true,
          requiresNetwork: false,
          envInputs: [{ name: "FLEET_TOKEN", required: false }],
          contract: "fleet",
          rules: [{ id: "FLEET-CLAIMS-01", severity: "error" }],
          coverage: "operator",
          timeoutMs: 60_000,
        }),
      ),
    ).toEqual([]);
  });

  it("names every malformed field", () => {
    const problems = commandMetadataProblems(
      command({
        flags: { BadName: { kind: "number" as never, description: "" } },
        writes: ["" as string],
        envInputs: [{ name: "X" } as never],
        rules: [{ id: "lower-case", severity: "error" }],
        coverage: "nightly" as never,
        timeoutMs: -1,
      }),
    );
    const text = problems.join("\n");
    expect(text).toContain("flags.BadName is not a kebab-case flag name");
    expect(text).toContain("flags.BadName.kind");
    expect(text).toContain("flags.BadName.description is required");
    expect(text).toContain("writes must be an array of non-empty globs");
    expect(text).toContain("envInputs must be an array");
    expect(text).toContain('"lower-case" is not a rule id');
    expect(text).toContain("coverage must be one of");
    expect(text).toContain("timeoutMs must be a positive number");
  });

  it("accepts underscore rule ids and validates generates entries", () => {
    expect(
      commandMetadataProblems(
        command({
          contract: "dist",
          rules: [{ id: "DIST_MISSING", severity: "error" }],
          writes: ["public/out.json"],
          generates: [{ path: "public/out.json", phase: "on-demand" }],
        }),
      ),
    ).toEqual([]);
    expect(
      commandMetadataProblems(
        command({ generates: [{ path: "x", phase: "nightly" as never }] }),
      ).join("\n"),
    ).toContain("generates.x.phase must be one of");
    expect(pluginMetadata(command({ generates: [] }))).toEqual({
      generates: [],
    });
  });

  it("requires an explicit targeting mechanism for require-product topology", () => {
    expect(
      commandMetadataProblems(
        command({
          topology: { controlPlane: "require-product", productTargeting: "context" },
        }),
      ),
    ).toEqual([]);
    expect(
      commandMetadataProblems(
        command({ topology: { controlPlane: "require-product" } }),
      ).join("\n"),
    ).toContain("topology.productTargeting is required");
    expect(
      commandMetadataProblems(
        command({ topology: { controlPlane: "allow", productTargeting: "context" } }),
      ).join("\n"),
    ).toContain("meaningful only when controlPlane is require-product");
  });

  it("requires a contract when rules are declared", () => {
    expect(
      commandMetadataProblems(
        command({ rules: [{ id: "DEMO-01", severity: "warning" }] }),
      ),
    ).toEqual(["demo.cmd: contract is required when rules are declared"]);
  });
});

describe("plugin metadata in the CLI registry", () => {
  it("copies only declared fields — an undeclared flags map keeps the lenient parse", () => {
    expect(pluginMetadata(command({}))).toEqual({});
    expect(
      pluginMetadata(command({ writes: ["out/**"], mutatesState: true })),
    ).toEqual({
      writes: ["out/**"],
      mutatesState: true,
    });
    expect(
      pluginMetadata(
        command({
          topology: { controlPlane: "require-product", productTargeting: "context" },
        }),
      ),
    ).toEqual({
      topology: { controlPlane: "require-product", productTargeting: "context" },
    });
  });

  it("loads a declared command and adapts its metadata plus the registering plugin id", async () => {
    const { root, cleanup } = consumerWith(`export default {
      id: "meta.generate",
      description: "generate things",
      scope: "workspace",
      flags: { id: { kind: "string", required: true, description: "Target id." } },
      writes: ["generated/**"],
      mutatesState: true,
      contract: "meta",
      rules: [{ id: "META-01", severity: "error" }],
      async run() { return { status: "pass" }; },
    };`);
    try {
      const { plugins, report } = await loadConsumerPlugins(root);
      expect(report.failed).toEqual([]);
      const adapted = adaptCommand(
        plugins[0].commands[0],
        plugins[0].ctx,
        plugins[0].manifest.id,
      );
      expect(adapted.plugin).toBe("meta-plugin");
      expect(adapted.flags).toEqual({
        id: { kind: "string", required: true, description: "Target id." },
      });
      expect(adapted.writes).toEqual(["generated/**"]);
      expect(adapted.rules).toEqual([{ id: "META-01", severity: "error" }]);
      expect(adapted.contract).toBe("meta");
    } finally {
      cleanup();
    }
  });

  it("refuses the whole plugin when a command's metadata is malformed", async () => {
    const { root, cleanup } = consumerWith(`export default {
      id: "meta.broken",
      description: "broken",
      scope: "workspace",
      rules: [{ id: "META-01", severity: "fatal" }],
      async run() { return { status: "pass" }; },
    };`);
    try {
      const { plugins, report } = await loadConsumerPlugins(root);
      expect(plugins).toEqual([]);
      expect(report.failed).toHaveLength(1);
      expect(report.failed[0].error).toContain("declares invalid metadata");
      expect(report.failed[0].error).toContain(
        "rules.META-01.severity must be error|warning",
      );
    } finally {
      cleanup();
    }
  });
});

describe("forge.command.registry.export", () => {
  const commands = [
    {
      name: "z.core",
      description: "core",
      scope: "workspace" as const,
      provider: "workspace" as const,
      mutatesState: undefined,
    },
    {
      name: "a.plugin",
      description: "[p] x",
      scope: "workspace" as const,
      provider: "workspace" as const,
      plugin: "p",
      writes: ["x/**"],
    },
    {
      name: "h.hidden",
      description: "hidden",
      scope: "workspace" as const,
      provider: "workspace" as const,
      hidden: true,
    },
  ];

  it("sorts, drops hidden commands and undefined fields", () => {
    const exported = buildRegistryExport(commands);
    expect(exported.schema).toBe("forge/command-registry@1");
    expect(exported.commands.map((c) => c.name)).toEqual([
      "a.plugin",
      "z.core",
    ]);
    expect("mutatesState" in exported.commands[1]!).toBe(false);
  });

  it("filters to one plugin", () => {
    expect(
      buildRegistryExport(commands, { plugin: "p" }).commands.map(
        (c) => c.name,
      ),
    ).toEqual(["a.plugin"]);
  });
});
