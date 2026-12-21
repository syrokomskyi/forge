/*
<MODULE_CONTRACT>
<purpose>flow.publication.retry tests (F-0064): a pushed-but-unpublished
tag republishes through the governed surface — publishTag re-runs, the
same publish journal record flow.push writes lands, and the tag leaves
the pending set; a tag that is not pending refuses FLOW-RETRY-01; a tag
whose line no longer exists refuses FLOW-RETRY-02; a failing extraction
keeps the tag pending without a journal record.</purpose>
<non-goals>
  <item>No real repo-extract — the fixture installs node_modules/.bin/repo-extract.</item>
  <item>Never touches the enclosing repository — all fixtures are mkdtemp repos.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>F-0064: flow.publication.retry tests — happy-path republication, pending-gate refusals, line-resolution refusal, failure keeps pending</item>
</CHANGE_SUMMARY>
*/

import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { retryPublication } from "../handlers/flow-publication-retry.ts";
import { pushFlow } from "../handlers/flow-push.ts";
import { markerContent } from "../markers.ts";
import { releaseTagAnnotation, writeReleaseTag } from "../release-tags.ts";
import { commonGitDir, readJournal } from "../registry.ts";
import { gitExec, initRepoWithOrigin, rmrfSettled } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rmrfSettled(dir);
  }
  delete process.env["FAKE_EXTRACT_FAIL"];
}, 20_000);

async function addPackageLine(repo: string): Promise<void> {
  await mkdir(join(repo, "packages", "lib"), { recursive: true });
  await writeFile(
    join(repo, "packages", "lib", "extract.config.yaml"),
    "standalone: true\ndestName: lib-export\n",
  );
  await writeFile(
    join(repo, "packages", "lib", "package.json"),
    '{\n  "name": "lib",\n  "version": "2.1.0"\n}\n',
  );
  await writeFile(join(repo, "packages", "lib", "forge.generated.yaml"), markerContent("test"));
  await gitExec(repo, ["add", "-A"]);
  await gitExec(repo, ["commit", "-m", "package line lib"]);
  const push = await gitExec(repo, ["push", "origin", "develop"]);
  if (push.exitCode !== 0) throw new Error(`push failed: ${push.stderr}`);
}

async function tag(repo: string, name: string, line: string, version: string): Promise<void> {
  const tip = (await gitExec(repo, ["rev-parse", "develop"])).stdout.trim();
  const res = await writeReleaseTag(repo, ambientIo, {
    name,
    target: tip,
    annotation: releaseTagAnnotation({
      tag: name,
      line,
      version,
      level: "minor",
      previous: null,
      rfcs: [],
      fingerprints: {},
    }),
  });
  if (res.exitCode !== 0) throw new Error(`tag ${name} failed: ${res.stderr}`);
}

/** Manufacture exactly the F-0064 shape: the tag reached origin through a
 * push whose publication half died mid-flight (fake extract failure). */
async function makePending(repo: string, name: string): Promise<void> {
  await tag(repo, name, "lib", name.split("@")[1]!);
  process.env["FAKE_EXTRACT_FAIL"] = "1";
  const { collectDigest } = await import("../digest.ts");
  const digest = await collectDigest(repo, ambientIo, { fetch: false });
  await pushFlow(repo, ambientIo, { digest: digest.digestId, dryRun: false });
  delete process.env["FAKE_EXTRACT_FAIL"];
}

