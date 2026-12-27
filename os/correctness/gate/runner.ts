/*
<MODULE_CONTRACT>
<purpose>RFC-1580: run one oracle through the frozen `checkRun` binding —
the template is split into an argv vector and `{file}` becomes exactly one
argument (DNA-89, no shell), `FORGE_CORRECTNESS_DIR` points at a fresh
per-oracle directory, and a timeout kills the run (RFC-1576 timeout class).</purpose>
<non-goals>
  <item>No retry, no output parsing — the exit code, the bounded output tail (RFC-0100 evidence capture, never parsed for verdicts), and the attestation files are the evidence.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0100: bounded byte-ring output capture with an incremental sha256 of the complete stream and a truncation flag on every resolve path</item>
  <item>RFC-1580: correctness.gate and the flow.integrate step

Add os/correctness/gate (frozen set at --base, weakening diff incl. byte changes without verifier trailers and frozen exempt mode, git-derived oracle origin with forge/oracle-review@1 records, argv oracle runner with timeout, schema-hash substrate attestation, anchor events, tier high/formal, forge/correctness-bundle@1), the correctness.gate command, test-side helpers @warpgogol/forge/correctness, bindings.paths.oracleReviewsDir, and flow.integrate spawning the primary install's gate after hooks/integration-gate.sh (FLOW-INT-18, --accept-weakening with an X-Correctness-Weakening trailer commit). Flow and system test primaries get a stand-in forge binary; integration warnings now survive the cleanup report.</item>
  <item>RFC-1580: close review REVIEW-CODE-2026-11-13-04 findings

F1 bootstrap degrade only on an exact unknown-command stderr line with no JSON; F2 review records count only from a verifier-trailer commit naming them; F3 any frozen substrate change or dropped capture is a weakening, declared L3 needs loaded captures; F4 requirement origin needs acceptance before --base; F5 anchor events only for L2+ runs; F6 proof oracles via proof.check only, non-self; F7 bundle naming; F8/F9 limitations; F10 every anchor copy; F11 base entry refs; F12 unreadable base manifest refuses; F13 dirty worktree warning; F14 source/statement diffs; F15 process-group kill; F16 run root cleanup; F20 review dir stripped, blob hashes. Regression tests for spoofing, plain-commit review, L3, requirement origin, rewording, timeout, formal tier, rebind, real-gate pass, accept-weakening. DEV-1..DEV-6 recorded in the RFC.</item>
  <item>RFC-1580: close review REVIEW-CODE-2026-11-13-05 findings

N1 bootstrap degrade only while the base has not adopted the contour (a forge downgrade refuses); N2 L3 on data/lifecycle counts at its attested level; N3 anchor events bound to the attested handle; N4 new support-glob files are frozen additions; N5/N6 isolated sessions may touch anchor files and only frozen forge.yaml keys; N7 RFC body amended; N8 regression tests; N9 run root in finally and grandchildren reaped; N10 every declared capture loaded. DEV-7 recorded; DEV-5 narrowed pending operator confirmation.</item>
  <item>RFC-1615: close round-20 counterexamples — PATH-only oracle runner, unforgeable cycle sentinel, execFile NUL guards</item>
  <item>RFC-1616: close RFC-1616 r3 trust-boundary counterexamples</item>
  <history>RFC-1580</history>
</CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import { spawn } from "node:child_process";

import { verifierSubprocessEnv } from "../../../src/utils/verifier-git.ts";

/** RFC-0100: the merged arrival-order tail cap in bytes. The ring drains
 *  continuously — a chatty oracle can never fill a pipe and deadlock the
 *  gate, and bytes beyond the cap are discarded as they arrive. */
const TAIL_CAP_BYTES = 4096;

/** RFC-0100: the tail evidence of one resolve path — the retained text, the
 *  truncation flag, and the sha256 of the complete stream. */
function tailEvidence(tail: string, truncated: boolean, sha: string) {
  return { outputTail: tail, tailTruncated: truncated, tailSha256: sha };
}

function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// RFC-0093: pids of in-flight oracle process-group leaders. The gate's
// SIGTERM handler reaps them when the integration step kills the gate at its
// budget — an orphaned oracle group must never survive the gate that spawned it.
const liveOraclePids = new Set<number>();

/** RFC-0093: the pids of currently in-flight oracle process-group leaders. */
export function liveOracleGroups(): readonly number[] {
  return [...liveOraclePids];
}

