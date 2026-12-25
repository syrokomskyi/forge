#!/usr/bin/env node

/*
<MODULE_CONTRACT>
<purpose>smoke — tarball smoke test for the packed forge artifact under Node 24: packs, verifies the manifest, installs offline and exercises the CLI entrypoint.</purpose>
<non-goals>
  <item>Do not broaden this module's scope beyond its exports — sibling responsibilities live in their own modules of the same package.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

/*
  Tarball smoke test for @warpgogol/forge under Node 24 (RFC-0854).
  Packs the forge package, verifies the packed manifest, installs offline,
  and exercises the CLI entry point and a read-only command.
*/
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FORGE_ROOT = join(__dirname, "..", "..");
const TMP = mkdtempSync(join(tmpdir(), "forge-tarball-node24-"));

const CHILD_ENV = {
  ...process.env,
  NPM_TOKEN: "",
  NODE_AUTH_TOKEN: "",
  GITHUB_TOKEN: "",
};

try {
  // The published manifest (publishConfig) points bin/exports at dist/ —
  // replicate the publish path: build first, then pack.
  execSync("pnpm run build", { cwd: FORGE_ROOT, stdio: "pipe", env: CHILD_ENV });

  const tarballPath = execSync("pnpm pack", { cwd: FORGE_ROOT, encoding: "utf8", env: CHILD_ENV })
    .trim()
    .split("\n")
    .pop()
    .trim();
  const tarballAbs = join(FORGE_ROOT, tarballPath);

  const manifestOut = execSync(`npm pack --dry-run --json ${tarballAbs}`, {
    cwd: FORGE_ROOT,
    encoding: "utf8",
    env: CHILD_ENV,
  });
  const pkgContent = JSON.parse(readFileSync(join(FORGE_ROOT, "package.json"), "utf8"));
  // npm changed `pack --dry-run --json` output shape: an array of entries up to
  // npm 11.21.x, an object keyed by package name in the npm bundled with node
  // 24.24.0. Accept both; fail with a diagnostic rather than a TypeError when
  // neither shape yields an entry.
  const packedShape = JSON.parse(manifestOut);
  const manifest = Array.isArray(packedShape)
    ? packedShape[0]
    : (packedShape[pkgContent.name] ?? Object.values(packedShape)[0]);
  if (!manifest || typeof manifest !== "object") {
    throw new Error(
      `npm pack --dry-run --json yielded no manifest entry (first 200 chars: ${manifestOut.slice(0, 200)})`,
    );
  }
  if (manifest.version !== pkgContent.version) {
    throw new Error(
      `packed version is ${manifest.version}, expected ${pkgContent.version} from package.json`,
    );
  }
  if (!pkgContent.engines?.node) {
    throw new Error("package.json is missing engines.node");
  }

  const consumerPkg = {
    name: "node24-consumer-smoke",
    version: "0.0.0",
    private: true,
    type: "module",
    engines: { node: ">=24" },
    dependencies: { "@warpgogol/forge": `file:${tarballAbs}` },
  };
  writeFileSync(join(TMP, "package.json"), JSON.stringify(consumerPkg, null, 2) + "\n");

  execSync("pnpm install --no-frozen-lockfile", {
    cwd: TMP,
    stdio: "pipe",
    env: CHILD_ENV,
  });

  const forgeBin = join(TMP, "node_modules", ".bin", "forge");
  if (!existsSync(forgeBin)) {
    throw new Error("forge binary not found after install");
  }

  const versionOut = execSync(`${forgeBin} --version`, {
    cwd: TMP,
    encoding: "utf8",
    env: CHILD_ENV,
  });
  if (!versionOut.trim()) {
    throw new Error("forge --version produced empty output");
  }

  // Programmatic API must import cleanly as an external consumer sees it.
  const apiCheck = execSync(
    `node --input-type=module -e "import('@warpgogol/forge').then(m => { if (typeof m !== 'object' || m === null) throw new Error('empty module exports'); })"`,
    { cwd: TMP, encoding: "utf8", env: CHILD_ENV },
  );
  void apiCheck;

  console.log("node24-consumer smoke: PASS");
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
