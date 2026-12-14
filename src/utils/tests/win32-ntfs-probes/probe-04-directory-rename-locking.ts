/*
<MODULE_CONTRACT>
<purpose>RFC-0075 probe: which directory-tree operations are blocked while
descendants are open or watched — does Windows structurally prevent part of
the rename-exchange attack class the POSIX parent-dirent watch defends.
Every measured operation gets its own fresh tree so outcomes never
interfere across operations or platforms.</purpose>
<non-goals><item>No verifier code — research evidence only.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0075: initial</item></CHANGE_SUMMARY>
*/
import { closeSync, mkdirSync, mkdtempSync, openSync, renameSync, rmSync, watch, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { emit, makeResult, tryOp } from "./probe-kit.ts";

function experiment(fn: (root: string) => unknown): unknown {
  const root = mkdtempSync(path.join(os.tmpdir(), "wprobe4-"));
  try {
    return fn(root);
  } finally {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    } catch {
      /* runner-local noise */
    }
  }
}

function setup(root: string): string {
  mkdirSync(path.join(root, "a", "b"), { recursive: true });
  const leaf = path.join(root, "a", "b", "f.txt");
  writeFileSync(leaf, "x");
  return leaf;
}

/** Run op against a fresh tree with the leaf held open. */
function heldOp(op: (root: string) => void): unknown {
  return experiment((root) => {
    const leaf = setup(root);
    const fd = openSync(leaf, "r");
    try {
      return tryOp(() => op(root));
    } finally {
      closeSync(fd);
    }
  });
}

/** Run op against a fresh tree with a fs.watch armed on the leaf's dir. */
function watchedOp(op: (root: string) => void): unknown {
  return experiment((root) => {
    setup(root);
    const watcher = watch(path.join(root, "a", "b"), () => {});
    try {
      return tryOp(() => op(root));
    } finally {
      watcher.close();
    }
  });
}

const findings: Record<string, unknown> = {};

for (const [label, runner] of [
  ["held-file", heldOp],
  ["watch-armed", watchedOp],
] as const) {
  findings[`${label}-renameChildDir`] = runner((root) => renameSync(path.join(root, "a", "b"), path.join(root, "a", "b2")));
  findings[`${label}-renameParentDir`] = runner((root) => renameSync(path.join(root, "a"), path.join(root, "a2")));
  findings[`${label}-deleteTree`] = runner((root) => rmSync(path.join(root, "a"), { recursive: true, force: false }));
}

// Controls without any held handle or watcher.
for (const [label, op] of [
  ["control-renameChildDir", (root: string) => renameSync(path.join(root, "a", "b"), path.join(root, "a", "b2"))],
  ["control-deleteTree", (root: string) => rmSync(path.join(root, "a"), { recursive: true, force: false })],
] as const) {
  findings[label] = experiment((root) => {
    setup(root);
    return tryOp(() => op(root));
  });
}

// The actual attack shape: swap the root's dir for a foreign tree by rename,
// once with a leaf held open and once as control.
for (const held of [true, false]) {
  findings[`rename-exchange-held-${held}`] = experiment((root) => {
    const leaf = setup(root);
    mkdirSync(path.join(root, "foreign"));
    writeFileSync(path.join(root, "foreign", "f.txt"), "evil");
    const fd = held ? openSync(leaf, "r") : null;
    try {
      const moveAside = tryOp(() => renameSync(path.join(root, "a"), path.join(root, "a-aside")));
      const substituteForeign = moveAside.ok
        ? tryOp(() => renameSync(path.join(root, "foreign"), path.join(root, "a")))
        : { ok: false, code: "SKIPPED", message: "first rename failed" };
      return { moveAside, substituteForeign };
    } finally {
      if (fd !== null) closeSync(fd);
    }
  });
}

emit(makeResult("probe-04-directory-rename-locking", 1, findings, []));
