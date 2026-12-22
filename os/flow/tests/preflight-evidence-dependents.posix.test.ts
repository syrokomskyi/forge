/*
<MODULE_CONTRACT>
<purpose>RFC-0088 AC-6: the integration preflight validates an UNCHANGED RFC
whose evidence the branch deletes, and refuses FLOW-INT-13 naming the deleted
path — the Continuum 2026-12-22 shape without the accidental amendedBy edit.</purpose>
<non-goals>
  <item>The rfc.validate verdict itself is stubbed; V-59 is covered by validate-terminal-delta.posix.test.ts.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0088: AC-6 probe</item>
  <item>review r2 F-10: emptied evidence directories are dependents</item>
  <item>review r3 F-12: unreadable directory listing is unverifiable</item>
  <item>review r1 F-3/F-5: unreadable delta refuses; older authority named as version skew</item>
</CHANGE_SUMMARY>
*/

import { afterEach, describe, expect, it } from "vitest";

import { git } from "../git.ts";
import { runIntegratePreflight } from "../preflight.ts";
import { contentValidationTargets } from "../../rfc/terminal-delta.ts";
import { createOriginGit } from "../../rfc/verification-origin.ts";
import { ambientIo } from "../../../src/utils/io.ts";
import type { CommandRegistry, ForgeCommandDefinition, ForgeInvokeResult, ForgeRegisteredCommandInfo } from "../../../src/types.ts";
import { commit, continuumShape, makeRepo, rfcDoc, rfcPath, type FixtureRepo } from "../../rfc/tests/terminal-fixtures.ts";

const BRANCH = "auto/session-261222-01-fixture";
const TEST_FILE = "packages/app/test/marketplace-preview.test.ts";
let fixture: FixtureRepo | undefined;
afterEach(() => {
  fixture?.cleanup();
  fixture = undefined;
});

function registry(names: string[]): CommandRegistry {
  return {
    listCommandNames: () => names,
    listCommands: () => names.map((name) => ({ name, provider: "workspace", description: "", scope: "workspace", flags: {} }) as ForgeRegisteredCommandInfo),
    getCommand: (name: string) => (names.includes(name) ? ({ name } as ForgeCommandDefinition) : undefined),
  };
}

function preflight(
  repo: string,
  invoke: (name: string, flags?: Record<string, unknown>) => Promise<ForgeInvokeResult>,
  runGit: typeof git = git,
) {
  return runIntegratePreflight(
    {
      primary: repo,
      branchWorktree: repo,
      branch: BRANCH,
      invokeRoot: repo,
      io: ambientIo,
      worktreeDirty: { entries: [], toleratedState: [] },
      commandRegistry: registry(["rfc.validate"]),
      invoke: invoke as never,
    },
    {
      runGit,
      runStatusTracked: async () => ({ entries: [], toleratedState: [], vanished: false }),
      runCurrentBranch: async () => "develop",
    },
  );
}

