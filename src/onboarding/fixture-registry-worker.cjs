// RFC-0026 harness worker: the fixture registry server runs off the main thread
// so synchronous child-process spawns in the code under test (npm/pnpm probes via
// execSync) cannot starve the server's event loop — a same-process server on the
// main thread never answers while execSync blocks, falsifying every probe result.
const { parentPort, workerData } = require("node:worker_threads");
const { createServer } = require("node:http");

const { tarballsB64, packumentsRaw, passthrough } = workerData;
const tarballs = new Map(tarballsB64.map(([k, b64]) => [k, Buffer.from(b64, "base64")]));
const packuments = new Map(Object.entries(packumentsRaw));

const server = createServer((req, res) => {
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
    if (passthrough && req.method === "GET") {
      fetch(`https://registry.npmjs.org${req.url}`, { redirect: "follow" })
        .then(async (up) => {
          const buf = Buffer.from(await up.arrayBuffer());
          const headers = {};
          const ct = up.headers.get("content-type");
          if (ct) headers["content-type"] = ct;
          res.writeHead(up.status, headers).end(buf);
        })
        .catch(() => res.writeHead(502).end("upstream error"));
      return;
    }
    res.writeHead(404).end("not found");
    return;
  }
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(packument));
});

server.listen(0, "127.0.0.1", () => {
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  for (const packument of packuments.values()) {
    for (const v of Object.values(packument.versions)) {
      v.dist.tarball = v.dist.tarball.replace("__BASE__", base);
    }
  }
  parentPort.postMessage({ port });
});
parentPort.on("message", (msg) => {
  if (msg === "close") {
    server.close(() => process.exit(0));
  }
});
