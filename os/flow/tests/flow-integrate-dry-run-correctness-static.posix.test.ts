/*
<MODULE_CONTRACT>
<purpose>RFC-0090 AC-4: flow.integrate --dry-run runs correctness.gate --static
from the primary install against the develop tip and refuses CORR-03 for a
manifest reference the base cannot resolve, naming the develop sha it judged;
the failing oracle of the fixture never runs in static mode.</purpose>
<non-goals>
  <item>Static-mode internals are covered by os/correctness/gate/static-mode.posix.test.ts.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0090: AC-4 probe</item>
</CHANGE_SUMMARY>
*/

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { manifestWith, MIGRATION, ORACLE_PATH, RFC_ENTRY } from "../../correctness/gate/tests/gate-fixture.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, installRealPrimaryForge, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-22T12:00:00Z");
const FORGE_CLI = resolve(dirname(fileURLToPath(import.meta.url)), "../../../bin/cli.ts");
const MARK = "@ai-" + "invariant";
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function write(root: string, rel: string, body: string): Promise<void> {
  await mkdir(dirname(join(root, rel)), { recursive: true });
  await writeFile(join(root, rel), body);
}

/** Enforce-mode product whose only oracle would fail if it ran. */
async function productRepo(): Promise<string> {
  const repo = await initRepo({ prefix: "dryrun-corrstatic-" });
  dirs.push(repo);
  await write(repo, "forge.yaml", `schema: forge/config@1\nproject:\n  name: corrstatic\npaths: {}\nbindings:\n  schema: forge/bindings@1\n  commands:\n    checkRun: "node {file}"\n  paths:\n    compassDocs: [docs/requirements.xml]\n    correctnessManifest: docs/correctness.yaml\ncorrectness:\n  mode: enforce\n`);
  await write(repo, "docs/requirements.xml", '<requirements>\n  <meta><document-id>requirements</document-id></meta>\n  <requirement id="REQ-01">x</requirement>\n</requirements>\n');
  await write(repo, "apps/api/wrangler.jsonc", '{ "d1_databases": [{ "binding": "DB", "database_name": "main", "database_id": "x" }] }\n');
  await write(repo, "apps/api/migrations/0001_init.sql", MIGRATION);
  await write(repo, "apps/api/src/dispatch.ts", `export function dispatch(): void {\n  // ${MARK}[INV-dispatch-01]: dispatch moves an approved candidate to queued exactly once\n  //   (checked-by: test:${ORACLE_PATH})\n}\n`);
  await write(repo, ORACLE_PATH, "process.exit(3);\n");
  await write(repo, "docs/correctness.yaml", manifestWith(""));
  await gitExec(repo, ["add", "-A"]);
  await gitExec(repo, ["commit", "-m", "product with manifest"]);
  await gitExec(repo, ["branch", "develop", "HEAD"]);
  await gitExec(repo, ["switch", "develop"]);
  await installRealPrimaryForge(repo, FORGE_CLI);
  return repo;
}

describe("RFC-0090 AC-4: correctness-static predicts CORR-03", () => {
  it("refuses CORR-03 for a reference the develop tip cannot resolve and names that sha", async () => {
    const repo = await productRepo();
    const developSha = (await gitExec(repo, ["rev-parse", "develop"])).stdout.trim();
    const data = await openFlowBranch(repo, ambientIo, { kind: "session", slug: "corrstatic", brief: null, owner: null, dryRun: false, now: NOW });
    expect(data.opened).toBe(true);
    dirs.push(data.worktree!);
    await write(data.worktree!, "docs/correctness.yaml", manifestWith(RFC_ENTRY("RFC-0077/AC-1")));
    await gitExec(data.worktree!, ["commit", "-am", "chore: reference an RFC the base lacks"]);

    const dry = await integrateFlowBranch(repo, ambientIo, { branch: data.branch!, dryRun: true, now: NOW });
    const gate = dry.preflight!.gates.find((g) => g.gate === "correctness-static");
    expect(gate?.verdict, JSON.stringify(gate)).toBe("refuse");
    expect(gate?.ruleId).toBe("CORR-03");
    expect(gate?.message).toContain("RFC-0077");
    expect(gate?.data).toMatchObject({ base: developSha, oracles: "notEvaluated", judgedBy: "primary-install" });
    expect((gate?.data as { note?: string }).note).toBe(`predictive for develop ${developSha}; re-evaluated after rebase`);
    expect(dry.preflight!.gates.find((g) => g.gate === "correctness-gate")?.verdict).toBe("notEvaluated");
    // the failing oracle never ran: no CORR-GATE-07 anywhere
    expect(JSON.stringify(dry.diagnostics)).not.toContain("CORR-GATE-07");
  }, 120_000);

  it("passes without the bad reference although the oracle would fail", async () => {
    const repo = await productRepo();
    const data = await openFlowBranch(repo, ambientIo, { kind: "session", slug: "corrstatic-ok", brief: null, owner: null, dryRun: false, now: NOW });
    dirs.push(data.worktree!);
    await write(data.worktree!, "notes.txt", "x\n");
    await gitExec(data.worktree!, ["add", "notes.txt"]);
    await gitExec(data.worktree!, ["commit", "-m", "chore: notes"]);
    const dry = await integrateFlowBranch(repo, ambientIo, { branch: data.branch!, dryRun: true, now: NOW });
    const gate = dry.preflight!.gates.find((g) => g.gate === "correctness-static");
    expect(["pass", "warn"], JSON.stringify(gate)).toContain(gate?.verdict);
  }, 120_000);
});
