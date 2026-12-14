/*
<MODULE_CONTRACT>
<purpose>flow.cut release-prepare hook + pre-tag extract verification tests
(RFC-1502, AC-1..6, AC-9, AC-10): a hooks/release-prepare.sh that edits a
tracked file folds into the release commit (ordinary and fix), a failing
hook refuses FLOW-CUT-12 with the release branch removed, untracked hook
output stays out of the commit as a FLOW-CUT-14 warning, a named package
line extracts at the release commit into a scratch (never the configured
destination) and a failing extract-verify refuses FLOW-CUT-13 leaving
develop and the tags untouched, --dry-run lists the steps, and a refused
fix cut rolls the fix branch back to its pre-release tip so the cut is
rerun-safe.</purpose>
<non-goals>
  <item>Never touches the enclosing repository — all fixtures are mkdtemp
  repos with their own hooks/ and a fake node_modules/.bin/repo-extract
  honoring --dest.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>Hooks are written untracked into primary's hooks/ — runFlowScript reads the primary copy, no adoption commit needed.</item>
  <item>Extract failure injects via a .fail-extract marker in $PWD; verify failure via hooks/extract-verify.sh exiting non-zero.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-1502: step 1 — release-prepare + pre-tag verify tests</item>
  <item>RFC-1502: steps 1-5 — release-prepare hook, pre-tag extract verification, ordered steps</item>
  <item>RFC-1502: review r1 — fix-cut rollback on FLOW-CUT-12/13, populated steps[], hook validation, GIT_* env scrub</item>
  <item>RFC-1597: atomic cut preflight + covers-resume + worktree-bound owner regen (RFC-1597)</item>
</CHANGE_SUMMARY>
*/

import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { gitExec, initRepo, installFakeRepoExtract, installGuard, rmrfSettled } from "./helpers.ts";
import { runOrdinaryCut } from "../handlers/flow-cut.ts";
import { verifyLineAtRef } from "../publish.ts";
import { fixFlow, runFixCut } from "../handlers/flow-fix.ts";
import { commonGitDir, readRegistry } from "../registry.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 30_000);

async function commitIn(repo: string, file: string, content: string): Promise<void> {
  await writeFile(join(repo, file), content);
  await gitExec(repo, ["add", file]);
  const r = await gitExec(repo, ["commit", "-m", `add ${file}`]);
  if (r.exitCode !== 0) throw new Error(`commit failed: ${r.stderr}`);
}

async function sha(repo: string, ref: string): Promise<string> {
  return (await gitExec(repo, ["rev-parse", ref])).stdout.trim();
}

async function writeHook(repo: string, name: string, body: string): Promise<void> {
  const path = join(repo, "hooks", `${name}.sh`);
  await writeFile(path, body);
  await chmod(path, 0o755);
}

/**
 * Adopted repository: guard installed, baseline tag v0.1.0, a tracked.txt to
 * modify, pending work on develop. packageLine adds packages/lib
 * (extract.config.yaml + package.json v2.0.0, baseline tag lib@2.0.0).
 */
