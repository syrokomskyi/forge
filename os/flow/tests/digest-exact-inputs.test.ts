/*
<MODULE_CONTRACT>
<purpose>RFC-0027 evidence: digest attestation is bound to exact collector
inputs — ignored output-only writes are inert, semantic worktree inputs are
decisive, and ignored output scale no longer prevents persistence.</purpose>
<non-goals>
  <item>No push-side coverage — flow-push-attest.test.ts owns the consumer.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0027: exact digest input attestation tests</item>
</CHANGE_SUMMARY>
*/

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import {
  collectDigest,
  digestInputHash,
  observeDigestInputs,
  PERSISTED_DIGESTS_DIR,
} from "../digest.ts";
import { consultProbe } from "../git.ts";
import { gitExec, initRepoWithOrigin } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => {
  consultProbe.current = null;
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
}, 30_000);

async function unpushedCommit(repo: string, file: string, content: string): Promise<void> {
  await writeFile(join(repo, file), content);
  await gitExec(repo, ["add", file]);
  await gitExec(repo, ["commit", "-m", `add ${file}`]);
}

async function inputHash(repo: string, digest: Awaited<ReturnType<typeof collectDigest>>) {
  const observation = await observeDigestInputs(repo, ambientIo, digest);
  expect(observation.error).toBeNull();
  return digestInputHash(observation.inputs!);
}

describe("digest exact inputs (RFC-0027)", () => {
  it("AC-1/AC-2: observation performs no status consult and ignored output-only writes are inert", async () => {
    const { repo } = await initRepoWithOrigin(dirs, { prefix: "digest-exact-inert-" });
    await unpushedCommit(repo, "work.txt", "w\n");
    const digest = await collectDigest(repo, ambientIo, { fetch: false });
    const before = await inputHash(repo, digest);

    const consults: string[][] = [];
    consultProbe.current = (argv) => consults.push([...argv]);
    await mkdir(join(repo, "node_modules", "generated", "deep"), { recursive: true });
    await writeFile(join(repo, "node_modules", "generated", "deep", "output.txt"), "ignored\n");
    const after = await inputHash(repo, digest);
    consultProbe.current = null;

    expect(after).toBe(before);
    expect(consults.filter((argv) => argv[0] === "status")).toEqual([]);
  }, 90_000);

  it("AC-3: a path-config change in forge.yaml invalidates the input hash", async () => {
    const { repo } = await initRepoWithOrigin(dirs, { prefix: "digest-exact-config-" });
    await unpushedCommit(repo, "work.txt", "w\n");
    const digest = await collectDigest(repo, ambientIo, { fetch: false });
    const before = await inputHash(repo, digest);

    const file = join(repo, "forge.yaml");
    await writeFile(file, `${await readFile(file, "utf8")}paths:\n  specsDir: docs/other-specs\n`);
    expect(await inputHash(repo, digest)).not.toBe(before);
  }, 90_000);

  it("AC-4: an ignored tree beyond the worktree capture bound does not prevent persistence", async () => {
    const { repo } = await initRepoWithOrigin(dirs, { prefix: "digest-exact-scale-" });
    await unpushedCommit(repo, "work.txt", "w\n");
    // 32768 is the evidence worktree directory bound. node_modules is ignored
    // by the fixture, so these directories are output noise — not digest inputs.
    const make = await ambientIo.exec("bash", [
      "-lc",
      `cd ${JSON.stringify(join(repo, "node_modules"))} && mkdir -p scale/{0..32769}`,
    ]);
    expect(make.exitCode).toBe(0);

    const digest = await collectDigest(repo, ambientIo, { fetch: false });
    expect(digest.digestPersistence?.state).toBe("persisted");
    const persisted = JSON.parse(
      await readFile(join(repo, ".git", PERSISTED_DIGESTS_DIR, `${digest.digestId}.json`), "utf8"),
    ) as { digestId: string };
    expect(persisted.digestId).toBe(digest.digestId);
  }, 120_000);
});
