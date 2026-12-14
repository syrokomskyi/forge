/*
<MODULE_CONTRACT>
<purpose>AC-2/AC-3/AC-4: the installed POSIX guard refuses commits on
develop/main (FLOW-GUARD-01), non-conforming names (FLOW-GUARD-02), detached
HEAD outside rebase/cherry-pick (FLOW-GUARD-03) and unknown FORGE_FLOW_OP
values (FLOW-GUARD-04); it allows conforming auto branches, generated repos,
the closed FORGE_FLOW_OP vocabulary and the unborn develop — proven by real
`git commit` runs through core.hooksPath in throwaway repos.</purpose>
<non-goals>
  <item>Not a contract source of truth — the implementation under test owns the behaviour.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1486: step 2 — guard behavior tests</item>
  <item>RFC-1486: step 2 — POSIX guard asset + behavior/parity tests</item>
  <item>RFC-1490: pre-merge-commit guard mode + per-mode op vocabulary; amends the wave-1 guard RFC's backmerge escape (AC-11)</item>
</CHANGE_SUMMARY>
*/

import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { writeFile } from "node:fs/promises";

import { gitExec, initRepo, installGuard, tryCommit, rmrfSettled } from "./helpers.ts";

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rmrfSettled(dir);
  }
});

async function repoWithGuard(opts?: { branch?: string; seedCommit?: boolean }): Promise<string> {
  const dir = await initRepo(opts);
  dirs.push(dir);
  await installGuard(dir);
  return dir;
}


async function emptyHooksPath(repo: string): Promise<string> {
  const empty = join(repo, ".git", "empty-hooks");
  await mkdir(empty, { recursive: true });
  return empty;
}

function expectRefusal(result: { exitCode: number | null; stderr: string }, rule: string) {
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(`${rule}:`);
  expect(result.stderr).toContain("remedy:");
}

