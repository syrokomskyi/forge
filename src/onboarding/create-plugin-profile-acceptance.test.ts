/*
<MODULE_CONTRACT>
<purpose>RFC-0026 acceptance probes AC-2, AC-4, AC-6, AC-8, AC-9: the end-to-end
consumer path — fixture-registry resolution against locally packed tarballs carrying
the REAL plugin profile files, scaffold, install, gates. Never live npm for the
resolution path (the fixture registry serves plugin packuments; passthrough only
covers the install surface the consumer's real npm would serve).</purpose>
<non-goals>
  <item>Not a substitute for the refusal probes (AC-1/3/5/7 live in create-plugin-profile-refusals.test.ts).</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0026: acceptance probes — AC-9/AC-8 static profile+doc assertions, AC-6 typescript e2e, AC-2 astro e2e with gates.</item>
</CHANGE_SUMMARY>
*/

import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { mkdtempSync, readFileSync, existsSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { runCreate } from "./create.ts";
import { loadStackProfile } from "../profiles/stack-profile.ts";
import { startFixtureRegistry, type FixtureRegistry } from "./fixture-registry.ts";
import type { ForgeRuntimeContext } from "../types.ts";
import { resolveSpawnPlan } from "../utils/spawn.ts";

const FORGE_ROOT = path.join(import.meta.dirname, "..", "..");
const REPO_ROOT = path.join(FORGE_ROOT, "..", "..");

// The AC-9/AC-6 suites read sibling plugin packages at REPO_ROOT — a tree
// that exists only in the authoring monorepo. The discriminating property is
// the pnpm workspace root marker: a clone sitting at a packages/-shaped path
// (exactly how local extract mirrors are laid out) positionally mimics the
// monorepo and would false-pass or throw at collection time.
const isMonorepoLayout = existsSync(path.join(REPO_ROOT, "pnpm-workspace.yaml"));

function createContext(root: string): ForgeRuntimeContext {
  const sink = (_msg: string, _details?: unknown): void => {};
  return {
    workspaceRoot: root,
    forgeRoot: FORGE_ROOT,
    logger: { section: sink, info: sink, warn: sink, error: sink, success: sink },
    dryRun: false,
    outputFormat: "json",
  };
}

/** Read the real plugin profile + manifest into fixture tarball files. */
function realPluginFiles(pkg: string, profileRel: string): Record<string, string> {
  const dir = path.join(REPO_ROOT, "packages", pkg);
  const files: Record<string, string> = {
    "forge.plugin.yaml": readFileSync(path.join(dir, "forge.plugin.yaml"), "utf8"),
    "package.json": JSON.stringify({ name: `@warpgogol/${pkg}`, version: "0.0.0", type: "module" }),
  };
  files[profileRel] = readFileSync(path.join(dir, profileRel), "utf8");
  return files;
}

// ---------------------------------------------------------------------------
// AC-9: the astro-site profile content contract (static, offline)
// ---------------------------------------------------------------------------
describe.skipIf(!isMonorepoLayout)("AC-9: astro-site profile contents", () => {
  // Lazy: the sibling profile read must not execute at collection time —
  // in the extracted standalone the path does not exist and a throw there
  // would fail the whole file before any skip applies.
  let cachedProfile: ReturnType<typeof loadStackProfile> | undefined;
  const profile = () => (cachedProfile ??= loadStackProfile(path.join(REPO_ROOT, "packages", "forge-astro", "profiles", "astro-site.yaml")));
  const file = (p: string) => profile().workspace.files.find((f) => f.path === p)?.content ?? "";

  it("scaffolds sitemap and mdx integrations in astro.config.ts", () => {
    const astro = file("astro.config.ts");
    expect(astro).toContain("@astrojs/sitemap");
    expect(astro).toContain("@astrojs/mdx");
    expect(astro).toMatch(/site:\s*"https?:\/\//);
    expect(astro).toMatch(/output:/);
  });

  it("wires a typed content collection with one example docs entry", () => {
    const cc = file("src/content.config.ts");
    expect(cc).toContain("defineCollection");
    expect(cc).toContain("z.object");
    expect(cc).toContain("astro/loaders");
    const example = file("src/content/docs/welcome.md");
    expect(example).toContain("title:");
    expect(example).toContain("description:");
  });

  it("ships plain-CSS design tokens and no CSS framework", () => {
    const tokens = file("src/styles/tokens.css");
    expect(tokens).toContain("--color-");
    const allContent = profile().workspace.files.map((f) => f.content).join("\n");
    expect(allContent).not.toContain("tailwind");
    const installLine = profile().install.join(" ");
    expect(installLine).not.toContain("tailwind");
  });

  it("ships a removable documented GitHub Pages deploy workflow", () => {
    const deploy = file(".github/workflows/deploy.yml");
    expect(deploy).toContain("deploy-pages");
    expect(deploy).toContain("REMOVABLE");
    const ci = file(".github/workflows/ci.yml");
    expect(ci).toContain("astro.config.validate");
    expect(ci).toContain("astro.content-collections.validate");
    expect(ci).toContain("pnpm check");
  });

  it("is strictest-TypeScript and vitest-wired", () => {
    expect(file("tsconfig.base.json")).toContain("astro/tsconfigs/strictest");
    expect(file("tests/example.test.ts")).toContain("vitest");
  });
});

// ---------------------------------------------------------------------------
// AC-8: reference document truthfulness (static, offline)
// ---------------------------------------------------------------------------
describe("AC-8: docs/reference/stack-profiles.md", () => {
  const doc = readFileSync(path.join(FORGE_ROOT, "docs", "reference", "stack-profiles.md"), "utf8");

  it("documents the qualified syntax and the CREATE-PROFILE-03 refusal", () => {
    expect(doc).toContain("forge-astro/astro-site");
    expect(doc).toContain("CREATE-PROFILE-03");
  });

  it("documents the per-profile triage dispositions with removal reasons", () => {
    for (const id of ["knowledge", "godot-game", "phaser-game", "site-workshop"]) {
      expect(doc).toContain(id);
    }
    expect(doc).toContain("resurrection");
    expect(doc).toContain("forge-shell");
  });
});

// ---------------------------------------------------------------------------
// AC-6 + AC-4: typescript migration e2e through the fixture registry
// ---------------------------------------------------------------------------
describe.skipIf(!isMonorepoLayout)("AC-6/AC-4: forge-typescript/typescript e2e", () => {
  let registry: FixtureRegistry;
  let projectDir: string;
  let savedEnv: string | undefined;

  beforeAll(async () => {
    registry = await startFixtureRegistry(
      [
        {
          npmName: "@warpgogol/forge-typescript",
          versions: [{ version: "1.0.3", files: realPluginFiles("forge-typescript", "profiles/typescript.yaml") }],
        },
      ],
      { passthroughToRealNpm: true },
    );
    savedEnv = process.env.npm_config_registry;
    process.env.npm_config_registry = registry.baseUrl;

    projectDir = mkdtempSync(path.join(tmpdir(), "forge-ac6-"));
    const result = await runCreate(
      { argv: [], flags: { "in-place": true, "no-flow": true, profile: "forge-typescript/typescript", name: "ac6-probe" } },
      createContext(projectDir),
    );
    expect(result.exitCode).toBe(0);
  }, 600000);

  afterAll(async () => {
    if (savedEnv === undefined) delete process.env.npm_config_registry;
    else process.env.npm_config_registry = savedEnv;
    await registry.close();
    rmSync(projectDir, { recursive: true, force: true });
  });

  it("AC-6: scaffolded project carries no werkstatt references", () => {
    const scan = (rel: string): string => (existsSync(path.join(projectDir, rel)) ? readFileSync(path.join(projectDir, rel), "utf8") : "");
    for (const rel of ["package.json", "forge.yaml", "tsconfig.base.json", "pnpm-workspace.yaml"]) {
      const content = scan(rel);
      expect(content, `${rel} must not reference werkstatt`).not.toContain("werkstatt-engine");
      expect(content, `${rel} must not reference werkstatt`).not.toContain("werkstatt-typescript");
    }
    // No scaffolded file at any depth may reference the retired packages.
    // Scope note: `.agents/skills` is excluded — that layer is forge's own
    // byte-identical canonical skill sync (orthogonal machinery, identical in
    // every forge-governed project including forge itself); AC-6 judges what
    // the typescript PROFILE authors. The skill pack's historical v9-prose
    // purge is a separate sweep outside RFC-0026.
    const walk = (dir: string, depth = 0): string[] => {
      if (depth > 3) return [];
      const out: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        if (depth === 0 && entry.name === ".agents") continue;
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(abs, depth + 1));
        else out.push(abs);
      }
      return out;
    };
    for (const abs of walk(projectDir)) {
      const content = readFileSync(abs, "utf8");
      expect(content, `${path.relative(projectDir, abs)} references a retired package`).not.toMatch(/werkstatt-engine|werkstatt-typescript/);
    }
  });

  it("AC-4: package.json pins the exact resolved plugin version", () => {
    const pkg = JSON.parse(readFileSync(path.join(projectDir, "package.json"), "utf8"));
    expect(pkg.devDependencies?.["@warpgogol/forge-typescript"]).toBe("1.0.3");
  });

  it("AC-4: forge.yaml carries the plugin in plugins[]", () => {
    const forgeYaml = readFileSync(path.join(projectDir, "forge.yaml"), "utf8");
    expect(forgeYaml).toContain("plugins:");
    expect(forgeYaml).toContain("@warpgogol/forge-typescript");
  });
});

