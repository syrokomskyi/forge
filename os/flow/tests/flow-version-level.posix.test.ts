/*
<MODULE_CONTRACT>
<purpose>Pending-level tests (RFC-1488: AC-3): commits carrying X-RFC
trailers are resolved through the canonical RFC reader against the temp
repo's docs/rfcs, repo-line release annotations re-inherit consumed RFC
signals into impacted package lines, the highest declared versionBump wins,
missing bumps fall back to patch, and a missing RFC file reports FLOW-VER-03
while still counting patch.</purpose>
<non-goals>
  <item>No tag selection — flow-version.posix.test.ts owns the derived-version math.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>F-0011: reproduce and cover repo-window package-line bump inheritance</item>
  <item>RFC-1488: step 4 — pending-level tests (X-RFC + versionBump)</item>
  <item>RFC-1488: steps 2-4 — release tags, pending level (X-RFC + versionBump), flow.version command</item>
  <item>RFC-1488: review r1 — parse guard, door/rules metadata, id-exact RFC binding, refname precision, FLOW-09 top-level anchor, test cleanup</item>
</CHANGE_SUMMARY>
*/

import { mkdir,writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { collectFlowVersion } from "../handlers/flow-version.ts";
import { releaseTagAnnotation } from "../release-tags.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rmrfSettled(dir);
  }
});

async function rfc(
  repo: string,
  id: string,
  versionBump: string,
  packagesImpacted?: string[],
): Promise<void> {
  const file = `docs/rfcs/${id.toLowerCase()}-test.md`;
  const impacts =
    packagesImpacted === undefined
      ? ""
      : packagesImpacted.length === 0
        ? "packagesImpacted: []\n"
        : `packagesImpacted:\n${packagesImpacted.map((p) => `  - ${p}\n`).join("")}`;
  await mkdir(join(repo, "docs/rfcs"), { recursive: true });
  await writeFile(
    join(repo, file),
    `---\nid: ${id}\ntitle: test\nstatus: accepted\nversionBump: ${versionBump}\n${impacts}---\n\n# ${id}\n`,
  );
}

async function commitWithTrailer(repo: string, message: string, rfcId: string | null): Promise<void> {
  const args = ["commit", "--allow-empty", "-m", message];
  if (rfcId !== null) args.push("--trailer", `X-RFC: ${rfcId}`);
  const result = await gitExec(repo, args);
  if (result.exitCode !== 0) throw new Error(`commit failed: ${result.stderr}`);
}

async function repoWithTag(): Promise<string> {
  const repo = await initRepo({ prefix: "flow-lvl-" });
  dirs.push(repo);
  await writeFile(join(repo, "package.json"), '{ "version": "1.0.0" }\n');
  await gitExec(repo, ["add", "package.json"]);
  await gitExec(repo, ["commit", "-m", "version 1.0.0"]);
  const tag = await gitExec(repo, ["tag", "-a", "v1.0.0", "-m", "release v1.0.0"]);
  if (tag.exitCode !== 0) throw new Error(tag.stderr);
  return repo;
}

async function tagRelease(
  repo: string,
  name: string,
  line: string,
  version: string,
  level: string,
  rfcs: string[],
): Promise<void> {
  const annotation = releaseTagAnnotation({
    tag: name,
    line,
    version,
    level,
    previous: null,
    rfcs,
    fingerprints: {},
  });
  const tag = await gitExec(repo, ["tag", "-a", name, "-m", annotation]);
  if (tag.exitCode !== 0) throw new Error(`tag ${name} failed: ${tag.stderr}`);
}

async function commitAll(repo: string, message: string): Promise<void> {
  await gitExec(repo, ["add", "-A"]);
  const commit = await gitExec(repo, ["commit", "-m", message]);
  if (commit.exitCode !== 0) throw new Error(`commit failed: ${commit.stderr}`);
}

async function monoRepoWithLibLine(): Promise<string> {
  const repo = await initRepo({ prefix: "flow-lvl-inherit-" });
  dirs.push(repo);
  await mkdir(join(repo, "packages/lib"), { recursive: true });
  await writeFile(join(repo, "package.json"), '{ "version": "1.0.0" }\n');
  await writeFile(join(repo, "pnpm-workspace.yaml"), "packages:\n  - 'packages/*'\n");
  await writeFile(join(repo, "packages/lib/package.json"), '{ "version": "2.0.0" }\n');
  await writeFile(join(repo, "packages/lib/extract.config.yaml"), "schema: extract\n");
  await commitAll(repo, "config");
  await tagRelease(repo, "v1.0.0", "repo", "1.0.0", "patch", []);
  await tagRelease(repo, "lib@2.0.0", "lib", "2.0.0", "patch", []);
  return repo;
}

async function commitLibWork(repo: string, file = "feature.txt"): Promise<void> {
  await writeFile(join(repo, "packages/lib", file), "lib work\n");
  await commitAll(repo, `lib ${file}`);
}

