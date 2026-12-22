/*
<MODULE_CONTRACT>
<purpose>RFC-0088 AC-9: an X-RFC trailer on a commit undone by a verified git
revert is not counted by the pending release level nor by the integration
digest; an unreverted trailer still is.</purpose>
<non-goals>
  <item>Revert verification itself is covered by rfc-artifact-delta-revert.posix.test.ts.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0088: AC-9 probe</item>
</CHANGE_SUMMARY>
*/

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { collectDigest } from "../digest.ts";
import { pendingLevel } from "../release-level.ts";
import { gitExec, initRepo, remoteAddGitDaemon, rmrfSettled } from "./helpers.ts";
import { commit, revert, sh } from "../../rfc/tests/terminal-fixtures.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

const RFC_MINOR = "---\nid: RFC-9101\nstatus: accepted\nversionBump: minor\n---\n# minor\n";
const RFC_MAJOR = "---\nid: RFC-9102\nstatus: accepted\nversionBump: major\n---\n# major\n";
const REPO_LINE = { id: "repo", tagPrefix: "v", versionFile: "package.json", paths: [] };

async function baseRepo(): Promise<{ repo: string; base: string }> {
  const repo = await initRepo({ prefix: "release-level-reverted-" });
  dirs.push(repo);
  const base = commit(repo, "chore: rfcs", {
    "docs/rfcs/rfc-9101-minor.md": RFC_MINOR,
    "docs/rfcs/rfc-9102-major.md": RFC_MAJOR,
    "package.json": '{"name":"x","version":"1.0.0"}\n',
  });
  return { repo, base };
}

describe("RFC-0088 AC-9: reverted trailers carry no release fact", () => {
  it("pendingLevel ignores the trailer of a verified-reverted commit and keeps the unreverted one", async () => {
    const { repo, base } = await baseRepo();
    const major = commit(repo, "feat: breaking\n\nX-RFC: RFC-9102\n", { "a.txt": "a\n" });
    commit(repo, "feat: additive\n\nX-RFC: RFC-9101\n", { "b.txt": "b\n" });
    const before = await pendingLevel(REPO_LINE, base, ambientIo, repo, { major: 1, minor: 0, patch: 0 });
    expect(before.level).toBe("major");

    revert(repo, major);
    const after = await pendingLevel(REPO_LINE, base, ambientIo, repo, { major: 1, minor: 0, patch: 0 });
    expect(after.rfcs.map((r) => r.id)).toEqual(["RFC-9101"]);
    expect(after.level).toBe("minor");
    expect(after.nextVersion).toBe("1.1.0");
  }, 30_000);

  it("a hand-written inverse is not a verified revert: the trailer still counts", async () => {
    const { repo, base } = await baseRepo();
    commit(repo, "feat: breaking\n\nX-RFC: RFC-9102\n", { "a.txt": "a\n" });
    commit(repo, "chore: undo by hand", { "a.txt": null });
    const level = await pendingLevel(REPO_LINE, base, ambientIo, repo, { major: 1, minor: 0, patch: 0 });
    expect(level.level).toBe("major");
  }, 30_000);

  it("the digest item of the tail does not list the reverted RFC", async () => {
    const repo = await initRepo({ prefix: "digest-reverted-" });
    dirs.push(repo);
    const origin = await mkdtemp(join(tmpdir(), "digest-reverted-origin-"));
    dirs.push(origin);
    await gitExec(origin, ["init", "--bare", "-b", "develop", "."]);
    sh(repo, ["branch", "-f", "develop", "HEAD"]);
    const originUrl = await remoteAddGitDaemon(repo, origin);
    sh(repo, ["switch", "-q", "develop"]);
    await writeFile(
      join(repo, "forge.yaml"),
      `schema: forge/config@1\nproject:\n  name: fixture\npaths: {}\npush:\n  expectedRemote: ${JSON.stringify(originUrl)}\nbindings:\n  schema: forge/bindings@1\n  commands: {}\n  paths:\n    reviewsDir: docs/reviews\n`,
    );
    commit(repo, "chore: anchor", { "docs/rfcs/rfc-9101-minor.md": RFC_MINOR, "docs/rfcs/rfc-9102-major.md": RFC_MAJOR });
    const push = await gitExec(repo, ["push", "-u", "origin", "develop", "main"]);
    expect(push.exitCode, push.stderr).toBe(0);

    const major = commit(repo, "feat: breaking\n\nX-RFC: RFC-9102\n", { "a.txt": "a\n" });
    commit(repo, "feat: additive\n\nX-RFC: RFC-9101\n", { "b.txt": "b\n" });
    revert(repo, major);
    const data = await collectDigest(repo, ambientIo, { fetch: false });
    const rfcs = data.items.flatMap((item) => item.rfcs);
    expect(rfcs).toContain("RFC-9101");
    expect(rfcs).not.toContain("RFC-9102");
  }, 60_000);
});
