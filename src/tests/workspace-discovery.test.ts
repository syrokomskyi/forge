/*
<MODULE_CONTRACT>
<purpose>
Unit tests for workspace discovery covering its documented public contract and regression-sensitive edge cases.
</purpose>
<non-goals>
  <item>Not a contract source of truth — the module under test owns the authoritative behavior; fixtures are minimal scaffolding only.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0611: initial workspace discovery tests.</item>
  <item>F-0072: governed flow worktree siblings are skipped.</item>
</CHANGE_SUMMARY>
*/

import { test, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverWorkspaces, detectWorkspaceType } from "../onboarding/workspace-discovery.ts";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "ws-discovery-test-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

test("detectWorkspaceType returns null for directory without package.json", () => {
  expect(detectWorkspaceType(tempDir)).toBeNull();
});

test("detectWorkspaceType returns package for directory with only package.json", async () => {
  await writeFile(join(tempDir, "package.json"), "{}");
  expect(detectWorkspaceType(tempDir)).toBe("package");
});

test("detectWorkspaceType returns app for directory with astro.config.mjs", async () => {
  await writeFile(join(tempDir, "package.json"), "{}");
  await writeFile(join(tempDir, "astro.config.mjs"), "export default {}");
  expect(detectWorkspaceType(tempDir)).toBe("app");
});

test("detectWorkspaceType returns app for directory with astro.config.ts", async () => {
  await writeFile(join(tempDir, "package.json"), "{}");
  await writeFile(join(tempDir, "astro.config.ts"), "export default {}");
  expect(detectWorkspaceType(tempDir)).toBe("app");
});

test("detectWorkspaceType returns service for directory with Dockerfile", async () => {
  await writeFile(join(tempDir, "package.json"), "{}");
  await writeFile(join(tempDir, "Dockerfile"), "FROM node:20");
  expect(detectWorkspaceType(tempDir)).toBe("service");
});

test("detectWorkspaceType returns service for directory with service.config.yaml", async () => {
  await writeFile(join(tempDir, "package.json"), "{}");
  await writeFile(join(tempDir, "service.config.yaml"), "name: test");
  expect(detectWorkspaceType(tempDir)).toBe("service");
});

test("detectWorkspaceType app takes precedence over service", async () => {
  await writeFile(join(tempDir, "package.json"), "{}");
  await writeFile(join(tempDir, "astro.config.mjs"), "export default {}");
  await writeFile(join(tempDir, "Dockerfile"), "FROM node:20");
  expect(detectWorkspaceType(tempDir)).toBe("app");
});

test("discoverWorkspaces finds nested workspace directories", async () => {
  await mkdir(join(tempDir, "packages", "my-pkg"), { recursive: true });
  await writeFile(join(tempDir, "packages", "my-pkg", "package.json"), "{}");

  await mkdir(join(tempDir, "apps", "my-app"), { recursive: true });
  await writeFile(join(tempDir, "apps", "my-app", "package.json"), "{}");
  await writeFile(join(tempDir, "apps", "my-app", "astro.config.mjs"), "export default {}");

  await mkdir(join(tempDir, "services", "my-svc"), { recursive: true });
  await writeFile(join(tempDir, "services", "my-svc", "package.json"), "{}");
  await writeFile(join(tempDir, "services", "my-svc", "Dockerfile"), "FROM node:20");

  const workspaces = discoverWorkspaces(tempDir);

  expect(workspaces).toHaveLength(3);
  const paths = workspaces.map((w) => w.path);
  expect(paths).toContain("packages/my-pkg");
  expect(paths).toContain("apps/my-app");
  expect(paths).toContain("services/my-svc");

  const pkg = workspaces.find((w) => w.path === "packages/my-pkg");
  expect(pkg?.type).toBe("package");
  expect(pkg?.hasAgentsMd).toBe(false);

  const app = workspaces.find((w) => w.path === "apps/my-app");
  expect(app?.type).toBe("app");

  const svc = workspaces.find((w) => w.path === "services/my-svc");
  expect(svc?.type).toBe("service");
});

test("discoverWorkspaces skips node_modules, .git, dist, .turbo, .cache, .agents", async () => {
  for (const skip of ["node_modules", ".git", "dist", ".turbo", ".cache", ".agents"]) {
    await mkdir(join(tempDir, skip, "sub"), { recursive: true });
    await writeFile(join(tempDir, skip, "sub", "package.json"), "{}");
  }

  const workspaces = discoverWorkspaces(tempDir);
  expect(workspaces).toHaveLength(0);
});

test("F-0072: discoverWorkspaces skips governed flow worktree siblings", async () => {
  for (const name of [
    "alpha@auto-session-261223-01-work",
    "alpha@auto-task-261223-01-work",
    "alpha@auto-fix-261223-01-work",
  ]) {
    await mkdir(join(tempDir, "products", name, "packages", "foreign"), { recursive: true });
    await writeFile(join(tempDir, "products", name, "packages", "foreign", "package.json"), "{}");
  }
  await mkdir(join(tempDir, "products", "alpha", "packages", "real"), { recursive: true });
  await writeFile(join(tempDir, "products", "alpha", "packages", "real", "package.json"), "{}");

  const paths = discoverWorkspaces(tempDir).map((w) => w.path);
  expect(paths).toContain("products/alpha/packages/real");
  expect(paths.some((path) => path.includes("@auto-"))).toBe(false);
});