describe("RFC-0088 AC-6: evidence dependents enter content validation", () => {
  it("an unchanged terminal RFC whose evidence is deleted is validated and refuses FLOW-INT-13 naming the path", async () => {
    fixture = makeRepo({ ...continuumShape(), [rfcPath("RFC-0020")]: rfcDoc({ id: "RFC-0020", status: "accepted" }) }, BRANCH);
    commit(fixture.repo, "implement: RFC-0020 removes the preview page", {
      [TEST_FILE]: null,
      [rfcPath("RFC-0020")]: rfcDoc({ id: "RFC-0020", status: "accepted", title: "changed" }),
    });
    const calls: string[] = [];
    const result = await preflight(fixture.repo, async (name, flags) => {
      calls.push(`${name}:${String(flags?.["id"])}`);
      return flags?.["id"] === "RFC-0004"
        ? ({ ok: false, exitCode: 1, summary: "1 error found" } as ForgeInvokeResult)
        : ({ ok: true, exitCode: 0 } as ForgeInvokeResult);
    });
    expect(calls).toEqual(["rfc.validate:RFC-0020", "rfc.validate:RFC-0004"]);
    expect(result.ok).toBe(false);
    expect(result.refuse?.ruleId).toBe("FLOW-INT-13");
    expect(result.refuse?.message).toContain(`the branch deletes ${TEST_FILE}, which RFC-0004 names as evidence`);
    expect(result.refuse?.fixHint).toContain(`restore ${TEST_FILE}`);
  }, 30_000);

  it("contentValidationTargets lists the dependent with its deleted path", async () => {
    fixture = makeRepo(continuumShape(), BRANCH);
    commit(fixture.repo, "chore: drop the preview test", { [TEST_FILE]: null });
    const targets = await contentValidationTargets(createOriginGit(fixture.repo), "develop", "HEAD");
    expect(targets.changedIds).toEqual([]);
    expect(targets.dependents).toEqual([{ rfcId: "RFC-0004", deletedPath: TEST_FILE }]);
    expect(targets.ids).toEqual(["RFC-0004"]);
  });

  it("an evidence directory the branch empties makes its RFC a dependent; a partly kept one does not (review r2 F-10)", async () => {
    const dirRfc = rfcDoc({ id: "RFC-0006", status: "implemented", probes: { "AC-1": "packages/app/fixtures" } })
      .replace("probe: test", "probe: file-exists").replace('file: "packages/app/fixtures"', 'path: "packages/app/fixtures"').replace("    expect:\n      exitCode: 0\n", "");
    fixture = makeRepo({
      ...continuumShape(),
      [rfcPath("RFC-0006", "fixtures")]: dirRfc,
      "packages/app/fixtures/a.json": "{}\n",
      "packages/app/fixtures/b.json": "{}\n",
    }, BRANCH);
    commit(fixture.repo, "chore: drop one fixture", { "packages/app/fixtures/a.json": null });
    expect((await contentValidationTargets(createOriginGit(fixture.repo), "develop", "HEAD")).dependents).toEqual([]);
    commit(fixture.repo, "chore: drop the fixtures", { "packages/app/fixtures/b.json": null });
    const targets = await contentValidationTargets(createOriginGit(fixture.repo), "develop", "HEAD");
    expect(targets.dependents).toEqual([{ rfcId: "RFC-0006", deletedPath: "packages/app/fixtures" }]);
  });

  it("an unreadable evidence-directory listing makes the targets unverifiable (review r3 F-12)", async () => {
    const dirRfc = rfcDoc({ id: "RFC-0006", status: "implemented", probes: { "AC-1": "packages/app/fixtures" } })
      .replace("probe: test", "probe: file-exists").replace('file: "packages/app/fixtures"', 'path: "packages/app/fixtures"').replace("    expect:\n      exitCode: 0\n", "");
    fixture = makeRepo({ ...continuumShape(), [rfcPath("RFC-0006", "fixtures")]: dirRfc, "packages/app/fixtures/a.json": "{}\n" }, BRANCH);
    commit(fixture.repo, "chore: drop the fixtures", { "packages/app/fixtures/a.json": null });
    const origin = createOriginGit(fixture.repo);
    const failingDirListing = (args: string[]) =>
      args[0] === "ls-tree" && args.at(-1) === "packages/app/fixtures/" ? Promise.resolve(null) : origin.run(args);
    const targets = await contentValidationTargets(failingDirListing, "develop", "HEAD");
    expect(targets.unverifiable).toBe(true);
  });

  it("a branch that deletes nothing an RFC names validates only its changed RFCs", async () => {
    fixture = makeRepo({ ...continuumShape(), "packages/app/src/old.ts": "export {};\n" }, BRANCH);
    commit(fixture.repo, "chore: drop dead code", { "packages/app/src/old.ts": null });
    const targets = await contentValidationTargets(createOriginGit(fixture.repo), "develop", "HEAD");
    expect(targets.ids).toEqual([]);
  });

  it("an unreadable branch delta refuses FLOW-INT-13 instead of validating nothing (review r1 F-3)", async () => {
    fixture = makeRepo(continuumShape(), BRANCH);
    commit(fixture.repo, "chore: drop the preview test", { [TEST_FILE]: null });
    const calls: string[] = [];
    const failingDiff: typeof git = async (cwd, io, args, ...rest) =>
      args[0] === "diff" && args.includes("--name-status")
        ? { exitCode: 128, stdout: "", stderr: "fatal: bad object" }
        : git(cwd, io, args, ...rest);
    const result = await preflight(fixture.repo, async (name, flags) => {
      calls.push(`${name}:${String(flags?.["id"])}`);
      return { ok: true, exitCode: 0 } as ForgeInvokeResult;
    }, failingDiff);
    expect(calls).toEqual([]);
    expect(result.ok).toBe(false);
    expect(result.refuse?.ruleId).toBe("FLOW-INT-13");
    expect(result.refuse?.message).toContain("could not be read");
  }, 30_000);

  it("an unreadable RFC listing at HEAD refuses instead of dropping the dependents", async () => {
    fixture = makeRepo(continuumShape(), BRANCH);
    commit(fixture.repo, "chore: drop the preview test", { [TEST_FILE]: null });
    const failingListing: typeof git = async (cwd, io, args, ...rest) =>
      args[0] === "ls-tree" && args.includes("docs/rfcs")
        ? { exitCode: 128, stdout: "", stderr: "fatal: not a tree object" }
        : git(cwd, io, args, ...rest);
    const result = await preflight(fixture.repo, async () => ({ ok: true, exitCode: 0 }) as ForgeInvokeResult, failingListing);
    expect(result.refuse?.ruleId).toBe("FLOW-INT-13");
  }, 30_000);

  it("an authority that predates --delta-evidence-only is named as version skew (review r1 F-5)", async () => {
    fixture = makeRepo(continuumShape(), BRANCH);
    commit(fixture.repo, "chore: drop the preview test", { [TEST_FILE]: null });
    const result = await preflight(fixture.repo, async () =>
      ({ ok: false, exitCode: 2, summary: "KERNEL-FLAG-01: unknown flag --delta-evidence-only for rfc.validate" }) as ForgeInvokeResult);
    expect(result.refuse?.ruleId).toBe("FLOW-INT-13");
    expect(result.refuse?.message).toContain("predates RFC-0088");
    expect(result.refuse?.data).toMatchObject({ versionSkew: "delta-evidence-only" });
  }, 30_000);
});
