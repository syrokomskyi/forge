/*
<MODULE_CONTRACT>
<purpose>RFC-0047 AC-1/AC-2 — business flow.push refuses publication before refs/extractor without exportsDir, and with the declaration passes the exact business export destination to repo-extract.</purpose>
<non-goals><item>No real repo-extract — fixtures use the fake binary. Never touches the enclosing repository.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0047: cover business publication destination preflight and --dest wiring</item></CHANGE_SUMMARY>
*/

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { ambientIo } from "../../../src/utils/io.ts";
import { collectDigest } from "../digest.ts";
import { pushFlow } from "../handlers/flow-push.ts";
import { markerContent } from "../markers.ts";
import { releaseTagAnnotation, writeReleaseTag } from "../release-tags.ts";
import { gitExec, initRepoWithOrigin, rmrfSettled } from "./helpers.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rmrfSettled(dir);
}, 20_000);

async function businessFixture(opts: { declareExports: boolean; verifierReviewedThrough?: string }): Promise<{ repo: string; business: string; extractLog: string }> {
  const initial = await initRepoWithOrigin(dirs, { prefix: "flow-bizexp-", fakeExtract: true });
  const business = join(initial.parent, "business");
  const products = join(business, "products");
  await mkdir(products, { recursive: true });
  const repo = join(products, "forge");
  await rename(initial.repo, repo);
  await mkdir(join(business, "system"), { recursive: true });
  const businessBlock: Record<string, unknown> = {
    schema: "forge/business@1",
    role: "business-control-plane",
    mode: "direct",
    forgeVersion: "11.0.0",
    productsDir: "products",
    roster: "system/products.yaml",
  };
  if (opts.declareExports) businessBlock["exportsDir"] = "exports";
  const pushPolicy: Record<string, unknown> = { expectedRemote: initial.originUrl };
  if (opts.verifierReviewedThrough !== undefined) {
    pushPolicy["verifierReviewedThrough"] = opts.verifierReviewedThrough;
  }
  await writeFile(join(business, "forge.yaml"), stringifyYaml({ schema: "forge/config@1", push: pushPolicy, business: businessBlock }), "utf8");
  await writeFile(
    join(business, "system", "products.yaml"),
    stringifyYaml({ schema: "forge/business-roster@1", products: [{ id: "forge", path: "products/forge", remote: null, profile: "forge-shell", status: "active" }] }),
    "utf8",
  );
  await writeFile(
    join(business, "system", "export-lines.yaml"),
    stringifyYaml({ schema: "forge/business-export-lines@1", lines: [{ id: "lib-export", packageName: "lib", remote: "git@example.test/lib-export.git" }] }),
    "utf8",
  );
  await writeFile(
    join(repo, "forge.yaml"),
    `schema: "forge/workspace@1"\npush:\n  expectedRemote: ${JSON.stringify(initial.originUrl)}\nbusiness:\n  schema: forge/managed-product@1\n  role: managed-product\n  mode: session\n  id: forge\n  profile: forge-shell\n  businessRoot: ${JSON.stringify(business)}\n  generatedAt: "2026-12-10T00:00:00.000Z"\n`,
    "utf8",
  );
  await gitExec(repo, ["add", "forge.yaml"]);
  await gitExec(repo, ["commit", "-m", "business product declaration"]);
  return { repo, business, extractLog: initial.extractLog };
}

async function addPackageLine(repo: string): Promise<void> {
  await mkdir(join(repo, "packages", "lib"), { recursive: true });
  await writeFile(
    join(repo, "packages", "lib", "extract.config.yaml"),
    "standalone: true\nprojectDir: packages/lib\ndestName: lib-export\ngit:\n  remote: git@example.test/lib-export.git\n",
    "utf8",
  );
  await writeFile(join(repo, "packages", "lib", "package.json"), `${JSON.stringify({ name: "lib", version: "2.1.0" }, null, 2)}\n`, "utf8");
  await writeFile(join(repo, "packages", "lib", "forge.generated.yaml"), markerContent("test"), "utf8");
  await gitExec(repo, ["add", "-A"]);
  await gitExec(repo, ["commit", "-m", "package line lib"]);
  const push = await gitExec(repo, ["push", "origin", "develop"]);
  if (push.exitCode !== 0) throw new Error(`push failed: ${push.stderr}`);
}