async function adoptedRepo(opts?: { packageLine?: boolean; libForgeSpec?: string; coreLine?: boolean; ignoreMission?: boolean }): Promise<{
  repo: string;
  extractLog: string;
}> {
  const repo = await initRepo({ prefix: "flow-cut-prepare-" });
  dirs.push(repo);
  const extractLog = join(repo, "extract.log");
  await writeFile(join(repo, "forge.yaml"), 'schema: "forge/workspace@1"\n');
  await writeFile(join(repo, "package.json"), '{\n  "name": "fixture",\n  "version": "0.1.0"\n}\n');
  await writeFile(join(repo, "tracked.txt"), "base\n");
  if (opts?.packageLine) {
    await writeFile(join(repo, "pnpm-workspace.yaml"), 'packages:\n  - "packages/*"\n');
    await mkdir(join(repo, "packages/lib"), { recursive: true });
    const libPkg: Record<string, unknown> = { name: "lib", version: "2.0.0" };
    if (opts?.libForgeSpec !== undefined) {
      libPkg["devDependencies"] = { "@warpgogol/forge": opts.libForgeSpec };
    }
    await writeFile(join(repo, "packages/lib/package.json"), `${JSON.stringify(libPkg, null, 2)}\n`);
    await writeFile(
      join(repo, "packages/lib/extract.config.yaml"),
      "schema: extract\ndestName: ac-dest\n",
    );
    // FLOW-CUT-13 (RFC-1597): the package changelog must carry the predicted
    // section — the pending lib commit bumps patch → [2.0.1].
    await writeFile(
      join(repo, "packages/lib/CHANGELOG.md"),
      "# Changelog\n\n## [2.0.1]\n\n- pending lib work\n\n## [2.0.0]\n\n- baseline\n",
    );
  }
  if (opts?.coreLine) {
    await mkdir(join(repo, "packages/forge"), { recursive: true });
    await writeFile(
      join(repo, "packages/forge/package.json"),
      '{\n  "name": "@warpgogol/forge",\n  "version": "10.16.1"\n}\n',
    );
    await writeFile(
      join(repo, "packages/forge/extract.config.yaml"),
      "schema: extract\ndestName: core-dest\n",
    );
    await writeFile(
      join(repo, "packages/forge/CHANGELOG.md"),
      "# Changelog\n\n## [10.16.2]\n\n- pending core work\n\n## [10.16.1]\n\n- baseline\n",
    );
  }
  if (opts?.ignoreMission) {
    const ignore = join(repo, ".gitignore");
    await writeFile(ignore, `${await readFile(ignore, "utf8")}\n.mission/\n`);
    await gitExec(repo, ["add", "-f", ".gitignore"]);
  }
  await gitExec(repo, ["add", "-A"]);
  await gitExec(repo, ["commit", "-m", "config"]);
  await gitExec(repo, ["switch", "-c", "develop"]);
  await commitIn(repo, "work.txt", "work");
  if (opts?.packageLine) {
    // The lib line needs a pending commit touching its paths — the cut
    // refuses FLOW-CUT-04 on a line with nothing to release. Committed
    // before the guard installs so the pre-guard state can carry it.
    await commitIn(repo, "packages/lib/pending.txt", "lib work");
  }
  if (opts?.coreLine) {
    await commitIn(repo, "packages/forge/pending.txt", "core work");
  }
  await installGuard(repo);
  await gitExec(repo, ["add", "hooks"]);
  const adopt = await gitExec(repo, ["commit", "-m", "adopt"], { FORGE_FLOW_OP: "install" });
  if (adopt.exitCode !== 0) throw new Error(`adoption commit failed: ${adopt.stderr}`);
  await gitExec(repo, ["tag", "-a", "v0.1.0", "main", "-m", "release v0.1.0"]);
  if (opts?.packageLine) {
    await gitExec(repo, ["tag", "-a", "lib@2.0.0", "main", "-m", "release lib@2.0.0"]);
  }
  if (opts?.coreLine) {
    await gitExec(repo, ["tag", "-a", "forge@10.16.1", "main", "-m", "release forge@10.16.1"]);
  }
  await installFakeRepoExtract(repo, extractLog);
  return { repo, extractLog };
}

