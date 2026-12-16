/*
<MODULE_CONTRACT>
<purpose>RFC-0082 ignored-path taxonomy tests: shared regenerable rules, machine-local lock shapes, consumer declarations, and fail-closed protected defaults.</purpose>
<non-goals><item>No full teardown carry-over matrix — worktree-removal tests own that integration behavior.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0082: taxonomy authority acceptance coverage</item></CHANGE_SUMMARY>
*/

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { classifyDirtyPath } from "../dirty-classify.ts";
import { isDisposableCachePath } from "../disposable-cache.ts";
import {
  classifyIgnoredPath,
  classifyIgnoredPaths,
  IgnoredPathTaxonomyConfigError,
} from "../ignored-path-taxonomy.ts";
import { scanIgnoredRemovalPaths } from "../git.ts";
import { worktreeFreeze } from "../worktree-freeze.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

function configWithPaths(paths: string[]): string {
  return `schema: forge/config@1
project:
  name: fixture
paths: {}
bindings:
  schema: forge/bindings@1
  commands: {}
  paths:
${paths.join("\n")}
`;
}

describe("ignored path taxonomy (RFC-0082)", () => {
  it("AC-1: node_modules at any depth is regenerable in taxonomy, dirt classification, and freeze", async () => {
    const path = "services/api/node_modules/pkg/.gitignore";
    expect(classifyIgnoredPath(path)).toMatchObject({ class: "regenerable", remedy: "remove", source: "builtin" });
    expect(classifyDirtyPath(path)).toBe("disposable");
    expect(isDisposableCachePath(path)).toBe(true);

    const repo = await initRepo({ prefix: "ignored-tax-freeze-" });
    dirs.push(repo);
    await mkdir(join(repo, "services/api/node_modules/pkg"), { recursive: true });
    await writeFile(join(repo, "services/api/node_modules/pkg/.gitignore"), "first\n");
    const before = await worktreeFreeze(repo);
    await writeFile(join(repo, "services/api/node_modules/pkg/.gitignore"), "changed\n");
    expect(await worktreeFreeze(repo)).toBe(before);
  });

  it("AC-2: runtime-owned lock shapes are machine-local while package-manager lockfiles stay protected", async () => {
    for (const path of [
      ".rfc-locks/rfc-1683.lock",
      ".rfc-locks/rfc-1683.lock.released.20261216T010000Z",
      ".werkstatt/locks/queue.lock.break.1234",
      ".git/forge/integrate.lock",
    ]) {
      expect(classifyIgnoredPath(path), path).toMatchObject({
        class: "machine-local",
        remedy: "remove-after-process-scan",
      });
    }
    expect(classifyIgnoredPath("pnpm-lock.yaml").class).toBe("protected");
    expect(classifyIgnoredPath("package-lock.json").class).toBe("protected");
    expect(classifyIgnoredPath("src/real-data.lock").class).toBe("protected");

    const repo = await initRepo({ prefix: "ignored-tax-lockscan-" });
    dirs.push(repo);
    await mkdir(join(repo, ".rfc-locks"), { recursive: true });
    await writeFile(join(repo, ".rfc-locks/rfc-1683.lock"), "pid\n");
    await writeFile(join(repo, ".gitignore"), ".rfc-locks/\n");
    await gitExec(repo, ["add", ".gitignore"]);
    await gitExec(repo, ["commit", "-m", "ignore locks"]);
    const scan = await scanIgnoredRemovalPaths(repo);
    expect(scan.machineLocal.map((item) => item.path)).toEqual([".rfc-locks/rfc-1683.lock"]);
    expect(scan.protected).toEqual([]);
  });

  it("AC-3: consumer regenerableCaches declare roots and cannot overlap built-in durable roots", async () => {
    const repo = await initRepo({ prefix: "ignored-tax-config-" });
    dirs.push(repo);
    await writeFile(join(repo, "forge.yaml"), configWithPaths([
      "    regenerableCaches:",
      "      - .cache/",
      "    durableEvidence:",
      "      - docs/.index/checks/",
    ]));
    const verdicts = await classifyIgnoredPaths(repo, [".cache/kernel-cache.db", "docs/.index/checks/counters.jsonl"], ambientIo);
    expect(verdicts[0]).toMatchObject({ class: "regenerable", source: "consumer-binding" });
    expect(verdicts[1]).toMatchObject({ class: "durable-evidence" });

    await writeFile(join(repo, "forge.yaml"), configWithPaths([
      "    regenerableCaches:",
      "      - missions/",
    ]));
    await expect(classifyIgnoredPaths(repo, ["missions/m1/x"], ambientIo)).rejects.toBeInstanceOf(IgnoredPathTaxonomyConfigError);
  });

  it("unknown ignored paths remain fail-closed protected", async () => {
    expect(classifyIgnoredPath("docs/.index/checks/custom-state.db")).toMatchObject({
      class: "protected",
      source: "default-protected",
      remedy: "refuse",
    });
    expect(classifyDirtyPath("docs/.index/checks/custom-state.db")).toBe("work");
  });
});
