/*
<MODULE_CONTRACT>
<purpose>RFC-0075 probe: can a spawned child process receive and use open
file descriptors at stdio slots 3+ from pure Node — the only inheritance
channel that could substitute /dev/fd on win32 for pinned-state handoff.</purpose>
<non-goals><item>No verifier code — research evidence only.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0075: initial</item></CHANGE_SUMMARY>
*/
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import path from "node:path";
import { emit, makeResult, withTempDir } from "./probe-kit.ts";

const CHILD = `
try {
  const fs = require("node:fs");
  const st = fs.fstatSync(3);
  const buf = Buffer.alloc(64);
  const n = fs.readSync(3, buf, 0, 64, 0);
  process.stdout.write(JSON.stringify({ ok: true, size: st.size, prefix: buf.subarray(0, n).toString() }));
} catch (e) {
  process.stdout.write(JSON.stringify({ ok: false, code: e && e.code ? e.code : null, message: String(e && e.message || e) }));
}
`;

function spawnWithFd(fd: number, script: string): Record<string, unknown> {
  const res = spawnSync(process.execPath, ["-e", script], {
    stdio: ["ignore", "pipe", "pipe", fd],
    timeout: 20_000,
  });
  let childJson: unknown = null;
  if (res.stdout) {
    try {
      childJson = JSON.parse(res.stdout.toString());
    } catch {
      childJson = { unparsed: res.stdout.toString().slice(0, 200) };
    }
  }
  return {
    spawnError: res.error ? String(res.error) : null,
    exitStatus: res.status,
    stderr: res.stderr ? res.stderr.toString().slice(0, 300) : null,
    childReport: childJson,
  };
}

const findings = withTempDir((dir) => {
  mkdirSync(path.join(dir, "sub"), { recursive: true });
  const f = path.join(dir, "sub", "pinned.txt");
  writeFileSync(f, "verifier-pinned-bytes");
  const fd = openSync(f, "r");
  try {
    return {
      trivialChildWithExtraFd: spawnWithFd(fd, "process.exit(0)"),
      childReadingFd3: spawnWithFd(fd, CHILD),
    };
  } finally {
    closeSync(fd);
  }
});

emit(makeResult("probe-05-handle-inheritance", 1, findings, []));
