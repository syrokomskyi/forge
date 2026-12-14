/*
<MODULE_CONTRACT>
<purpose>RFC-0075 probe round 2 (matrix row R05): fs.watch event fidelity
per platform — whether a mid-window plant+unlink leaves its event record,
event ordering/timing, buffer behavior under burst, rename-event pairing,
and subdirectory coverage. The spawn-window watch is the verifier's
transient-plant detection primitive; its Windows binding decision requires
this evidence.</purpose>
<non-goals><item>No verifier code — research evidence only.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0075: initial</item></CHANGE_SUMMARY>
*/
import { mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync, watch, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { emit, makeResult } from "./probe-kit.ts";

interface WatchEvent {
  eventType: string;
  filename: string | null;
  atMs: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function watchExperiment(dir: string, actions: () => Promise<void> | void): Promise<{ events: WatchEvent[]; error: string | null }> {
  const events: WatchEvent[] = [];
  let error: string | null = null;
  const start = performance.now();
  const watcher = watch(dir, (eventType, filename) => {
    events.push({ eventType, filename: filename === null ? null : String(filename), atMs: performance.now() - start });
  });
  watcher.on("error", (e) => {
    error = String(e);
  });
  await sleep(150); // let the watch arm — platform-dependent latency
  await actions();
  await sleep(400); // drain window for late/queued events
  watcher.close();
  return { events, error };
}

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "wprobe10-"));
const findings = await (async (dir) => {
  const out: Record<string, unknown> = {};

  // E1: the core attack shape — plant then unlink inside the window.
  out["plant-then-unlink"] = await watchExperiment(dir, () => {
    const f = path.join(dir, "plant.txt");
    writeFileSync(f, "x");
    unlinkSync(f);
  });

  // E2: plant that stays — control.
  out["plant-persistent"] = await watchExperiment(dir, () => {
    writeFileSync(path.join(dir, "staying.txt"), "x");
  });

  // E3: rename into the dir (the exchange shape) and rename within.
  out["rename-into-and-within"] = await watchExperiment(dir, () => {
    const outside = path.join(dir, "..", `outside-${path.basename(dir)}.txt`);
    writeFileSync(outside, "x");
    renameSync(outside, path.join(dir, "arrived.txt"));
    renameSync(path.join(dir, "arrived.txt"), path.join(dir, "renamed.txt"));
    rmSync(outside, { force: true });
  });

  // E4: burst — 40 rapid create+delete cycles, buffer-loss detector.
  out["burst-40-cycles"] = await watchExperiment(dir, () => {
    for (let i = 0; i < 40; i++) {
      const f = path.join(dir, `burst-${i}.txt`);
      writeFileSync(f, "x");
      unlinkSync(f);
    }
  });

  // E5: events inside a SUBDIRECTORY — non-recursive watch coverage.
  mkdirSync(path.join(dir, "sub"), { recursive: true });
  out["subdirectory-plant"] = await watchExperiment(dir, () => {
    const f = path.join(dir, "sub", "deep.txt");
    writeFileSync(f, "x");
    unlinkSync(f);
  });

  // E6: file content rewrite (no create/unlink) — modify visibility.
  writeFileSync(path.join(dir, "rewrite-me.txt"), "v1");
  out["content-rewrite"] = await watchExperiment(dir, () => {
    writeFileSync(path.join(dir, "rewrite-me.txt"), "v2-longer");
  });

  return out;
})(tmpRoot);
try {
  rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
} catch {
  /* runner-local noise */
}

// Summarize per experiment: counts by type, whether plant+unlink pairs are
// both visible, filename fidelity, and timing spread.
const summary: Record<string, unknown> = {};
for (const [name, result] of Object.entries(findings as Record<string, { events: WatchEvent[]; error: string | null }>)) {
  const byType: Record<string, number> = {};
  const names = new Set<string>();
  for (const e of result.events) {
    byType[e.eventType] = (byType[e.eventType] ?? 0) + 1;
    if (e.filename !== null) names.add(e.filename);
  }
  summary[name] = {
    totalEvents: result.events.length,
    byType,
    distinctFilenames: [...names].slice(0, 50),
    watchError: result.error,
    eventSpreadMs: result.events.length > 1 ? Math.max(...result.events.map((e) => e.atMs)) - Math.min(...result.events.map((e) => e.atMs)) : 0,
  };
}

emit(makeResult("probe-10-watch-event-fidelity", 1, { summary, raw: findings }, []));