export interface OracleRun {
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  /** RFC-1576 failure class. */
  failureClass: "none" | "exit" | "timeout" | "spawn";
  outputTail: string;
  /** RFC-0100: sha256 of the complete untruncated stdout+stderr stream in
   *  arrival order — updated incrementally per chunk, so the integrity
   *  binding never buffers full output. */
  tailSha256: string;
  /** RFC-0100: true when bytes were dropped by the bounded tail ring. */
  tailTruncated: boolean;
}

export function checkRunArgv(template: string, file: string): string[] {
  const tokens = template
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);
  return tokens.map((t) => t.split("{file}").join(file));
}

export function runOracle(opts: {
  cwd: string;
  template: string;
  file: string;
  runDir: string;
  timeoutMs: number;
}): Promise<OracleRun> {
  const argv = checkRunArgv(opts.template, opts.file);
  const command = argv.join(" ");
  const started = Date.now();
  return new Promise((resolve) => {
    if (argv.length === 0) {
      resolve({
        command,
        exitCode: null,
        timedOut: false,
        durationMs: 0,
        failureClass: "spawn",
        ...tailEvidence("empty checkRun", false, hashText("empty checkRun")),
      });
      return;
    }
    // The oracle runner must resolve via PATH — an argv[0] with a path
    // separator resolves a file inside (or relative to) the session
    // worktree, which the session controls: `./node` would spawn a
    // repo-committed binary as the runner (CX-126 e2e). Repo helpers are
    // invoked through a PATH binary (`node scripts/x.mjs`), never as argv[0].
    if (/[/\\]/.test(argv[0]!)) {
      const msg = `checkRun argv[0] must be a PATH executable, not a path: ${argv[0]}`;
      resolve({
        command,
        exitCode: null,
        timedOut: false,
        durationMs: Date.now() - started,
        failureClass: "spawn",
        ...tailEvidence(msg, false, hashText(msg)),
      });
      return;
    }
    let totalBytes = 0;
    let tailBuf = Buffer.alloc(0);
    const hash = createHash("sha256");
    let settled = false;
    // Own process group so a timeout kills the whole tree (pnpm → vitest workers).
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(argv[0]!, argv.slice(1), {
        cwd: opts.cwd,
        env: verifierSubprocessEnv({ FORGE_CORRECTNESS_DIR: opts.runDir }),
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    } catch (err) {
      // A NUL byte in a session-writable checkRun token throws synchronously
      // (CX-129) — report a spawn failure, never reject the gate promise.
      const msg = err instanceof Error ? err.message : String(err);
      resolve({
        command,
        exitCode: null,
        timedOut: false,
        durationMs: Date.now() - started,
        failureClass: "spawn",
        ...tailEvidence(msg, false, hashText(msg)),
      });
      return;
    }
    if (child.pid !== undefined) liveOraclePids.add(child.pid);
    // RFC-0100: continuous drain into a bounded byte ring — the pipe can
    // never fill, and the incremental hash binds the tail to the complete
    // stream without buffering it. The text is materialized once at resolve,
    // never per chunk (a chunk boundary may split a multi-byte character).
    const keep = (chunk: Buffer) => {
      hash.update(chunk);
      totalBytes += chunk.length;
      tailBuf = Buffer.concat([tailBuf, chunk]).subarray(-TAIL_CAP_BYTES);
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (child.pid !== undefined) liveOraclePids.delete(child.pid);
      try {
        if (child.pid !== undefined && process.platform !== "win32")
          process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      resolve({
        command,
        exitCode: null,
        timedOut: true,
        durationMs: Date.now() - started,
        failureClass: "timeout",
        ...tailEvidence(tailBuf.toString("utf8"), totalBytes > tailBuf.length, hash.digest("hex")),
      });
    }, opts.timeoutMs);
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      if (child.pid !== undefined) liveOraclePids.delete(child.pid);
      clearTimeout(timer);
      resolve({
        command,
        exitCode: null,
        timedOut: false,
        durationMs: Date.now() - started,
        failureClass: "spawn",
        ...tailEvidence(
          tailBuf.length > 0 ? tailBuf.toString("utf8") : err.message,
          totalBytes > tailBuf.length,
          hash.digest("hex"),
        ),
      });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      if (child.pid !== undefined) liveOraclePids.delete(child.pid);
      clearTimeout(timer);
      // Reap detached grandchildren the oracle left running.
      try {
        if (child.pid !== undefined && process.platform !== "win32")
          process.kill(-child.pid, "SIGKILL");
      } catch {
        // group already gone
      }
      resolve({
        command,
        exitCode: code,
        timedOut: false,
        durationMs: Date.now() - started,
        failureClass: code === 0 ? "none" : "exit",
        ...tailEvidence(tailBuf.toString("utf8"), totalBytes > tailBuf.length, hash.digest("hex")),
      });
    });
  });
}
