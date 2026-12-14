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
import { gzipSync } from "node:zlib";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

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
    const blocks: Buffer[] = [];
    for (const [rel, content] of Object.entries(files)) {
      const name = `package/${rel.replace(/\\/g, "/")}`;
      const body = Buffer.from(content, "utf8");
      const header = Buffer.alloc(512);
      header.write(name, 0, "utf8");
      header.write("0000644\0", 100);
      header.write("0000000\0", 108);
      header.write("0000000\0", 116);
      header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
      header.write(`${"0".padStart(11, "0")}\0`, 136);
      header.write("        ", 148);
      header.write("0", 156);
      header.write("ustar\0", 257);
      header.write("00", 263);
      let checksum = 0;
      for (const byte of header) checksum += byte;
      header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148);
      blocks.push(header, body);
      const remainder = body.length % 512;
      if (remainder !== 0) blocks.push(Buffer.alloc(512 - remainder));
    }
    blocks.push(Buffer.alloc(1024));
    const out = path.join(tmp, "p.tgz");
    writeFileSync(out, gzipSync(Buffer.concat(blocks)));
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
export async function startFixtureRegistry(
  specs: FixturePluginSpec[],
  opts?: { passthroughToRealNpm?: boolean },
): Promise<FixtureRegistry> {
  const tarballs = new Map<string, Buffer>();
  const packuments = new Map<string, unknown>();

  for (const spec of specs) {
    const versions: Record<string, unknown> = {};
    for (const v of spec.versions) {
      // Fidelity: real npm plugin tarballs carry package.json with the same
      // peerDependencies the packument advertises — the offline cache-hit
      // peer re-verification (F-5 residual closure) reads exactly that file.
      const files = { ...v.files };
      if (!files["package.json"]) {
        files["package.json"] = JSON.stringify({
          name: spec.npmName,
          version: v.version,
          peerDependencies: { "@warpgogol/forge": v.forgePeerRange ?? ">=10.0.0" },
        });
      }
      const { buf, integrity } = buildTarball(files);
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

  // The server runs in a worker thread: execSync in the code under test (the
  // npm-token probe, pnpm install spawns) blocks the main thread's event loop,
  // and a same-thread server would starve — falsifying every probe result.
  const { Worker } = await import("node:worker_threads");
  const tarballsB64 = [...tarballs.entries()].map(([k, buf]) => [k, buf.toString("base64")]);
  const packumentsRaw = Object.fromEntries(packuments.entries());
  const workerPath = path.join(import.meta.dirname, "fixture-registry-worker.cjs");
  const worker = new Worker(workerPath, {
    workerData: { tarballsB64, packumentsRaw, passthrough: opts?.passthroughToRealNpm === true },
  });
  const port = await new Promise<number>((resolve, reject) => {
    worker.once("message", (msg: { port: number }) => resolve(msg.port));
    worker.once("error", reject);
  });
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    close: async () => {
      worker.postMessage("close");
      await worker.terminate();
    },
  };
}