describe("flow.cut — release-prepare hook and pre-tag verify (RFC-1502)", () => {
  it("reports completed develop integration when ignored data blocks cleanup", async () => {
    const { repo } = await adoptedRepo({ ignoreMission: true });
    const before = await sha(repo, "develop");
    await writeHook(repo, "release-prepare", "#!/bin/sh\nmkdir -p .mission\necho evidence > .mission/state\n");
    const data = await runOrdinaryCut(repo, ambientIo, { lines: [], dryRun: false });
    expect(data.released).toBe(false);
    expect(data.developIntegrated).toBe(true);
    expect(data.developBefore).toBe(before);
    expect(data.developAfter).toBe(await sha(repo, "develop"));
    expect(data.releaseCommit).toBe(data.developAfter);
    expect(data.releaseBranch).toBeTruthy();
    expect(data.diagnostics[0]?.message).toContain("develop already integrated");
    const list = (await gitExec(repo, ["worktree", "list", "--porcelain"])).stdout;
    const worktree = list.split("\n").filter((line) => line.startsWith("worktree ")).map((line) => line.slice(9)).find((p) => p !== repo);
    expect(worktree).toBeDefined();
    if (worktree) { dirs.push(worktree); expect(await readFile(join(worktree, ".mission", "state"), "utf8")).toContain("evidence"); }
  }, 30000);

  it("preserves ignored evidence when release preparation fails", async () => {
    const { repo } = await adoptedRepo({ ignoreMission: true });
    await writeHook(repo, "release-prepare", "#!/bin/sh\nmkdir -p .mission\necho evidence > .mission/state\nexit 2\n");
    const data = await runOrdinaryCut(repo, ambientIo, { lines: [], dryRun: false });
    expect(data.released).toBe(false);
    expect(data.diagnostics[0]?.message).toContain(".mission/");
    const list = (await gitExec(repo, ["worktree", "list", "--porcelain"])).stdout;
    const worktree = list.split("\n").filter((line) => line.startsWith("worktree ")).map((line) => line.slice(9)).find((p) => p !== repo);
    expect(worktree).toBeDefined();
    if (worktree) {
      dirs.push(worktree);
      expect(await readFile(join(worktree, ".mission", "state"), "utf8")).toContain("evidence");
    }
  }, 30000);

  it("AC-1: a tracked change from release-prepare lands in the release commit", async () => {
    const { repo } = await adoptedRepo();
    await writeHook(repo, "release-prepare", "#!/bin/sh\nset -eu\necho prepared >> tracked.txt\n");

    const data = await runOrdinaryCut(repo, ambientIo, { lines: [], dryRun: false });

    expect(data.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(data.released).toBe(true);
    const shown = await gitExec(repo, ["show", "main:tracked.txt"]);
    expect(shown.stdout).toContain("prepared");
  }, 30_000);

  it("AC-2: a failing release-prepare refuses FLOW-CUT-12 and removes the branch", async () => {
    const { repo } = await adoptedRepo();
    await writeHook(repo, "release-prepare", "#!/bin/sh\necho boom >&2\nexit 2\n");
    const tipBefore = await sha(repo, "develop");

    const data = await runOrdinaryCut(repo, ambientIo, { lines: [], dryRun: false });

    expect(data.released).toBe(false);
    expect(data.diagnostics[0]?.ruleId).toBe("FLOW-CUT-12");
    expect(data.diagnostics[0]?.message).toContain("boom");
    expect(await sha(repo, "develop")).toBe(tipBefore);
    const branches = (await gitExec(repo, ["branch", "--list", "auto/*"])).stdout.trim();
    expect(branches).toBe("");
  }, 30_000);

  it("retains untracked release-prepare output rather than deleting it", async () => {
    const { repo } = await adoptedRepo();
    await writeHook(repo, "release-prepare", "#!/bin/sh\necho stray > stray-new.txt\n");
    const data = await runOrdinaryCut(repo, ambientIo, { lines: [], dryRun: false });
    expect(data.released).toBe(false);
    expect(data.diagnostics[0]?.ruleId).toBe("FLOW-CUT-18");
    expect(data.releaseBranch).toBeTruthy();
    expect(data.diagnostics[0]?.message).toContain("stray-new.txt");
    const list = (await gitExec(repo, ["worktree", "list", "--porcelain"])).stdout;
    const worktree = list.split("\n").filter((line) => line.startsWith("worktree ")).map((line) => line.slice(9)).find((p) => p !== repo);
    expect(worktree).toBeDefined();
    if (worktree) {
      dirs.push(worktree);
      expect(await readFile(join(worktree, "stray-new.txt"), "utf8")).toContain("stray");
    }
  }, 30000);

  it("AC-3+AC-4: a failing extract-verify refuses FLOW-CUT-13 — no tag, develop untouched", async () => {
    const { repo } = await adoptedRepo({ packageLine: true });
    await writeHook(repo, "extract-verify", "#!/bin/sh\necho verify-boom >&2\nexit 4\n");
    const tipBefore = await sha(repo, "develop");

    const data = await runOrdinaryCut(repo, ambientIo, { lines: ["lib"], dryRun: false });

    expect(data.released).toBe(false);
    expect(data.diagnostics[0]?.ruleId).toBe("FLOW-CUT-13");
    expect(data.diagnostics[0]?.message).toContain("lib");
    expect(await sha(repo, "develop")).toBe(tipBefore);
    expect(
      (await gitExec(repo, ["rev-parse", "--verify", "-q", "refs/tags/lib@2.0.1"])).exitCode,
    ).not.toBe(0);
    expect(
      (await gitExec(repo, ["rev-parse", "--verify", "-q", "refs/tags/v0.1.1"])).exitCode,
    ).not.toBe(0);
    const branches = (await gitExec(repo, ["branch", "--list", "auto/*"])).stdout.trim();
    expect(branches).toBe("");
  }, 30_000);

  it("AC-3b: a failing extract step also refuses FLOW-CUT-13", async () => {
    const { repo } = await adoptedRepo({ packageLine: true });
    await writeFile(join(repo, ".fail-extract"), "1");

    const data = await runOrdinaryCut(repo, ambientIo, { lines: ["lib"], dryRun: false });

    expect(data.released).toBe(false);
    expect(data.diagnostics[0]?.ruleId).toBe("FLOW-CUT-13");
  }, 30_000);

  it("AC-5: the configured extract destination gains no commit — scratch only", async () => {
    const { repo, extractLog } = await adoptedRepo({ packageLine: true });
    const data = await runOrdinaryCut(repo, ambientIo, { lines: ["lib"], dryRun: false });

    expect(data.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(data.released).toBe(true);
    // The fake extract ran with --dest <scratch>, never the configured dest.
    const argv = await readFile(extractLog, "utf8");
    expect(argv).toContain("--dest");
    expect(argv).not.toContain("ac-dest");
    // The configured destination (anchored at dirname(repo)) does not exist.
    const configuredDest = join(tmpdir(), "packages", "ac-dest");
    expect(existsSync(configuredDest)).toBe(false);
  }, 30_000);

  it("combined core+dependent cut verifies the dependent line against the stable core", async () => {
    const { repo } = await adoptedRepo({
      packageLine: true,
      coreLine: true,
      libForgeSpec: "^10.16.2",
    });
    await writeHook(
      repo,
      "extract-verify",
      "#!/bin/sh\nset -eu\nif [ \"$FORGE_FLOW_LINE\" = lib ]; then cp \"$FORGE_FLOW_EXTRACT_DEST/package.json\" captured-package.json; fi\n",
    );

    const data = await runOrdinaryCut(repo, ambientIo, { lines: ["forge", "lib"], dryRun: false });

    expect(data.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(data.released).toBe(true);
    const captured = JSON.parse(await readFile(join(repo, "captured-package.json"), "utf8")) as {
      devDependencies?: Record<string, string>;
    };
    expect(captured.devDependencies?.["@warpgogol/forge"]).toBe("^10.16.1");
  }, 40_000);

  it("verification rewrites only the in-flight dependency inside the scratch copy", async () => {
    const { repo } = await adoptedRepo({ packageLine: true, libForgeSpec: "^10.16.2" });
    await writeHook(
      repo,
      "extract-verify",
      "#!/bin/sh\nset -eu\ncp \"$FORGE_FLOW_EXTRACT_DEST/package.json\" captured-package.json\n",
    );

    const result = await verifyLineAtRef(repo, ambientIo, {
      line: {
        id: "lib",
        tagPrefix: "lib@",
        versionFile: "packages/lib/package.json",
        paths: ["packages/lib"],
      },
      ref: "HEAD",
      dependencyOverrides: [
        { packageName: "@warpgogol/forge", fromVersion: "10.16.2", toVersion: "10.16.1" },
      ],
    });

    expect(result.ok).toBe(true);
    const captured = JSON.parse(await readFile(join(repo, "captured-package.json"), "utf8")) as {
      devDependencies?: Record<string, string>;
    };
    expect(captured.devDependencies?.["@warpgogol/forge"]).toBe("^10.16.1");
    const source = JSON.parse(await readFile(join(repo, "packages/lib/package.json"), "utf8")) as {
      devDependencies?: Record<string, string>;
    };
    expect(source.devDependencies?.["@warpgogol/forge"]).toBe("^10.16.2");
  }, 20_000);

  it("AC-6: --dry-run lists release-prepare and extract-verify:<line>", async () => {
    const { repo } = await adoptedRepo({ packageLine: true });
    const data = await runOrdinaryCut(repo, ambientIo, { lines: ["lib"], dryRun: true });

    expect(data.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(data.steps).toContain("release-prepare");
    expect(data.steps).toContain("extract-verify:lib");
  }, 20_000);

  it("AC-9: a tracked change from release-prepare lands in a fix release commit", async () => {
    const { repo } = await adoptedRepo();
    // First release so a fix can open on the tagged main.
    const first = await runOrdinaryCut(repo, ambientIo, { lines: [], dryRun: false });
    expect(first.released).toBe(true);

    const fix = await fixFlow(repo, ambientIo, { slug: "fix-prepare", brief: "t", dryRun: false });
    expect(fix.opened).toBe(true);
    const fixBranch = fix.branch!;
    const wt = fix.worktree!;
    dirs.push(wt);
    await commitIn(wt, "hotfix.txt", "fix");

    await writeHook(
      repo,
      "release-prepare",
      "#!/bin/sh\nset -eu\necho fix-prepared >> tracked.txt\n",
    );

    const common = await commonGitDir(ambientIo, repo);
    const entry = (await readRegistry(ambientIo, common)).branches.find(
      (b) => b.name === fixBranch,
    );
    const data = await runFixCut(repo, ambientIo, {
      entry: entry!,
      linesGiven: false,
      dryRun: false,
    });

    expect(data.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(data.released).toBe(true);
    const shown = await gitExec(repo, ["show", "main:tracked.txt"]);
    expect(shown.stdout).toContain("fix-prepared");
  }, 60_000);

  it("reports a completed fix release if cleanup evidence becomes unreadable", async () => {
    const { repo } = await adoptedRepo();
    const initial = await runOrdinaryCut(repo, ambientIo, { lines: [], dryRun: false });
    expect(initial.released).toBe(true);
    const fix = await fixFlow(repo, ambientIo, { slug: "unreadable-cleanup", brief: "t", dryRun: false });
    const wt = fix.worktree!;
    dirs.push(wt);
    await commitIn(wt, "hotfix.txt", "fix");
    await writeHook(repo, "worktree-teardown", "#!/bin/sh\necho prohibited > \"$FLOW_PRIMARY/.git/info/exclude\"\n");
    const common = await commonGitDir(ambientIo, repo);
    const entry = (await readRegistry(ambientIo, common)).branches.find((b) => b.name === fix.branch);
    const result = await runFixCut(repo, ambientIo, { entry: entry!, linesGiven: false, dryRun: false });
    expect(result.released).toBe(true);
    expect(result.mainAfter).toBe(await sha(repo, "main"));
    expect(result.diagnostics[0]?.message).toContain("cleanup could not be verified");
    expect(await readFile(join(common, "info", "exclude"), "utf8")).toContain("prohibited");
  }, 60000);

  it("reports a completed fix release when teardown leaves ignored evidence", async () => {
    const { repo } = await adoptedRepo({ ignoreMission: true });
    const initial = await runOrdinaryCut(repo, ambientIo, { lines: [], dryRun: false });
    expect(initial.released).toBe(true);
    const fix = await fixFlow(repo, ambientIo, { slug: "partial-cleanup", brief: "t", dryRun: false });
    const wt = fix.worktree!;
    dirs.push(wt);
    await commitIn(wt, "hotfix.txt", "fix");
    await writeHook(repo, "worktree-teardown", "#!/bin/sh\nmkdir -p .mission\necho evidence > .mission/state\n");
    const common = await commonGitDir(ambientIo, repo);
    const entry = (await readRegistry(ambientIo, common)).branches.find((b) => b.name === fix.branch);
    const result = await runFixCut(repo, ambientIo, { entry: entry!, linesGiven: false, dryRun: false });
    expect(result.released).toBe(true);
    expect(result.mainAfter).toBe(await sha(repo, "main"));
    expect(result.tags.length).toBeGreaterThan(0);
    expect(result.mainGains).toBeGreaterThan(0);
    expect(result.diagnostics[0]?.message).toContain("release already updated main and tags");
    expect(await readFile(join(wt, ".mission", "state"), "utf8")).toContain("evidence");
  }, 60000);

  it("fix rollback retains untracked evidence left by a failed hook", async () => {
    const { repo } = await adoptedRepo();
    const release = await runOrdinaryCut(repo, ambientIo, { lines: [], dryRun: false });
    expect(release.released).toBe(true);
    const fix = await fixFlow(repo, ambientIo, { slug: "evidence-rollback", brief: "t", dryRun: false });
    const wt = fix.worktree!;
    dirs.push(wt);
    await commitIn(wt, "hotfix.txt", "fix");
    await writeHook(repo, "release-prepare", "#!/bin/sh\nmkdir -p .mission\necho evidence > .mission/state\nexit 2\n");
    const common = await commonGitDir(ambientIo, repo);
    const entry = (await readRegistry(ambientIo, common)).branches.find((b) => b.name === fix.branch);
    const result = await runFixCut(repo, ambientIo, { entry: entry!, linesGiven: false, dryRun: false });
    expect(result.diagnostics[0]?.ruleId).toBe("FLOW-CUT-12");
    expect(result.diagnostics[0]?.message).toContain("rollback refused to preserve data");
    expect(await readFile(join(wt, ".mission", "state"), "utf8")).toContain("evidence");
  }, 60000);

  it("fix-mode FLOW-CUT-12 rolls the fix branch back — the cut re-runs cleanly", async () => {
    const { repo } = await adoptedRepo();
    const first = await runOrdinaryCut(repo, ambientIo, { lines: [], dryRun: false });
    expect(first.released).toBe(true);

    const fix = await fixFlow(repo, ambientIo, { slug: "fix-rollback", brief: "t", dryRun: false });
    const fixBranch = fix.branch!;
    const wt = fix.worktree!;
    dirs.push(wt);
    await commitIn(wt, "hotfix.txt", "fix");

    await writeHook(repo, "release-prepare", "#!/bin/sh\necho boom >&2\nexit 2\n");
    const common = await commonGitDir(ambientIo, repo);
    const entry = (await readRegistry(ambientIo, common)).branches.find(
      (b) => b.name === fixBranch,
    );
    const tipBefore = await sha(repo, fixBranch);

    const failed = await runFixCut(repo, ambientIo, {
      entry: entry!,
      linesGiven: false,
      dryRun: false,
    });
    expect(failed.released).toBe(false);
    expect(failed.diagnostics[0]?.ruleId).toBe("FLOW-CUT-12");
    // Rolled back: tip unchanged, worktree clean — a re-run cannot hit
    // FLOW-CUT-07 on the leftover version writes.
    expect(await sha(repo, fixBranch)).toBe(tipBefore);
    expect((await gitExec(wt, ["status", "--porcelain"])).stdout.trim()).toBe("");

    // Re-run with a working hook — no manual recovery needed.
    await writeHook(
      repo,
      "release-prepare",
      "#!/bin/sh\nset -eu\necho fix-prepared >> tracked.txt\n",
    );
    const retried = await runFixCut(repo, ambientIo, {
      entry: entry!,
      linesGiven: false,
      dryRun: false,
    });
    expect(retried.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(retried.released).toBe(true);
  }, 60_000);

  it("fix-mode FLOW-CUT-13 removes the failed release commit — the cut re-runs cleanly", async () => {
    const { repo } = await adoptedRepo({ packageLine: true });
    const first = await runOrdinaryCut(repo, ambientIo, { lines: [], dryRun: false });
    expect(first.released).toBe(true);

    const fix = await fixFlow(repo, ambientIo, {
      slug: "fix-rollback13",
      brief: "t",
      dryRun: false,
    });
    const fixBranch = fix.branch!;
    const wt = fix.worktree!;
    dirs.push(wt);
    // Touch the lib line so the fix releases it and extract-verify runs.
    await commitIn(wt, "packages/lib/hotfix.txt", "fix");

    await writeHook(repo, "extract-verify", "#!/bin/sh\necho verify-boom >&2\nexit 4\n");
    const common = await commonGitDir(ambientIo, repo);
    const entry = (await readRegistry(ambientIo, common)).branches.find(
      (b) => b.name === fixBranch,
    );
    const tipBefore = await sha(repo, fixBranch);

    const failed = await runFixCut(repo, ambientIo, {
      entry: entry!,
      linesGiven: false,
      dryRun: false,
    });
    expect(failed.released).toBe(false);
    expect(failed.diagnostics[0]?.ruleId).toBe("FLOW-CUT-13");
    // The failed chore(release) commit is gone — a re-run cannot produce an
    // empty release commit (FLOW-CUT-01) or stack a duplicate.
    expect(await sha(repo, fixBranch)).toBe(tipBefore);
    expect((await gitExec(wt, ["status", "--porcelain"])).stdout.trim()).toBe("");

    await rm(join(repo, "hooks", "extract-verify.sh"));
    const retried = await runFixCut(repo, ambientIo, {
      entry: entry!,
      linesGiven: false,
      dryRun: false,
    });
    expect(retried.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(retried.released).toBe(true);
  }, 60_000);
});
