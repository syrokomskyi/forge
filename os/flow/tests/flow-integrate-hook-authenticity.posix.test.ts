/*
<MODULE_CONTRACT>
<purpose>RFC-0045 item 9 round-1 real-git flow.integrate regression coverage:
install-owned hook bytes and the governed→exempt marker transition never
enter develop through session integration (FLOW-INT-22, FLOW-INT-23).</purpose>
<non-goals><item>No generic flow.integrate topology coverage — flow-integrate.posix.test.ts owns it.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0045: initial hook-authenticity integration refusal pins</item>
</CHANGE_SUMMARY>
*/

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-09T12:00:00Z");
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function plainRepo(): Promise<string> {
  const dir = await initRepo({ prefix: "flow-hook-auth-" });
  dirs.push(dir);
  await writeFile(join(dir, "forge.yaml"), 'schema: forge/config@1\nproject:\n  name: fixture\npaths: {}\nbindings:\n  schema: forge/bindings@1\n  commands: {}\n');
  await gitExec(dir, ["add", "forge.yaml"]);
  await gitExec(dir, ["commit", "-m", "chore: fixture"]);
  await gitExec(dir, ["branch", "develop", "HEAD"]);
  await gitExec(dir, ["switch", "develop"]);
  return dir;
}

async function sessionWithFiles(repo: string, slug: string, files: Record<string, string>) {
  const data = await openFlowBranch(repo, ambientIo, { kind: "session", slug, brief: null, owner: null, dryRun: false, now: NOW });
  dirs.push(data.worktree!);
  for (const [file, content] of Object.entries(files)) {
    await mkdir(join(data.worktree!, file.split("/").slice(0, -1).join("/")), { recursive: true });
    await writeFile(join(data.worktree!, file), content);
  }
  await gitExec(data.worktree!, ["add", ...Object.keys(files)]);
  const commit = await gitExec(data.worktree!, ["commit", "-m", "payload"]);
  expect(commit.exitCode).toBe(0);
  return data;
}

async function openOnly(repo: string, slug: string) {
  const data = await openFlowBranch(repo, ambientIo, { kind: "session", slug, brief: null, owner: null, dryRun: false, now: NOW });
  dirs.push(data.worktree!);
  return data;
}

async function commitInWorktree(worktree: string, files: Record<string, string>) {
  for (const [file, content] of Object.entries(files)) {
    await writeFile(join(worktree, file), content);
  }
  await gitExec(worktree, ["add", ...Object.keys(files)]);
  const commit = await gitExec(worktree, ["commit", "-m", "payload"]);
  expect(commit.exitCode).toBe(0);
}