async function repoWithConsumedMajorRfc(packagesImpacted?: string[]): Promise<string> {
  const repo = await monoRepoWithLibLine();
  await rfc(repo, "RFC-1400", "major", packagesImpacted);
  await commitAll(repo, "rfc");
  await commitLibWork(repo);
  await tagRelease(repo, "v2.0.0", "repo", "2.0.0", "major", ["RFC-1400"]);
  return repo;
}

describe("pending level via flow.version", () => {
  it("AC-3: patch + minor trailers report level minor and the bumped nextVersion", async () => {
    const repo = await repoWithTag();
    await rfc(repo, "RFC-1486", "patch");
    await rfc(repo, "RFC-1488", "minor");
    await gitExec(repo, ["add", "docs/rfcs"]);
    await gitExec(repo, ["commit", "-m", "rfcs"]);
    await commitWithTrailer(repo, "patch change", "RFC-1486");
    await commitWithTrailer(repo, "minor change", "RFC-1488");

    const { data, diagnostics } = await collectFlowVersion(repo, ambientIo, "repo");
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const line = data.lines[0];
    expect(line?.level).toBe("minor");
    expect(line?.nextVersion).toBe("1.1.0");
    expect(line?.rfcs).toEqual([
      { id: "RFC-1486", versionBump: "patch" },
      { id: "RFC-1488", versionBump: "minor" },
    ]);
  });

  it("commits without usable trailers fall back to patch", async () => {
    const repo = await repoWithTag();
    await commitWithTrailer(repo, "no trailer", null);

    const { data } = await collectFlowVersion(repo, ambientIo, "repo");
    expect(data.lines[0]?.level).toBe("patch");
    expect(data.lines[0]?.nextVersion).toBe("1.0.1");
  });

  it("a major trailer beats minor and patch", async () => {
    const repo = await repoWithTag();
    await rfc(repo, "RFC-1400", "major");
    await gitExec(repo, ["add", "docs/rfcs"]);
    await gitExec(repo, ["commit", "-m", "rfcs"]);
    await commitWithTrailer(repo, "breaking", "RFC-1400");

    const { data } = await collectFlowVersion(repo, ambientIo, "repo");
    expect(data.lines[0]?.level).toBe("major");
    expect(data.lines[0]?.nextVersion).toBe("2.0.0");
  });

  it("a trailer naming a missing RFC warns FLOW-VER-03 and still counts patch", async () => {
    const repo = await repoWithTag();
    await commitWithTrailer(repo, "ghost", "RFC-9999");

    const { data, diagnostics } = await collectFlowVersion(repo, ambientIo, "repo");
    const ver03 = diagnostics.filter((d) => d.ruleId === "FLOW-VER-03");
    expect(ver03).toHaveLength(1);
    expect(ver03[0]?.message).toContain("RFC-9999");
    expect(data.lines[0]?.level).toBe("patch");
    expect(data.lines[0]?.rfcs).toEqual([{ id: "RFC-9999", versionBump: null }]);
  });

  // F-0011 reproduction — pre-fix sha f65ce094ef277d989f044d590fb0ba9257d79abc.
  it("inherits a consumed repo-window RFC major for an impacted package line", async () => {
    const repo = await repoWithConsumedMajorRfc(["packages/lib"]);

    const { data, diagnostics } = await collectFlowVersion(repo, ambientIo, "lib");
    expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const line = data.lines[0];
    expect(line?.level).toBe("major");
    expect(line?.nextVersion).toBe("3.0.0");
    expect(line?.rfcs).toEqual([{ id: "RFC-1400", versionBump: "major" }]);
  });

  it("inherits a consumed repo-window RFC major when the impact list is empty", async () => {
    const repo = await repoWithConsumedMajorRfc([]);

    const { data } = await collectFlowVersion(repo, ambientIo, "lib");
    expect(data.lines[0]?.level).toBe("major");
    expect(data.lines[0]?.nextVersion).toBe("3.0.0");
  });

  it("does not inherit a repo-window RFC that explicitly impacts another package", async () => {
    const repo = await repoWithConsumedMajorRfc(["packages/forge"]);

    const { data } = await collectFlowVersion(repo, ambientIo, "lib");
    expect(data.lines[0]?.level).toBe("patch");
    expect(data.lines[0]?.nextVersion).toBe("2.0.1");
    expect(data.lines[0]?.rfcs).toEqual([]);
  });

  it("does not inherit a repo-window RFC for package work committed after that window", async () => {
    const repo = await monoRepoWithLibLine();
    await rfc(repo, "RFC-1400", "major", ["lib"]);
    await commitAll(repo, "rfc");
    await writeFile(join(repo, "repo-work.txt"), "repo work\n");
    await commitAll(repo, "repo work");
    await tagRelease(repo, "v2.0.0", "repo", "2.0.0", "major", ["RFC-1400"]);
    await commitLibWork(repo, "after.txt");

    const { data } = await collectFlowVersion(repo, ambientIo, "lib");
    expect(data.lines[0]?.level).toBe("patch");
    expect(data.lines[0]?.nextVersion).toBe("2.0.1");
    expect(data.lines[0]?.rfcs).toEqual([]);
  });
});
