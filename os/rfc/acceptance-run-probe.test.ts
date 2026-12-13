/*
<MODULE_CONTRACT>
<purpose>RFC-0077 — `run` acceptance probes resolve the governing forge CLI
(a managed product has no `node_modules/.bin/forge`) and a spawn failure is
reported clearly instead of `exitCode=null`.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0077: run-probe forge resolution and spawn-failure tests</item>
</CHANGE_SUMMARY>
*/

import { afterEach, describe, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { spawnForgeCli } from "./acceptance.ts";

const dirs: string[] = [];
const priorBin = process.env["FORGE_BIN"];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  if (priorBin === undefined) delete process.env["FORGE_BIN"];
  else process.env["FORGE_BIN"] = priorBin;
});

function productDir(): string {
  // No node_modules/.bin/forge anywhere — the managed-product shape.
  const d = mkdtempSync(join(tmpdir(), "accept-run-"));
  dirs.push(d);
  return d;
}

describe("spawnForgeCli (RFC-0077)", () => {
  test("a product without a local forge binary still gets a real exit code", async () => {
    delete process.env["FORGE_BIN"];
    const r = await spawnForgeCli(productDir(), "forge --version", 120_000);
    expect(r.spawnError).toBeUndefined();
    expect(r.timedOut).toBe(false);
    expect(r.exitCode).toBe(0);
  }, 150_000);

  test("an unspawnable binary yields a named spawn failure, not a bare null", async () => {
    process.env["FORGE_BIN"] = join(tmpdir(), "definitely-missing-forge-bin");
    const r = await spawnForgeCli(productDir(), "forge --version", 30_000);
    expect(r.exitCode).toBeNull();
    expect(r.spawnError).toMatch(/could not spawn forge CLI .*definitely-missing-forge-bin.*via env/);
  });
});