test("discoverWorkspaces skips missions, test-fixtures, .stryker-tmp", async () => {
  // Pipeline-managed workpieces/archives, fixture workshops, and mutation-testing
  // sandboxes are not project workspaces — their AGENTS.md is owned elsewhere.
  for (const skip of ["missions", "test-fixtures", ".stryker-tmp"]) {
    await mkdir(join(tempDir, skip, "sub"), { recursive: true });
    await writeFile(join(tempDir, skip, "sub", "package.json"), "{}");
  }

  const workspaces = discoverWorkspaces(tempDir);
  expect(workspaces).toHaveLength(0);
});

// RFC-1150: consumer-declared exclusions (bindings.workspaces.skipDirs)

test("discoverWorkspaces honors extraSkipDirs for consumer artifact dirs", async () => {
  await mkdir(join(tempDir, "builds", "out"), { recursive: true });
  await writeFile(join(tempDir, "builds", "out", "package.json"), "{}");
  await mkdir(join(tempDir, "packages", "real-pkg"), { recursive: true });
  await writeFile(join(tempDir, "packages", "real-pkg", "package.json"), "{}");

  const without = discoverWorkspaces(tempDir);
  // ws.path is a repo-relative logical path — forward slashes on all platforms.
  expect(without.map((w) => w.path)).toContain("builds/out");

  const withSkip = discoverWorkspaces(tempDir, undefined, ["builds"]);
  expect(withSkip.map((w) => w.path)).not.toContain("builds/out");
  expect(withSkip.map((w) => w.path)).toContain("packages/real-pkg");
});

test("discoverWorkspaces detects generated AGENTS.md", async () => {
  await mkdir(join(tempDir, "packages", "my-pkg"), { recursive: true });
  await writeFile(join(tempDir, "packages", "my-pkg", "package.json"), "{}");
  await writeFile(
    join(tempDir, "packages", "my-pkg", "AGENTS.md"),
    "<!--\n  GENERATED. Do not change this line unless the file contains project specific changes.\n-->\n# Agent Guide\n",
  );

  const workspaces = discoverWorkspaces(tempDir);
  expect(workspaces).toHaveLength(1);
  expect(workspaces[0].hasAgentsMd).toBe(true);
  expect(workspaces[0].isGenerated).toBe(true);
});

test("discoverWorkspaces detects hand-written AGENTS.md", async () => {
  await mkdir(join(tempDir, "packages", "my-pkg"), { recursive: true });
  await writeFile(join(tempDir, "packages", "my-pkg", "package.json"), "{}");
  await writeFile(join(tempDir, "packages", "my-pkg", "AGENTS.md"), "# My custom guide\n");

  const workspaces = discoverWorkspaces(tempDir);
  expect(workspaces).toHaveLength(1);
  expect(workspaces[0].hasAgentsMd).toBe(true);
  expect(workspaces[0].isGenerated).toBe(false);
});

test("discoverWorkspaces returns empty for project with no workspaces", () => {
  const workspaces = discoverWorkspaces(tempDir);
  expect(workspaces).toHaveLength(0);
});

test("discoverWorkspaces honors pnpm workspace package boundaries", async () => {
  await writeFile(join(tempDir, "pnpm-workspace.yaml"), 'packages:\n  - "packages/*"\n');
  await mkdir(join(tempDir, "packages", "real-pkg"), { recursive: true });
  await writeFile(join(tempDir, "packages", "real-pkg", "package.json"), "{}");
  await mkdir(join(tempDir, "packages", "real-pkg", "tests", "fixture"), { recursive: true });
  await writeFile(join(tempDir, "packages", "real-pkg", "tests", "fixture", "package.json"), "{}");
  await mkdir(join(tempDir, ".forge-selfhost"), { recursive: true });
  await writeFile(join(tempDir, ".forge-selfhost", "package.json"), "{}");

  const workspaces = discoverWorkspaces(tempDir);

  expect(workspaces.map((w) => w.path)).toEqual(["packages/real-pkg"]);
});

test("discoverWorkspaces honors negative workspace patterns", async () => {
  await writeFile(join(tempDir, "pnpm-workspace.yaml"), 'packages:\n  - "packages/*"\n  - "!packages/experimental"\n');
  await mkdir(join(tempDir, "packages", "real-pkg"), { recursive: true });
  await writeFile(join(tempDir, "packages", "real-pkg", "package.json"), "{}");
  await mkdir(join(tempDir, "packages", "experimental"), { recursive: true });
  await writeFile(join(tempDir, "packages", "experimental", "package.json"), "{}");

  const workspaces = discoverWorkspaces(tempDir);

  expect(workspaces.map((w) => w.path)).toEqual(["packages/real-pkg"]);
});

test("discoverWorkspaces honors package.json workspace package boundaries", async () => {
  await writeFile(
    join(tempDir, "package.json"),
    JSON.stringify({ workspaces: { packages: ["apps/*"] } }),
  );
  await mkdir(join(tempDir, "apps", "real-app"), { recursive: true });
  await writeFile(join(tempDir, "apps", "real-app", "package.json"), "{}");
  await mkdir(join(tempDir, "packages", "not-a-member"), { recursive: true });
  await writeFile(join(tempDir, "packages", "not-a-member", "package.json"), "{}");

  const workspaces = discoverWorkspaces(tempDir);

  expect(workspaces.map((w) => w.path)).toEqual(["apps/real-app"]);
});
