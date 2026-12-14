// RFC-0075 probe runner: executes every probe-*.ts in this directory (except
// probe-kit.ts) with node type stripping, writing one <probe>.json per probe
// into the output directory named by argv[2]. Cross-platform, honest exit
// codes: any probe crash fails the run so evidence gaps are never silent.
// reference-consult-timing.ts is excluded — it requires the built dist and
// runs as its own CI step.
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = process.argv[2];
if (!outDir) {
  console.error("usage: node run-probes.mjs <output-dir>");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });

const probes = readdirSync(here)
  .filter((n) => /^probe-\d.*\.ts$/.test(n))
  .sort();

let failed = 0;
for (const probe of probes) {
  const res = spawnSync(process.execPath, ["--experimental-strip-types", path.join(here, probe)], {
    encoding: "utf8",
    timeout: 120_000,
  });
  const name = probe.replace(/\.ts$/, "");
  if (res.status !== 0 || res.error) {
    console.error(`FAIL ${name}: ${res.error ?? `exit ${res.status}`}\n${res.stderr?.slice(0, 500) ?? ""}`);
    failed++;
    continue;
  }
  try {
    JSON.parse(res.stdout);
  } catch {
    console.error(`FAIL ${name}: output is not JSON\n${res.stdout.slice(0, 300)}`);
    failed++;
    continue;
  }
  writeFileSync(path.join(outDir, `${name}.json`), res.stdout);
  console.log(`ok ${name}`);
}
process.exit(failed === 0 ? 0 : 1);
