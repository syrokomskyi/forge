/*
<MODULE_CONTRACT>
<purpose>RFC-0075 probe: the effective sharing modes Node/libuv opens files
with — which substitution primitives (rename/unlink/overwrite/parent rename)
the OS itself blocks while a file is held open, and whether a second opener
can write. Every operation gets its own fresh victim file so outcomes never
interfere across operations or platforms. Binding-grade node-api facts for
the Windows trust boundary.</purpose>
<non-goals><item>No verifier code — research evidence only.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0075: initial</item></CHANGE_SUMMARY>
*/
import { closeSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { emit, makeResult, tryOp } from "./probe-kit.ts";

function sandbox(fn: (root: string) => unknown): unknown {
  const root = mkdtempSync(path.join(os.tmpdir(), "wprobe1-"));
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

type Op = "renameFile" | "unlinkFile" | "overwriteOpenW" | "secondOpenRead" | "secondOpenWrite" | "renameParentDir";

function victimFor(root: string): string {
  mkdirSync(path.join(root, "parent"), { recursive: true });
  const file = path.join(root, "parent", "victim.txt");
  writeFileSync(file, "original-bytes");
  return file;
}

function perform(op: Op, root: string, file: string): unknown {
  switch (op) {
    case "renameFile":
      return tryOp(() => renameSync(file, path.join(root, "parent", "renamed.txt")));
    case "unlinkFile":
      return tryOp(() => unlinkSync(file));
    case "overwriteOpenW":
      return tryOp(() => {
        const fd2 = openSync(file, "w");
        closeSync(fd2);
      });
    case "secondOpenRead":
      return tryOp(() => {
        const fd2 = openSync(file, "r");
        closeSync(fd2);
      });
    case "secondOpenWrite":
      return tryOp(() => {
        const fd2 = openSync(file, "r+");
        closeSync(fd2);
      });
    case "renameParentDir":
      return tryOp(() => renameSync(path.join(root, "parent"), path.join(root, "parent-moved")));
  }
}

const ops: Op[] = ["renameFile", "unlinkFile", "overwriteOpenW", "secondOpenRead", "secondOpenWrite", "renameParentDir"];

function experiment(openMode: string | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const op of ops) {
    out[op] = sandbox((root) => {
      const file = victimFor(root);
      if (openMode === null) return perform(op, root, file);
      const fd = openSync(file, openMode);
      try {
        return perform(op, root, file);
      } finally {
        closeSync(fd);
      }
    });
  }
  return out;
}

const findings: Record<string, unknown> = {};
for (const mode of ["r", "r+", "w"]) {
  findings[`held-${mode}`] = experiment(mode);
}
findings["control-not-held"] = experiment(null);

emit(makeResult("probe-01-sharing-modes", 1, findings, []));
