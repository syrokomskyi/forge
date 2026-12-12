/*
<MODULE_CONTRACT><purpose>Verify deployed evidence emission and freshness against a changing release.</purpose><non-goals><item>No remote deployment mutation.</item></non-goals></MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0452: bind emitted evidence to the live deployed release.</item></CHANGE_SUMMARY>
*/
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parse } from "yaml";
import { expect, it } from "vitest";
import { runRfcVerificationEmit } from "./verification-evidence.ts";
import type { ForgeRuntimeContext } from "../../src/types.ts";

it("rechecks deployed release on emit and reports changed target evidence on check", async () => {
  let release = "r42";
  const server = createServer((_req, res) => { res.writeHead(200, {"x-release-id": release}); res.end("<h1>Shipped</h1>"); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); if (!address || typeof address === "string") throw new Error("no port");
  const root = await mkdtemp(join(tmpdir(), "forge-deployed-emit-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args]);
  try {
    await mkdir(join(root, "docs/rfcs/verification"), {recursive: true});
    const base = `http://127.0.0.1:${address.port}`;
    await writeFile(join(root, "docs/rfcs/rfc-9999-probe.md"), `---\nid: RFC-9999\ntitle: Test\nstatus: accepted\nkind: command\nscope: workspace\ncreatedAt: 2026-01-01\nacceptance:\n  - probe: page\n    baseUrl: ${base}\n    path: /\n    selector: h1\n    expectRelease: r42\n    criterion: AC-1\n---\n\n# Test\n`);
    git("init", "-q"); git("config", "user.name", "fixture"); git("config", "user.email", "fixture@example.invalid");
    git("add", "."); git("commit", "-qm", "fixture");
    const context = {workspaceRoot: root, logger: {info() {}, warn() {}, error() {}}, outputFormat: "json", dryRun: false} as unknown as ForgeRuntimeContext;
    const run = (check = false) => runRfcVerificationEmit({argv: [], flags: {id: "RFC-9999", ...(check ? {check: true} : {})}}, context);
    expect((await run()).exitCode).toBe(0);
    const path = join(root, "docs/rfcs/verification/rfc-9999.generated.yaml");
    const before = parse(await readFile(path, "utf8"));
    expect(before.probes[0].page).toMatchObject({target: {kind: "deployed", baseUrl: base}, status: 200, release: "r42"});
    git("add", "."); git("commit", "-qm", "evidence");
    release = "r43";
    expect((await run(true)).exitCode).toBe(1);
    const changed = await run();
    expect(changed.exitCode).toBe(1);
    expect(parse(await readFile(path, "utf8")).probes[0].detail).toContain("expected r42");
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); await rm(root, {recursive: true, force: true}); }
}, 30000);
