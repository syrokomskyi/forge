import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { it, expect } from "vitest";
import { evaluateIntegrationReviewEvidence } from "./review-evidence-gate.ts";

it("records current review preflight behavior with a dangling remote HEAD", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "forge-f0050-"));
  const root = join(tmp, "checkout");
  const remote = join(tmp, "remote.git");
  await mkdir(root);
  execFileSync("git", ["init", "--bare", "-q", "-b", "develop", remote]);
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  try {
    git("init", "-q", "-b", "develop");
    git("config", "user.name", "fixture");
    git("config", "user.email", "fixture@example.invalid");
    await writeFile(join(root, "file"), "base\n");
    git("add", "file"); git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    git("remote", "add", "origin", remote);
    git("-c", "protocol.file.allow=always", "push", "-q", "origin", "develop");
    git("update-ref", "refs/remotes/origin/develop", base);
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    await writeFile(join(root, "file"), "candidate\n");
    git("commit", "-qam", "docs: candidate");
    const evaluate = () => evaluateIntegrationReviewEvidence({ workspaceRoot: root, base, head: "HEAD", reviewsDir: "docs/reviews" });
    const broken = await evaluate();
    expect(broken.unverifiable).toBe(false);
    expect(broken.failures).toEqual([]);
    expect(git("symbolic-ref", "refs/remotes/origin/HEAD")).toBe("refs/remotes/origin/main");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
    const repaired = await evaluate();

    expect(repaired.unverifiable).toBe(false);
  } finally { await rm(tmp, { recursive: true, force: true }); }
});