// ---------------------------------------------------------------------------
// AC-2: the astro-site end-to-end probe — scaffold, install, gates green
// ---------------------------------------------------------------------------
describe("AC-2: forge-astro/astro-site end-to-end", () => {
  let registry: FixtureRegistry;
  let projectDir: string;
  let savedEnv: string | undefined;
  let createExit = -1;
  let createErrors: string[] = [];

  beforeAll(async () => {
    registry = await startFixtureRegistry(
      [
        {
          npmName: "@warpgogol/forge-astro",
          versions: [{ version: "1.0.2", files: realPluginFiles("forge-astro", "profiles/astro-site.yaml") }],
        },
      ],
      { passthroughToRealNpm: true },
    );
    savedEnv = process.env.npm_config_registry;
    process.env.npm_config_registry = registry.baseUrl;

    projectDir = mkdtempSync(path.join(tmpdir(), "forge-ac2-"));
    const result = await runCreate(
      { argv: [], flags: { "in-place": true, "no-flow": true, profile: "forge-astro/astro-site", name: "ac2-probe" } },
      createContext(projectDir),
    );
    createExit = result.exitCode ?? -1;
    createErrors = result.data?.errors ?? [];
    // Gates run against the REAL npm surface the consumer sees — the fixture
    // registry only governed the resolution path.
    if (savedEnv === undefined) delete process.env.npm_config_registry;
    else process.env.npm_config_registry = savedEnv;
  }, 600000);

  afterAll(async () => {
    await registry.close();
    rmSync(projectDir, { recursive: true, force: true });
  }, 120_000);

  function run(cmd: string, args: string[], timeout = 300000): { ok: boolean; out: string } {
    const plan = resolveSpawnPlan(cmd, args);
    const result = spawnSync(plan.command, plan.args, {
      cwd: projectDir,
      timeout,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      windowsVerbatimArguments: plan.verbatim,
    });
    const out = `${result.stdout ?? ""}\n${result.stderr ?? ""}\n${result.error?.message ?? ""}`;
    return { ok: result.error === undefined && result.status === 0, out };
  }

  it("creation succeeds with zero manual fixes", () => {
    expect(createErrors).toEqual([]);
    expect(createExit).toBe(0);
    expect(existsSync(path.join(projectDir, "astro.config.ts"))).toBe(true);
    expect(existsSync(path.join(projectDir, "src", "content.config.ts"))).toBe(true);
    expect(existsSync(path.join(projectDir, "node_modules", "astro"))).toBe(true);
  });

  it("forge validator astro.config.validate passes", () => {
    const r = run("pnpm", ["exec", "forge", "astro.config.validate"]);
    expect(r.ok, r.out).toBe(true);
  });

  it("forge validator astro.content-collections.validate passes", () => {
    const r = run("pnpm", ["exec", "forge", "astro.content-collections.validate"]);
    expect(r.ok, r.out).toBe(true);
  });

  it("forge validator ts.tsconfig.validate passes", () => {
    const r = run("pnpm", ["exec", "forge", "ts.tsconfig.validate"]);
    expect(r.ok, r.out).toBe(true);
  });

  it("astro check passes", () => {
    const r = run("pnpm", ["check"], 420000);
    expect(r.ok, r.out).toBe(true);
  });

  it("astro build passes", () => {
    const r = run("pnpm", ["build"], 420000);
    expect(r.ok, r.out).toBe(true);
    expect(existsSync(path.join(projectDir, "dist", "index.html"))).toBe(true);
  });
});
