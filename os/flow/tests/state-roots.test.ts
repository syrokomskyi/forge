/*
<MODULE_CONTRACT>
<purpose>
RFC-1495 step 1 — state roots tests: resolveStateRoots distinguishes the
session worktree from the primary checkout, degrades on non-git dirs, and
forge's own mission.archive writes the archive into the primary while the
mission source stays where the command ran.
</purpose>
<non-goals>
  <item>Not a contract source of truth — resolveStateRoots and the archive handler own the authoritative behavior.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1495: step 1 — state-roots + primary-archive tests</item>
  <item>RFC-1495: step 1 - forge state roots</item>
  <item>RFC-0077: runtime-owned info/exclude and loud topology fallback tests</item>
</CHANGE_SUMMARY>

portability-justification: this file covers non-verdict topology resolution; the verifier-git import is the platform seam used to prove win32 advisory topology behavior, not judged evidence construction.
*/

import { test, expect, describe, afterEach } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { ambientIo } from "../../../src/utils/io.ts";
import { canonicalRepoDir } from "../../../src/utils/repo-path.ts";
import { setVerifierPlatformForTests } from "../../../src/utils/verifier-git.ts";

import { primaryWorktree, resolveStateRoots, topologyWarn } from "../worktree-path.ts";
import { gitExec, initRepo } from "./helpers.ts";
import { topLevel } from "../git.ts";

const io = ambientIo;
const dirs: string[] = [];

afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

describe("resolveStateRoots (RFC-1495)", () => {
  test("single-worktree repo resolves every root to itself", async () => {
    const repo = await initRepo({ prefix: "state-roots-" });
    dirs.push(repo);
    const roots = await resolveStateRoots(repo, io);
    // Roots come back canonicalized (git's resolved frame) — compare real
    // spellings, not the mkdtemp 8.3 alias Windows may hand out.
    expect(roots.worktreeRoot).toBe(canonicalRepoDir(repo));
    expect(roots.primaryRoot).toBe(canonicalRepoDir(repo));
    expect(roots.isPrimary).toBe(true);
  });

  test("from a linked worktree, primary is the first worktree", async () => {
    const repo = await initRepo({ prefix: "state-roots-" });
    dirs.push(repo);
    const wt = join(dirname(repo), `${basename(repo)}@session-x`);
    const add = await gitExec(repo, ["worktree", "add", "-b", "session-x", wt]);
    expect(add.exitCode).toBe(0);
    // Worktree dirs land inside the tracked rm — the worktree itself is
    // removed with the parent dir.
    dirs.push(wt);

    const roots = await resolveStateRoots(wt, io);
    expect(roots.worktreeRoot).toBe(canonicalRepoDir(wt));
    expect(roots.primaryRoot).toBe(canonicalRepoDir(repo));
    expect(roots.isPrimary).toBe(false);

    const primary = await resolveStateRoots(repo, io);
    expect(primary.isPrimary).toBe(true);
    expect(primary.worktreeRoot).toBe(canonicalRepoDir(repo));
  });

  test("non-git directory degrades to itself", async () => {
    const dir = await mkdtemp(join(tmpdir(), "state-roots-"));
    dirs.push(dir);
    const roots = await resolveStateRoots(dir, io);
    expect(roots).toEqual({
      worktreeRoot: dir,
      primaryRoot: dir,
      isPrimary: true,
    });
  });

});

describe("resolveStateRoots with .git/info/exclude (RFC-0077, F-0479)", () => {
  const CLAUDE_RUNTIME_BLOCK = [
    "# git ls-files --others --exclude-from=.git/info/exclude",
    "# claude-code-runtime",
    "**/.claude/scheduled_tasks.lock",
    "**/.claude/worktrees/",
    "**/.claude/agent-memory-local",
    "",
  ].join("\n");

  async function linkedSession(): Promise<{ repo: string; wt: string }> {
    const repo = await initRepo({ prefix: "state-roots-excl-" });
    dirs.push(repo);
    const wt = join(dirname(repo), `${basename(repo)}@session-x`);
    const add = await gitExec(repo, ["worktree", "add", "-b", "session-x", wt]);
    expect(add.exitCode).toBe(0);
    dirs.push(wt);
    return { repo, wt };
  }

  function captureWarnings(): string[] {
    const seen: string[] = [];
    const prior = topologyWarn.current;
    topologyWarn.current = (m) => seen.push(m);
    afterEachRestore.push(() => {
      topologyWarn.current = prior;
    });
    return seen;
  }
  const afterEachRestore: Array<() => void> = [];
  afterEach(() => {
    for (const r of afterEachRestore.splice(0)) r();
  });

  test("a claude-code-runtime exclude keeps the two-root topology silently", async () => {
    const { repo, wt } = await linkedSession();
    await writeFile(join(repo, ".git", "info", "exclude"), CLAUDE_RUNTIME_BLOCK);
    const warnings = captureWarnings();
    const roots = await resolveStateRoots(wt, io);
    expect(roots.primaryRoot).toBe(canonicalRepoDir(repo));
    expect(roots.isPrimary).toBe(false);
    expect(warnings).toEqual([]);
  });

  test("win32 topLevel remains resolvable through the advisory topology channel", async () => {
    const repo = await initRepo({ prefix: "state-roots-top-" });
    dirs.push(repo);
    setVerifierPlatformForTests("win32");
    try {
      await expect(topLevel(repo, io)).resolves.toBe(canonicalRepoDir(repo));
    } finally {
      setVerifierPlatformForTests(undefined);
    }
  });

  test("win32 primary-worktree resolution uses the advisory topology channel", async () => {
    const repo = await initRepo({ prefix: "state-roots-primary-" });
    dirs.push(repo);
    setVerifierPlatformForTests("win32");
    try {
      await expect(primaryWorktree(io, repo)).resolves.toBe(canonicalRepoDir(repo));
    } finally {
      setVerifierPlatformForTests(undefined);
    }
  });

  test("win32 topology resolution uses the advisory channel without refusal warnings", async () => {
    const { repo, wt } = await linkedSession();
    const warnings = captureWarnings();
    setVerifierPlatformForTests("win32");
    try {
      const roots = await resolveStateRoots(wt, io);
      expect(roots.primaryRoot).toBe(canonicalRepoDir(repo));
      expect(roots.isPrimary).toBe(false);
      expect(warnings).toEqual([]);
    } finally {
      setVerifierPlatformForTests(undefined);
    }
  });

  test.skipIf(process.platform === "win32")("a foreign exclude rule warns loudly, naming the path, and still resolves the primary", async () => {
    const { repo, wt } = await linkedSession();
    await writeFile(join(repo, ".git", "info", "exclude"), "secret-payload.txt\n");
    const warnings = captureWarnings();
    const roots = await resolveStateRoots(wt, io);
    expect(roots.primaryRoot).toBe(canonicalRepoDir(repo));
    expect(roots.isPrimary).toBe(false);
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0]).toContain("EVIDENCE-REFUSED");
    expect(warnings[0]).toContain("info/exclude");
  });
});