async function tag(repo: string): Promise<void> {
  const tip = (await gitExec(repo, ["rev-parse", "develop"])).stdout.trim();
  const res = await writeReleaseTag(repo, ambientIo, {
    name: "lib@2.1.0",
    target: tip,
    annotation: releaseTagAnnotation({ tag: "lib@2.1.0", line: "lib", version: "2.1.0", level: "minor", previous: null, rfcs: [], fingerprints: {} }),
  });
  if (res.exitCode !== 0) throw new Error(`tag failed: ${res.stderr}`);
}

async function extractLog(path: string): Promise<string> {
  try { return await readFile(path, "utf8"); } catch { return ""; }
}

describe("flow.push business export destinations", () => {

  it("F-0055: the root-owned review baseline exempts already-reviewed trailer commits in business topology", async () => {
    const seeded = await businessFixture({ declareExports: false });
    const repo = seeded.repo;
    await writeFile(join(repo, "reviewed.txt"), "reviewed\n", "utf8");
    await gitExec(repo, ["add", "reviewed.txt"]);
    await gitExec(repo, ["commit", "-qm", "reviewed verifier evidence\n\nX-Verifier-Report: docs/reviews/reviewed.md"]);
    const reviewed = (await gitExec(repo, ["rev-parse", "HEAD"])).stdout.trim();
    await writeFile(
      join(seeded.business, "forge.yaml"),
      stringifyYaml({
        schema: "forge/config@1",
        push: { expectedRemote: (await gitExec(repo, ["remote", "get-url", "origin"])).stdout.trim(), verifierReviewedThrough: reviewed },
        business: {
          schema: "forge/business@1",
          role: "business-control-plane",
          mode: "direct",
          forgeVersion: "11.0.0",
          productsDir: "products",
          roster: "system/products.yaml",
        },
      }),
      "utf8",
    );

    const digest = await collectDigest(repo, ambientIo, { fetch: false });
    const result = await pushFlow(repo, ambientIo, { digest: digest.digestId, dryRun: true });
    expect(result.diagnostics.map((d) => d.ruleId), JSON.stringify(result.diagnostics)).not.toContain("FLOW-PUSH-08");
    expect(result.verifierReviewBaseline).toMatchObject({ status: "applied", declared: reviewed, exempted: [reviewed] });
    expect(result.diagnostics.some((d) => d.ruleId === "FLOW-PUSH-17")).toBe(true);
  }, 90_000);
  it("AC-1: missing exportsDir refuses before refs are pushed and before repo-extract spawns", async () => {
    const { repo, extractLog: log } = await businessFixture({ declareExports: false });
    await addPackageLine(repo);
    await tag(repo);
    const before = (await gitExec(repo, ["ls-remote", "origin", "refs/tags/lib@2.1.0"])).stdout;
    const digest = await collectDigest(repo, ambientIo, { fetch: false });
    const result = await pushFlow(repo, ambientIo, { digest: digest.digestId, dryRun: false });
    expect(result.diagnostics[0]?.ruleId).toBe("FLOW-PUSH-18");
    expect(result.pushed).toBe(false);
    expect(await extractLog(log)).toBe("");
    const after = (await gitExec(repo, ["ls-remote", "origin", "refs/tags/lib@2.1.0"])).stdout;
    expect(after).toBe(before);
  }, 90_000);

  it("AC-2: declared exportsDir passes the exact business destination to repo-extract and journals the same path", async () => {
    const { repo, business, extractLog: log } = await businessFixture({ declareExports: true });
    await addPackageLine(repo);
    await tag(repo);
    const digest = await collectDigest(repo, ambientIo, { fetch: false });
    const result = await pushFlow(repo, ambientIo, { digest: digest.digestId, dryRun: false });
    expect(result.diagnostics, JSON.stringify(result.diagnostics)).toEqual([]);
    const expectedDest = join(business, "exports", "lib-export");
    const logged = await extractLog(log);
    expect(logged).toContain(`--dest ${expectedDest}`);
    expect(logged).toContain("--no-push");
    const publication = result.publications.find((p) => p.tag === "lib@2.1.0");
    expect(publication?.status).toBe("published");
    expect(publication?.dest).toBe(expectedDest);
  }, 90_000);
});