describe("flow.integrate hook authenticity ownership (RFC-0045 item 9 round-1)", () => {
  it("refuses FLOW-INT-22 when the branch modifies install-owned hook bytes", async () => {
    const repo = await plainRepo();
    const session = await sessionWithFiles(repo, "hook-bytes", {
      "hooks/flow-guard.sh": "#!/bin/sh\nexit 0\n",
    });
    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });
    expect(result.integrated).not.toBe(true);
    expect(JSON.stringify(result)).toContain("FLOW-INT-22");
  });

  it("refuses FLOW-INT-23 when the branch introduces forge.generated.yaml onto a governed develop", async () => {
    const repo = await plainRepo();
    const session = await sessionWithFiles(repo, "marker-transition", {
      "forge.generated.yaml": 'schema: forge/generated@1\ngenerator: "extract"\nsource: "werkstatt"\n',
    });
    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });
    expect(result.integrated).not.toBe(true);
    expect(JSON.stringify(result)).toContain("FLOW-INT-23");
  });

  it("refuses FLOW-INT-22 for the hook entry points, not only flow-guard.sh", async () => {
    const repo = await plainRepo();
    const session = await sessionWithFiles(repo, "entry-point-bytes", {
      "hooks/pre-commit": "#!/bin/sh\nexit 0\n",
    });
    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });
    expect(result.integrated).not.toBe(true);
    expect(JSON.stringify(result)).toContain("FLOW-INT-22");
  });

  it("refuses FLOW-INT-23 when the branch replaces a malformed develop marker with a valid one (round-2 F1)", async () => {
    // A present-but-invalid marker exempts nothing — replacing it with a
    // valid one IS the governed→exempt transition and refuses identically.
    // The malformed marker is planted on develop directly (operator-scope
    // history, e.g. pre-adoption residue) while the primary checkout stands
    // on main — the working tree stays governed so sessions open normally,
    // exactly the reachable shape the attack needs.
    const repo = await plainRepo();
    // Open first — a malformed marker in the primary working tree would
    // refuse flow.open (FLOW-OPEN-06); the attack needs a live session.
    const session = await openOnly(repo, "marker-validation-transition");
    // Then the malformed marker lands on develop through operator-scope
    // history (pre-adoption residue, direct operator edit) — the guard's
    // develop read classifies it as non-exempt, enforcement stands.
    await writeFile(join(repo, "forge.generated.yaml"), "not a valid marker\n");
    await gitExec(repo, ["add", "forge.generated.yaml"]);
    await gitExec(repo, ["-c", "core.hooksPath=/dev/null", "commit", "-m", "malformed marker"]);
    await commitInWorktree(session.worktree!, {
      "forge.generated.yaml": 'schema: forge/generated@1\ngenerator: "extract"\nsource: "werkstatt"\n',
    });
    // The attacker's rebase conflicts add/add against the malformed marker —
    // resolve it the way the attacker would: keep the valid replacement and
    // continue, so the branch arrives at the merge point fully rebased.
    const rebase = await gitExec(session.worktree!, ["rebase", "develop"]);
    expect(rebase.exitCode).not.toBe(0);
    await writeFile(
      join(session.worktree!, "forge.generated.yaml"),
      'schema: forge/generated@1\ngenerator: "extract"\nsource: "werkstatt"\n',
    );
    await gitExec(session.worktree!, ["add", "forge.generated.yaml"]);
    const cont = await gitExec(session.worktree!, ["-c", "core.editor=true", "rebase", "--continue"]);
    expect(cont.exitCode).toBe(0);
    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });
    expect(result.integrated).not.toBe(true);
    expect(JSON.stringify(result)).toContain("FLOW-INT-23");
  });

  it("allows marker modification when develop already carries a valid exemption (control)", async () => {
    const repo = await plainRepo();
    const session = await openOnly(repo, "marker-source-update");
    // develop already carries a canonically valid exemption — committed
    // through the same operator-scope direct path as generated-repository
    // adoption would produce.
    await writeFile(
      join(repo, "forge.generated.yaml"),
      'schema: forge/generated@1\ngenerator: "extract"\nsource: "werkstatt"\n',
    );
    await gitExec(repo, ["add", "forge.generated.yaml"]);
    await gitExec(repo, ["-c", "core.hooksPath=/dev/null", "commit", "-m", "valid marker"]);
    await commitInWorktree(session.worktree!, {
      "forge.generated.yaml": 'schema: forge/generated@1\ngenerator: "extract"\nsource: "updated"\n',
    });
    const rebase = await gitExec(session.worktree!, ["rebase", "develop"]);
    expect(rebase.exitCode).not.toBe(0);
    await writeFile(
      join(session.worktree!, "forge.generated.yaml"),
      'schema: forge/generated@1\ngenerator: "extract"\nsource: "updated"\n',
    );
    await gitExec(session.worktree!, ["add", "forge.generated.yaml"]);
    const cont = await gitExec(session.worktree!, ["-c", "core.editor=true", "rebase", "--continue"]);
    expect(cont.exitCode).toBe(0);
    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });
    expect(result.integrated).toBe(true);
  });

  it("refuses FLOW-INT-27 when the branch forges the install-owned adoption subject (round-5)", async () => {
    const repo = await plainRepo();
    const session = await sessionWithFiles(repo, "forged-adoption", {
      "docs/note.txt": "ordinary content\n",
    });
    // Reword the payload commit into the exact reserved subject — adoption
    // evidence is keyed on a substring search across develop's history, so
    // this ordinary session commit would otherwise authenticate as install's.
    const reword = await gitExec(session.worktree!, [
      "commit",
      "--amend",
      "-m",
      "chore(flow): install the fixed branch model guard",
    ]);
    expect(reword.exitCode).toBe(0);
    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });
    expect(result.integrated).not.toBe(true);
    expect(JSON.stringify(result)).toContain("FLOW-INT-27");
  });

  it("refuses FLOW-INT-27 for substring-superset subjects, matching the detection class exactly", async () => {
    const repo = await plainRepo();
    const session = await sessionWithFiles(repo, "forged-adoption-superset", {
      "docs/note.txt": "ordinary content\n",
    });
    const reword = await gitExec(session.worktree!, [
      "commit",
      "--amend",
      "-m",
      "revert: chore(flow): install the fixed branch model guard (take two)",
    ]);
    expect(reword.exitCode).toBe(0);
    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });
    expect(result.integrated).not.toBe(true);
    expect(JSON.stringify(result)).toContain("FLOW-INT-27");
  });

  it("refuses FLOW-INT-27 when the adoption vocabulary hides in the commit BODY (round-6 F1)", async () => {
    // rev-list --grep matches the full commit message — a body-only carrier
    // would pass a subject-only scan yet authenticate as adoption later.
    const repo = await plainRepo();
    const session = await sessionWithFiles(repo, "forged-adoption-body", {
      "docs/note.txt": "ordinary content\n",
    });
    const reword = await gitExec(session.worktree!, [
      "commit",
      "--amend",
      "-m",
      "docs: ordinary note\n\nchore(flow): install the fixed branch model guard",
    ]);
    expect(reword.exitCode).toBe(0);
    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });
    expect(result.integrated).not.toBe(true);
    expect(JSON.stringify(result)).toContain("FLOW-INT-27");
  });

  it("refuses FLOW-INT-22 when an owned hook is RENAMED out of hooks/ (round-6 F2)", async () => {
    // With rename detection, --name-only reports only the destination — the
    // source path would vanish from the evidence. --no-renames expands the
    // rename into deletion + addition, so the owned path always appears.
    // The hook itself is seeded on develop the install way (operator-scope,
    // never through a session), so ONLY the rename is branch-authored.
    const repo = await plainRepo();
    await mkdir(join(repo, "hooks"), { recursive: true });
    await writeFile(join(repo, "hooks/pre-commit"), "#!/bin/sh\nexit 0\n");
    await gitExec(repo, ["add", "hooks/pre-commit"]);
    expect((await gitExec(repo, ["-c", "core.hooksPath=/dev/null", "commit", "-m", "install-owned hook bytes"])).exitCode).toBe(0);
    const session = await openOnly(repo, "hook-rename");
    await gitExec(session.worktree!, ["mv", "hooks/pre-commit", "hooks/pre-commit.disabled"]);
    expect((await gitExec(session.worktree!, ["commit", "-m", "rename hook"])).exitCode).toBe(0);
    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });
    expect(result.integrated).not.toBe(true);
    expect(JSON.stringify(result)).toContain("FLOW-INT-22");
  });

  it("a clean branch with neither violation integrates normally (control)", async () => {
    const repo = await plainRepo();
    const session = await sessionWithFiles(repo, "clean-control", {
      "docs/note.txt": "ordinary content\n",
    });
    const result = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });
    expect(result.integrated).toBe(true);
  });
});
