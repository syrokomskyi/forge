/*
<MODULE_CONTRACT><purpose>Exercise deployed page probes without mission or build bindings.</purpose><non-goals><item>No remote production access.</item></non-goals></MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0452: deployed page probes and release identity.</item></CHANGE_SUMMARY>
*/
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createOutcomeSession, validDeployedUrl } from "./outcome-probe.ts";
import { buildEvidenceEnvelope, checkEvidenceEnvelope, serializeEvidenceEnvelope } from "./verification-evidence.ts";
import { validateAcceptanceShape } from "./acceptance.ts";

it("checks a staged page and release without a mission or build bindings", async () => {
  const other = createServer((_req, res) => { res.writeHead(200, {"x-release-id": "r42"}); res.end("<h1>Shipped</h1>"); });
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  const otherAddr = other.address(); if (!otherAddr || typeof otherAddr === "string") throw new Error("no port");
  const server = createServer((req, res) => {
    if (req.url === "/large") { res.writeHead(200); res.end("x".repeat(5 * 1024 * 1024 + 1)); return; }
    if (req.url === "/secret") { res.writeHead(302, {location: "/page?token=SECRET123"}); res.end(); return; }
    if (req.url === "/redirect") { res.writeHead(302, {location: "/page"}); res.end(); return; }
    if (req.url === "/other") { res.writeHead(302, {location: `http://127.0.0.1:${otherAddr.port}/page`}); res.end(); return; }
    if (req.url === "/unsafe") { res.writeHead(302, {location: "http://example.com/"}); res.end(); return; }
    res.writeHead(200, {"content-type": "text/html", "x-release-id": "r42"});
    res.end("<main><h1>Shipped</h1></main>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address(); if (!addr || typeof addr === "string") throw new Error("no port");
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const root = await mkdtemp(join(tmpdir(), "deployed-probe-"));
  const session = createOutcomeSession({workspaceRoot: root});
  try {
    const probe = {probe: "page" as const, baseUrl, path: "/redirect", selector: "h1", textPattern: "Shipped", expectRelease: "r42"};
    const pass = await session.runPageProbe(probe);
    expect(pass).toMatchObject({ok: true, verdict: "pass", page: {target: {kind: "deployed", baseUrl, path: "/redirect"}, status: 200, release: "r42"}});
    const envelope = buildEvidenceEnvelope("RFC-9999", "fixture", "accepted", "body", [probe], [{...pass, durationMs: 0}], {commit: "abc", workingTreeDirty: false}, "1", new Date().toISOString());
    expect(serializeEvidenceEnvelope(envelope)).toContain("release: r42");
    const changed = structuredClone(envelope);
    changed.probes[0]!.page!.target.baseUrl = "http://127.0.0.1:9999";
    expect(checkEvidenceEnvelope(envelope, changed)).toContain("probes[0].page");
    expect((await session.runPageProbe({...probe, expectRelease: "r43"})).detail).toContain("expected r43");
    expect((await session.runPageProbe({...probe, path: "/unsafe"})).verdict).toBe("unverified");
    expect((await session.runPageProbe({...probe, path: "/other"})).verdict).toBe("unverified");
    const redirected = await session.runPageProbe({...probe, path: "/secret"});
    expect(redirected.verdict).toBe("pass");
    expect(redirected.page?.finalUrl).toBe(`${baseUrl}/page`);
    expect(redirected.page?.finalQuerySha256).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(redirected)).not.toContain("SECRET123");
    const large = await session.runPageProbe({...probe, path: "/large", expectRelease: undefined});
    expect(large.verdict).toBe("unverified");
    expect(large.detail).toContain("5 MiB");
    expect((await session.runPageProbe({...probe, selector: ".missing"})).verdict).toBe("fail");
    process.env.FORGE_TEST_DEPLOYED_URL = baseUrl;
    expect((await session.runPageProbe({...probe, baseUrl: "env:FORGE_TEST_DEPLOYED_URL"})).verdict).toBe("pass");
    expect((await session.runPageProbe({...probe, target: "local"})).verdict).toBe("unverified");
    for (const invalid of [null, 1, ""]) {
      const malformed = {...probe, expectRelease: invalid} as unknown as typeof probe;
      expect((await session.runPageProbe(malformed)).verdict).toBe("unverified");
    }
    for (const malformed of [{...probe, baseUrl: 1}, {...probe, path: null}, {...probe, releaseHeader: 1}]) {
      expect((await session.runPageProbe(malformed as unknown as typeof probe)).verdict).toBe("unverified");
    }
    expect(validDeployedUrl("http://example.com")).toBe(false);
    expect(validDeployedUrl("https://user:pass@example.com")).toBe(false);
    expect(validateAcceptanceShape([{...probe, releaseHeader: "bad header"}]).length).toBeGreaterThan(0);
  } finally {
    delete process.env.FORGE_TEST_DEPLOYED_URL;
    await session.dispose(); await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await new Promise<void>((resolve, reject) => other.close((error) => error ? reject(error) : resolve()));
    await rm(root, {recursive: true, force: true});
  }
});