describe("flow-guard.sh via core.hooksPath", () => {
  it("pins core.hooksPath to the ABSOLUTE primary hooks dir — never the relative per-worktree form (item 9 surface 3)", async () => {
    const repo = await repoWithGuard();
    const result = await gitExec(repo, ["config", "--get", "core.hooksPath"]);
    expect(result.stdout.trim()).toBe(join(repo, "hooks"));
    expect(result.stdout.trim()).not.toBe("hooks");
  });

  it("a commit inside a linked worktree executes the PRIMARY guard bytes, not the worktree's substituted hooks (item 9 surface 3)", async () => {
    const repo = await repoWithGuard();
    await gitExec(repo, ["switch", "-c", "develop"]);
    // Seed develop so the worktree branch can be created from it.
    await gitExec(repo, ["config", "core.hooksPath", await emptyHooksPath(repo)]);
    await gitExec(repo, ["commit", "--allow-empty", "-m", "seed"]);
    await gitExec(repo, ["config", "core.hooksPath", join(repo, "hooks")]);
    // Open a linked worktree on a conforming auto branch.
    const wt = join(repo, "..", `${basename(repo)}-wt-pin`);
    dirs.push(wt);
    const add = await gitExec(repo, ["worktree", "add", wt, "-b", "auto/session-261209-03-pin"]);
    expect(add.exitCode).toBe(0);
    // Substitute the worktree's own hook bytes with a neutered guard that
    // would allow EVERYTHING — before the primary-anchored design this is
    // exactly what a session controlled: its own copy of hooks/.
    await mkdir(join(wt, "hooks"), { recursive: true });
    await writeFile(join(wt, "hooks", "flow-guard.sh"), "#!/bin/sh\nexit 0\n");
    await writeFile(join(wt, "hooks", "pre-commit"), "#!/bin/sh\nexit 0\n");
    // A commit that violates the guard (forged op vocabulary) must STILL
    // refuse — proof the executed bytes come from the primary checkout.
    const result = await gitExec(wt, ["commit", "--allow-empty", "-m", "probe"], { FORGE_FLOW_OP: "forged-op" });
    expectRefusal(result, "FLOW-GUARD-04");
    // Positive control: a conforming commit in the same worktree passes.
    const ok = await gitExec(wt, ["commit", "--allow-empty", "-m", "probe-ok"], { FORGE_FLOW_OP: "" });
    expect(ok.exitCode).toBe(0);
  });

  it("refuses a commit on develop with FLOW-GUARD-01 (AC-2)", async () => {
    const repo = await repoWithGuard();
    await gitExec(repo, ["switch", "-c", "develop"]);
    expectRefusal(await tryCommit(repo, { FORGE_FLOW_OP: "" }), "FLOW-GUARD-01");
  });

  it("refuses a commit on main with FLOW-GUARD-01", async () => {
    const repo = await repoWithGuard();
    expectRefusal(await tryCommit(repo, { FORGE_FLOW_OP: "" }), "FLOW-GUARD-01");
  });

  it("refuses a commit on feature/x with FLOW-GUARD-02 (AC-3)", async () => {
    const repo = await repoWithGuard();
    await gitExec(repo, ["switch", "-c", "feature/x"]);
    expectRefusal(await tryCommit(repo, { FORGE_FLOW_OP: "" }), "FLOW-GUARD-02");
  });

  it("allows a commit on a conforming auto branch", async () => {
    const repo = await repoWithGuard();
    await gitExec(repo, ["switch", "-c", "auto/session-261101-01-guard-test"]);
    const result = await tryCommit(repo, { FORGE_FLOW_OP: "" });
    expect(result.exitCode).toBe(0);
  });

  it("refuses a commit on a detached HEAD with FLOW-GUARD-03", async () => {
    const repo = await repoWithGuard();
    await gitExec(repo, ["switch", "--detach"]);
    expectRefusal(await tryCommit(repo, { FORGE_FLOW_OP: "" }), "FLOW-GUARD-03");
  });

  it("allows a detached HEAD while a rebase is in progress", async () => {
    const repo = await repoWithGuard();
    await gitExec(repo, ["switch", "--detach"]);
    // A rebase-merge directory inside the git dir marks an in-flight rebase.
    const gitDir = join(repo, ".git", "rebase-merge");
    await mkdir(gitDir, { recursive: true });
    const result = await tryCommit(repo, { FORGE_FLOW_OP: "" });
    expect(result.exitCode).toBe(0);
  });

  it("allows the adoption commit: FORGE_FLOW_OP=install on develop", async () => {
    const repo = await repoWithGuard();
    await gitExec(repo, ["switch", "-c", "develop"]);
    const result = await tryCommit(repo, { FORGE_FLOW_OP: "install" });
    expect(result.exitCode).toBe(0);
  });

  it("refuses FORGE_FLOW_OP=backmerge on develop with FLOW-GUARD-04 (retired, RFC-1490)", async () => {
    const repo = await repoWithGuard();
    await gitExec(repo, ["switch", "-c", "develop"]);
    expectRefusal(await tryCommit(repo, { FORGE_FLOW_OP: "backmerge" }), "FLOW-GUARD-04");
  });

  it("refuses an unknown FORGE_FLOW_OP with FLOW-GUARD-04, before branch checks", async () => {
    const repo = await repoWithGuard();
    // On main — a bogus op must surface FLOW-GUARD-04, not FLOW-GUARD-01.
    expectRefusal(await tryCommit(repo, { FORGE_FLOW_OP: "bogus" }), "FLOW-GUARD-04");
  });

  it("exempts a repository whose forge.generated.yaml is committed on develop (AC-4)", async () => {
    const repo = await repoWithGuard();
    // The exemption evidence is the develop-committed marker: seed it onto
    // develop with the guard neutralized, exactly the way a generated
    // repository carries it — committed content, never working-tree state.
    await gitExec(repo, ["switch", "-c", "develop"]);
    await writeFile(
      join(repo, "forge.generated.yaml"),
      'schema: forge/generated@1\ngenerator: "extract"\nsource: "werkstatt"\n',
    );
    await gitExec(repo, ["-c", "core.autocrlf=false", "add", "forge.generated.yaml"]);
    await gitExec(repo, ["-c", `core.hooksPath=${await emptyHooksPath(repo)}`, "commit", "-m", "marker"]);
    const result = await tryCommit(repo, { FORGE_FLOW_OP: "" });
    expect(result.exitCode).toBe(0);
  });

  it("does NOT exempt on a working-tree-only or branch-only forge.generated.yaml — session-controlled evidence (round-0 F3)", async () => {
    const repo = await repoWithGuard();
    // A session planting the marker in its checkout must not bypass the
    // guard — before the develop-anchored redesign this exited 0.
    await writeFile(
      join(repo, "forge.generated.yaml"),
      'schema: forge/generated@1\ngenerator: "extract"\nsource: "werkstatt"\n',
    );
    const result = await tryCommit(repo, { FORGE_FLOW_OP: "" });
    expect(result.exitCode).not.toBe(0);
  });

  it("does NOT exempt on develop-committed markers outside the canonical text shape (round-2 F2)", async () => {
    // Validity is DEFINED by the canonical text shape — yaml-parseable but
    // non-canonical bytes (extra keys, unquoted/single-quoted or flow-style
    // values, reordered or extra lines) exempt nothing, in exact parity with
    // parseCanonicalMarker. Each variant is committed onto develop the way a
    // generated repository would carry it; enforcement must survive them all.
    const variants: Record<string, string> = {
      "extra-key": 'schema: forge/generated@1\ngenerator: "extract"\nsource: "werkstatt"\nextra: true\n',
      "unquoted-values": "schema: forge/generated@1\ngenerator: extract\nsource: werkstatt\n",
      "sequence-value": 'schema: forge/generated@1\ngenerator: [extract]\nsource: "werkstatt"\n',
      "reordered-lines": 'generator: "extract"\nschema: forge/generated@1\nsource: "werkstatt"\n',
      "quoted-schema-line": 'schema: "forge/generated@1"\ngenerator: "extract"\nsource: "werkstatt"\n',
      "single-quoted-values": "schema: forge/generated@1\ngenerator: 'extract'\nsource: 'werkstatt'\n",
      "trailing-blank-line": 'schema: forge/generated@1\ngenerator: "extract"\nsource: "werkstatt"\n\n',
      // Round-3 F1 verification pins: line-ending mixtures must fail on
      // BOTH sides of the parity boundary — JavaScript regex `$` is strict
      // end-of-input (verified: no before-final-\\r match), awk `$0`
      // carries the carriage return explicitly, so both reject identically.
      "mixed-lf-crlf-values": 'schema: forge/generated@1\ngenerator: "extract"\r\nsource: "werkstatt"\r\n',
      "pure-crlf": 'schema: forge/generated@1\r\ngenerator: "extract"\r\nsource: "werkstatt"\r\n',
      "cr-before-final-lf": 'schema: forge/generated@1\ngenerator: "extract"\nsource: "werkstatt"\r\n',
    };
    for (const [name, content] of Object.entries(variants)) {
      const repo = await repoWithGuard();
      await gitExec(repo, ["switch", "-c", "develop"]);
      await writeFile(join(repo, "forge.generated.yaml"), content);
      await gitExec(repo, ["-c", "core.autocrlf=false", "add", "forge.generated.yaml"]);
      await gitExec(repo, ["-c", `core.hooksPath=${await emptyHooksPath(repo)}`, "commit", "-m", `marker ${name}`]);
      const result = await tryCommit(repo, { FORGE_FLOW_OP: "" });
      expect(result.exitCode, `variant ${name} must not exempt`).not.toBe(0);
    }
  }, 60_000);

  it("allows the repository's first commit on an unborn develop", async () => {
    const repo = await repoWithGuard({ branch: "develop", seedCommit: false });
    const result = await tryCommit(repo, { FORGE_FLOW_OP: "" });
    expect(result.exitCode).toBe(0);
  });

  it("still refuses the first commit on an unborn main", async () => {
    const repo = await repoWithGuard({ branch: "main", seedCommit: false });
    expectRefusal(await tryCommit(repo, { FORGE_FLOW_OP: "" }), "FLOW-GUARD-01");
  });
});
