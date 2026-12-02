/*
<MODULE_CONTRACT>
<purpose>RFC-0026 test harness: a local HTTP server speaking the npm registry wire shape — packument reads and tarball serves — backed by locally packed plugin tarballs. Tests never hit the live npm registry and never mock the resolution logic itself.</purpose>
<non-goals>
  <item>Not a general npm registry — exactly the two endpoints fetch.ts consumes.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0026 wave 2b: initial harness — buildPluginTarball + startFixtureRegistry.</item>
</CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface FixturePluginSpec {
  /** npm name, e.g. "@warpgogol/forge-astro". */
  npmName: string;
  versions: Array<{
    version: string;
    /** peerDependencies override — defaults to a range admitting cliVersion under test. */
    forgePeerRange?: string;
    /** files inside the tarball's package/ root — must include forge.plugin.yaml for real plugins. */
    files: Record<string, string>;
  }>;
}

export interface FixtureRegistry {
  baseUrl: string;
  close: () => Promise<void>;
}

/** Build real gzipped tarballs in npm pack layout (package/ root) and compute sha512 integrity. */
function buildTarball(files: Record<string, string>): { buf: Buffer; integrity: string } {
  const tmp = mkdtempSync(path.join(tmpdir(), "forge-fixture-pack-"));
  try {
    const pkgRoot = path.join(tmp, "package");
    mkdirSync(pkgRoot, { recursive: true });
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(pkgRoot, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }
    const out = path.join(tmp, "p.tgz");
    execFileSync("tar", ["-czf", out, "-C", tmp, "package"], { stdio: "pipe" });
    const buf = readFileSync(out);
    return { buf, integrity: `sha512-${createHash("sha512").update(buf).digest("base64")}` };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Start a fixture registry serving the given plugin specs.
 * Wire shape: GET /<name> → packument JSON; GET /tarball/<key> → gzipped bytes.
 */
export async function startFixtureRegistry(specs: FixturePluginSpec[]): Promise<FixtureRegistry> {
  const tarballs = new Map<string, Buffer>();
  const packuments = new Map<string, unknown>();

  for (const spec of specs) {
    const versions: Record<string, unknown> = {};
    for (const v of spec.versions) {
      const { buf, integrity } = buildTarball(v.files);
      const key = `${spec.npmName.replace("/", "_")}-${v.version}.tgz`;
      tarballs.set(key, buf);
      versions[v.version] = {
        version: v.version,
        peerDependencies: { "@warpgogol/forge": v.forgePeerRange ?? ">=10.0.0" },
        dist: { tarball: `__BASE__/tarball/${key}`, integrity },
      };
    }
    packuments.set(spec.npmName, { name: spec.npmName, versions });
  }

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = decodeURIComponent(url.pathname);
    if (pathname.startsWith("/tarball/")) {
      const key = pathname.slice("/tarball/".length);
      const buf = tarballs.get(key);
      if (!buf) {
        res.writeHead(404).end("not found");
        return;
      }
      res.writeHead(200, { "content-type": "application/octet-stream" }).end(buf);
      return;
    }
    const name = pathname.replace(/^\/+/, "");
    const packument = packuments.get(name);
    if (!packument) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(packument));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  // Rewrite the tarball URL placeholders now that the port is known.
  for (const packument of packuments.values()) {
    for (const v of Object.values((packument as { versions: Record<string, { dist: { tarball: string } }> }).versions)) {
      v.dist.tarball = v.dist.tarball.replace("__BASE__", baseUrl);
    }
  }

  return {
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
