/*
<MODULE_CONTRACT>
<purpose>Direct tests for the FLOW-INT-19 duplicate governance-id scanner —
same-branch file-family collisions are refuse-worthy evidence even before a
develop-side comparison can prove them.</purpose>
<non-goals><item>Full flow.integrate orchestration remains covered in os/flow/tests.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0028: same-branch friction evidence duplicate scanner tests</item></CHANGE_SUMMARY>
*/

// @vitest-environment node

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import { ambientIo } from "../../src/utils/io.ts";
import { scanDuplicateGovernanceIds } from "./dup-id-scan.ts";

async function makeRepo(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "forge-dup-id-"));
  execFileSync("git", ["init", "-q", "-b", "develop"], { cwd: root });
  execFileSync("git", ["config", "user.email", "dup-test@example.invalid"], { cwd: root });
  execFileSync("git", ["config", "user.name", "dup-test"], { cwd: root });
  await writeFile(path.join(root, "seed.txt"), "seed\n");
  execFileSync("git", ["add", "."], { cwd: root });
  execFileSync("git", ["commit", "-qm", "seed"], { cwd: root });
  execFileSync("git", ["checkout", "-qb", "auto/test"], { cwd: root });
  return root;
}

describe("scanDuplicateGovernanceIds", () => {
  it("detects duplicate friction ids introduced in the same branch across yaml/yml evidence files", async () => {
    const root = await makeRepo();
    await mkdir(path.join(root, "docs/frictions"), { recursive: true });
    await writeFile(path.join(root, "docs/frictions/F-0001.yaml"), "id: F-0001\n");
    await writeFile(path.join(root, "docs/frictions/F-0001.yml"), "id: F-0001\n");
    execFileSync("git", ["add", "."], { cwd: root });
    execFileSync("git", ["commit", "-qm", "add duplicate evidence"], { cwd: root });

    const result = await scanDuplicateGovernanceIds(root, ambientIo, "develop", "HEAD");
    expect(result.complete).toBe(true);
    expect(result.fileIds).toEqual([
      expect.objectContaining({ id: "F-0001", onDevelop: "(same branch)" }),
    ]);
  });

  it("marks evidence incomplete when develop git grep fails instead of treating it as no match", async () => {
    const root = await makeRepo();
    execFileSync("git", ["checkout", "-q", "develop"], { cwd: root });
    await mkdir(path.join(root, "packages/x"), { recursive: true });
    await writeFile(path.join(root, "packages/x/existing.ts"), "export const x = { id: \"FLOW-INT-25\" };\n");
    execFileSync("git", ["add", "."], { cwd: root });
    execFileSync("git", ["commit", "-qm", "develop rule"], { cwd: root });
    execFileSync("git", ["checkout", "-q", "auto/test"], { cwd: root });
    await mkdir(path.join(root, "packages/x"), { recursive: true });
    await writeFile(path.join(root, "packages/x/rule.ts"), "export const y = { id: \"FLOW-INT-25\" };\n");
    execFileSync("git", ["add", "."], { cwd: root });
    execFileSync("git", ["commit", "-qm", "branch rule"], { cwd: root });
    const io = {
      ...ambientIo,
      exec: async (command: string, args: string[], opts?: Parameters<typeof ambientIo.exec>[2]) => {
        if (command === "git" && args.includes("grep")) return { exitCode: 128, stdout: "", stderr: "injected" };
        return ambientIo.exec(command, args, opts);
      },
    };
    const result = await scanDuplicateGovernanceIds(root, io, "develop", "HEAD");
    expect(result.complete).toBe(false);
  });

});
