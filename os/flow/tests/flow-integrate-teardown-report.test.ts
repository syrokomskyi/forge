/*
<MODULE_CONTRACT>
<purpose>RFC-0082 AC-2/AC-6/AC-7 — typed ignored-path teardown report: stale machine-local locks are removed and reported, live holders and durable/protected evidence refuse in grouped FLOW-INT-04 reports with full JSON inventory.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0082: typed teardown probes</item></CHANGE_SUMMARY>
*/

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { ambientIo } from "../../../src/utils/io.ts";
import { integrateFlowBranch } from "../handlers/flow-integrate.ts";
import { openFlowBranch } from "../handlers/flow-open.ts";
import { gitExec, initRepo, rmrfSettled } from "./helpers.ts";

const NOW = new Date("2026-12-16T12:00:00Z");
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rmrfSettled(dir); }, 20_000);

async function fixture(slug: string) {
  const repo = await initRepo({ prefix: "typed-teardown-" });
  dirs.push(repo);
  await writeFile(join(repo, "forge.yaml"), 'schema: forge/config@1\nproject:\n  name: fixture\npaths: {}\nbindings:\n  schema: forge/bindings@1\n  commands: {}\n  paths:\n    reviewsDir: docs/reviews\n    durableEvidence:\n      - probe-durable/\n');
  await gitExec(repo, ["add", "forge.yaml"]);
  await gitExec(repo, ["commit", "-m", "governed fixture"]);
  await gitExec(repo, ["branch", "develop", "HEAD"]);
  await gitExec(repo, ["switch", "develop"]);
  const session = await openFlowBranch(repo, ambientIo, { kind: "session", slug, brief: null, owner: null, dryRun: false, now: NOW });
  expect(session.opened).toBe(true);
  dirs.push(session.worktree!);
  await writeFile(join(session.worktree!, ".gitignore"), ".rfc-locks/\nmissions/\nprobe-durable/\nprobe-protected/\nservices/*/node_modules/\n");
  await writeFile(join(session.worktree!, "candidate.txt"), "candidate\n");
  await gitExec(session.worktree!, ["add", ".gitignore", "candidate.txt"]);
  expect((await gitExec(session.worktree!, ["commit", "-m", "candidate"])).exitCode).toBe(0);
  return { repo, session };
}

async function put(root: string, rel: string, content: string) {
  await mkdir(join(root, rel, ".."), { recursive: true });
  await writeFile(join(root, rel), content);
}

it("AC-2: a lock-shaped machine-local path with no live holder is removed and reported", async () => {
  const { repo, session } = await fixture("stale-machine-lock");
  await put(session.worktree!, ".rfc-locks/integrate.lock", '{"pid":99999999}\n');

  const data = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });

  expect(data.integrated, JSON.stringify(data.diagnostics)).toBe(true);
  expect(data.cleanedUp, JSON.stringify(data.diagnostics)).toBe(true);
  expect(data.teardown?.directoryRemoved).toBe(true);
  expect(data.teardown?.removed.machineLocal).toContain(".rfc-locks/integrate.lock");
}, 30_000);

it("AC-7: a live process holder blocks removal as machine-local with pid detail", async () => {
  const { repo, session } = await fixture("live-machine-lock");
  await put(session.worktree!, ".rfc-locks/integrate.lock", JSON.stringify({ pid: process.pid }));

  const data = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });

  expect(data.integrated).toBe(true);
  expect(data.cleanedUp).toBe(false);
  const diagnostic = data.diagnostics.find((item) => item.ruleId === "FLOW-INT-04");
  expect(diagnostic?.message).toContain("machine-local");
  expect(diagnostic?.fixHint).toContain("stop the live process holder");
  expect((diagnostic?.data?.ignoredPaths as Array<{ path: string; detail?: string }>)[0]).toMatchObject({
    path: ".rfc-locks/integrate.lock",
    detail: `live process holder pid ${process.pid}`,
  });
}, 30_000);

it("AC-6: FLOW-INT-04 groups durable and protected classes, names remedies, and carries the full JSON list", async () => {
  const { repo, session } = await fixture("grouped-ignored");
  await put(session.worktree!, "probe-durable/evidence.txt", "durable evidence\n");
  for (let index = 0; index < 12; index += 1) {
    await put(session.worktree!, `probe-protected/evidence-${index}.txt`, "evidence\n");
  }
  await put(session.worktree!, "services/api/node_modules/pkg/package.json", '{"name":"pkg"}\n');

  const data = await integrateFlowBranch(repo, ambientIo, { branch: session.branch!, dryRun: false, now: NOW });

  const diagnostic = data.diagnostics.find((item) => item.ruleId === "FLOW-INT-04");
  expect(data.cleanedUp).toBe(false);
  // F-0495/F-0065: durable evidence no longer blocks teardown — the generic
  // carry-over sweeps it into the primary checkout before the blocking
  // verdict, so the grouped diagnostic carries only the post-sweep surface
  // (12 protected + 1 regenerable), and the swept durable file is reported
  // on the teardown record and present in the primary.
  expect(diagnostic?.message).toContain("13 ignored path(s)");
  expect(diagnostic?.message).toContain("protected");
  expect(diagnostic?.fixHint).toContain("preserve the data");
  const ignoredPaths = diagnostic?.data?.ignoredPaths as Array<{ path: string; class: string }>;
  expect(ignoredPaths).toHaveLength(13);
  expect(ignoredPaths.filter((item) => item.class === "protected")).toHaveLength(12);
  expect(ignoredPaths.some((item) => item.class === "durable-evidence")).toBe(false);
  expect(ignoredPaths.some((item) => item.class === "regenerable" && item.path === "services/api/node_modules")).toBe(true);
  expect(data.teardown?.durableEvidenceSwept).toContain("probe-durable/evidence.txt");
  const swept = await readFile(join(repo, "probe-durable/evidence.txt"), "utf8");
  expect(swept).toBe("durable evidence\n");
}, 30_000);
