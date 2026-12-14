/*
<MODULE_CONTRACT>
<purpose>RFC-0075: shared harness for the win32 NTFS evidence probes —
run metadata, temp-dir confinement, timed-loop statistics, and the
inconclusive-over-fabrication result discipline. Probes are evidence
scripts, not tests: they run on Windows CI runners and on Linux for the
POSIX reference record, emitting one JSON document to stdout.</purpose>
<non-goals>
  <item>Never imported by verifier or product code — probes are standalone research tooling.</item>
  <item>No forge-package imports: probes must run without a monorepo build.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0075: initial probe kit</item>
</CHANGE_SUMMARY>
*/

import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const PROBE_SCHEMA = "forge/win32-ntfs-probe@1";

export interface ProbeMeta {
  platform: NodeJS.Platform;
  osType: string;
  osRelease: string;
  arch: string;
  nodeVersion: string;
  probeVersion: number;
  runAt: string;
}

export function probeMeta(probeVersion: number): ProbeMeta {
  return {
    platform: process.platform,
    osType: os.type(),
    osRelease: os.release(),
    arch: process.arch,
    nodeVersion: process.version,
    probeVersion,
    runAt: new Date().toISOString(),
  };
}

export interface ProbeResult {
  schema: typeof PROBE_SCHEMA;
  probe: string;
  meta: ProbeMeta;
  findings: Record<string, unknown>;
  inconclusive: string[];
}

/** Print the single JSON result document and nothing else. */
export function emit(result: ProbeResult): void {
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
}

export function makeResult(
  probe: string,
  probeVersion: number,
  findings: Record<string, unknown>,
  inconclusive: string[],
): ProbeResult {
  return { schema: PROBE_SCHEMA, probe, meta: probeMeta(probeVersion), findings, inconclusive };
}

/** Run fn inside a fresh private temp dir, always cleaning up best-effort. */
export function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(path.join(os.tmpdir(), "wprobe-"));
  try {
    return fn(dir);
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // Cleanup failure is recorded nowhere deliberately: probes are read-only
      // in effect; a leaked temp dir is runner-local noise, not evidence.
    }
  }
}

export interface OpOutcome {
  ok: boolean;
  code: string | null;
  message: string | null;
}

/** Capture an operation's success or its error code — never throws. */
export function tryOp(fn: () => unknown): OpOutcome {
  try {
    fn();
    return { ok: true, code: null, message: null };
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    return { ok: false, code: typeof e?.code === "string" ? e.code : null, message: String(e?.message ?? error) };
  }
}

export interface TimingStats {
  iterations: number;
  p50Ms: number;
  p95Ms: number;
  meanMs: number;
  minMs: number;
  maxMs: number;
}

/** Time op over iterations; warmup runs first so JIT/cache effects settle. */
export function timeOp(op: () => void, iterations: number, warmup = 5): TimingStats {
  for (let i = 0; i < warmup; i++) op();
  const samples: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    op();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  const sum = samples.reduce((a, b) => a + b, 0);
  const pick = (q: number): number => samples[Math.min(samples.length - 1, Math.floor(q * samples.length))]!;
  return {
    iterations,
    p50Ms: pick(0.5),
    p95Ms: pick(0.95),
    meanMs: sum / samples.length,
    minMs: samples[0]!,
    maxMs: samples[samples.length - 1]!,
  };
}