describe("flow.publication.retry (F-0064)", () => {
  it("republishes a pending tag — publish journal record, no longer pending", async () => {
    const { repo } = await initRepoWithOrigin(dirs, {
      prefix: "flow-retry-",
      fakeExtract: true,
    });
    await addPackageLine(repo);
    await makePending(repo, "lib@1.0.0");

    const common = await commonGitDir(ambientIo, repo);
    const before = await readJournal(ambientIo, common);
    expect(before.filter((e) => e.event === "publish")).toEqual([]);

    const res = await retryPublication(repo, ambientIo, { tag: "lib@1.0.0" });
    expect(res.diagnostics).toEqual([]);
    expect(res.journaled).toBe(true);
    expect(res.publication?.status).toBe("published");
    expect(res.publication?.destHead).toMatch(/^[0-9a-f]{40}$/);

    const after = await readJournal(ambientIo, common);
    const published = after.filter((e) => e.event === "publish");
    expect(published.map((e) => e.branch)).toEqual(["lib@1.0.0"]);
    expect(published[0]!.sha).toBe(res.publication!.destHead);

    // A second retry refuses — the tag is no longer pending.
    const again = await retryPublication(repo, ambientIo, { tag: "lib@1.0.0" });
    expect(again.journaled).toBe(false);
    expect(again.diagnostics.map((d) => d.ruleId)).toEqual(["FLOW-RETRY-01"]);
  }, 60_000);

  it("refuses FLOW-RETRY-01 for a tag that was never pushed", async () => {
    const { repo } = await initRepoWithOrigin(dirs, {
      prefix: "flow-retry-",
      fakeExtract: true,
    });
    await addPackageLine(repo);
    await tag(repo, "lib@9.9.9", "lib", "9.9.9");

    const res = await retryPublication(repo, ambientIo, { tag: "lib@9.9.9" });
    expect(res.journaled).toBe(false);
    expect(res.publication).toBeNull();
    expect(res.diagnostics.map((d) => d.ruleId)).toEqual(["FLOW-RETRY-01"]);
  }, 60_000);

  it("refuses FLOW-RETRY-01 for an already-retired tag", async () => {
    const { repo } = await initRepoWithOrigin(dirs, {
      prefix: "flow-retry-",
      fakeExtract: true,
    });
    await addPackageLine(repo);
    await makePending(repo, "lib@1.0.0");
    const { retirePublication } = await import("../handlers/flow-publication-retire.ts");
    const retired = await retirePublication(repo, ambientIo, {
      tag: "lib@1.0.0",
      reason: "never ships",
    });
    expect(retired.retired).toBe("lib@1.0.0");

    const res = await retryPublication(repo, ambientIo, { tag: "lib@1.0.0" });
    expect(res.journaled).toBe(false);
    expect(res.diagnostics.map((d) => d.ruleId)).toEqual(["FLOW-RETRY-01"]);
  }, 60_000);

  it("refuses FLOW-RETRY-02 when the tag's line no longer exists", async () => {
    const { repo } = await initRepoWithOrigin(dirs, {
      prefix: "flow-retry-",
      fakeExtract: true,
    });
    await addPackageLine(repo);
    await makePending(repo, "lib@1.0.0");
    await rm(join(repo, "packages", "lib", "extract.config.yaml"));
    await gitExec(repo, ["add", "-A"]);
    await gitExec(repo, ["commit", "-m", "drop the line"]);

    const res = await retryPublication(repo, ambientIo, { tag: "lib@1.0.0" });
    expect(res.journaled).toBe(false);
    expect(res.publication).toBeNull();
    expect(res.diagnostics.map((d) => d.ruleId)).toEqual(["FLOW-RETRY-02"]);
  }, 60_000);

  it("a failing republication keeps the tag pending without a journal record", async () => {
    const { repo } = await initRepoWithOrigin(dirs, {
      prefix: "flow-retry-",
      fakeExtract: true,
    });
    await addPackageLine(repo);
    await makePending(repo, "lib@1.0.0");

    process.env["FAKE_EXTRACT_FAIL"] = "1";
    const res = await retryPublication(repo, ambientIo, { tag: "lib@1.0.0" });
    delete process.env["FAKE_EXTRACT_FAIL"];
    expect(res.journaled).toBe(false);
    expect(res.diagnostics.map((d) => d.ruleId)).toEqual(["FLOW-PUSH-05"]);

    const common = await commonGitDir(ambientIo, repo);
    const journal = await readJournal(ambientIo, common);
    expect(journal.filter((e) => e.event === "publish")).toEqual([]);

    // …and once the cause is fixed, the same surface completes the recovery.
    const recovered = await retryPublication(repo, ambientIo, { tag: "lib@1.0.0" });
    expect(recovered.journaled).toBe(true);
  }, 60_000);
});
