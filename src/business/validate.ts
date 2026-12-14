/*
<MODULE_CONTRACT>
<purpose>RFC-0045 contract 3 / AC-7: business.validate — the direct-mode root
artifact gate. Executes the validation surfaces declared in the business
manifest and aggregates them into one verdict, giving direct mode the same
honest gate product validation gives products. Fails closed when no surfaces
are declared, when discovery is uncertain, and when a declared surface cannot
execute — a declaration that cannot execute is itself a violation.</purpose>
<non-goals>
  <item>No interpretation of surface output — the surface owns its semantics; the gate owns aggregation.</item>
  <item>No product validation re-entry — products have their own gates.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0047: integrate export-zone evaluation into business.validate</item>
  <item>RFC-0047 review r1: preserve export evidence on the no-surfaces refusal</item>
  <item>RFC-0047 review r2: route export topology reads through the injected WorkspaceIO port</item>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { spawn } from "node:child_process";
import { formatPlatformRefusal } from "../platform/platform.ts";
import { resolveShellForSpawn } from "../platform/resolve-sh.ts";
import type { ForgeCommandInput, ForgeRuntimeContext } from "../types.ts";
import { controlPlaneEnforcementActive } from "./dispatch.ts";
import { businessDiscoverySync } from "./runtime.ts";
import { loadBusinessManifest } from "./manifest.ts";
import { evaluateExportLines, type ExportEvaluation } from "./export-lines.ts";
import { ambientIo } from "../utils/io.ts";

export interface BusinessValidateSurfaceResult {
  id: string;
  run: string;
  exitCode: number | null;
  ok: boolean;
  error?: string;
  stderrTail?: string;
}

export interface BusinessValidateResult {
  data: {
    command: "business.validate";
    status: "pass" | "fail" | "blocked";
    surfaces?: BusinessValidateSurfaceResult[];
    exports?: ExportEvaluation | { status: "not-declared" };
    diagnostics?: Array<{ ruleId: string; severity: string; message: string; fixHint?: string }>;
  };
  exitCode: number;
  summary: string;
  nextSteps?: Array<{ action: string; kind: "required" | "optional" }>;
}

const blocked = (
  ruleId: string,
  message: string,
  fixHint: string,
  summary: string,
  nextAction: string,
  extra?: {
    exports?: ExportEvaluation | { status: "not-declared" };
    diagnostics?: Array<{ ruleId: string; severity: string; message: string; fixHint?: string }>;
  },
): BusinessValidateResult => ({
  data: {
    command: "business.validate",
    status: "blocked",
    ...(extra?.exports !== undefined ? { exports: extra.exports } : {}),
    diagnostics: [{ ruleId, severity: "error", message, fixHint }, ...(extra?.diagnostics ?? [])],
  },
  exitCode: 1,
  summary,
  nextSteps: [{ action: nextAction, kind: "required" }],
});

/** Surface execution with a real timeout story: `detached` makes the shell
 * a process-group leader, so the timeout's group kill reaches the command's
 * descendants — killing the shell alone would leave grandchildren running
 * past the gate's verdict. */
interface SurfaceExecution {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stderr: string;
  treeKillUncertain?: boolean;
  spawnError?: string;
}

function execSurface(run: string, cwd: string, timeoutMs: number): Promise<SurfaceExecution> {
  return new Promise((resolveExec) => {
    const shellResolution = resolveShellForSpawn();
    if (shellResolution.shell === null) {
      resolveExec({
        code: null,
        signal: null,
        timedOut: false,
        stderr: formatPlatformRefusal(shellResolution.refusal!),
        spawnError: shellResolution.refusal!.id,
      });
      return;
    }
    const child = spawn(run, {
      cwd,
      shell: shellResolution.shell,
      env: { ...process.env },
      detached: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    let timedOut = false;
    let settled = false;
    // Set when only the direct shell could be killed (Windows fallback) —
    // descendants may outlive the verdict, and the diagnostic must say so.
    let treeKillUncertain = false;
    // Bounded tail: only the last lines are ever reported, so the buffer
    // discards everything beyond the tail window — a noisy surface must not
    // exhaust the gate's memory before its own timeout fires.
    const STDERR_TAIL_LIMIT = 16_384;
    const settle = (result: SurfaceExecution) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveExec(result);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      // Whatever the platform or the kill mechanism's fortune, the surface
      // settles within this grace window — an unkillable process must not
      // hang the gate past its own verdict.
      const KILL_GRACE_MS = 5_000;
      const grace = setTimeout(() => {
        settle({ code: null, signal: null, timedOut, stderr, treeKillUncertain });
      }, KILL_GRACE_MS);
      grace.unref?.();
      if (process.platform === "win32") {
        // Windows has no POSIX process groups — taskkill /T is the tree kill.
        // Its outcome is observed: a failed dispatch falls back to killing
        // the direct child, and the grace timer bounds either way.
        try {
          const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
          // Both failure modes fall back to the direct child kill: a spawn
          // error AND an unsuccessful exit — a taskkill that runs but fails
          // to kill the tree is still a failed tree kill.
          const fallbackKill = () => {
            // The fallback reaches only the direct shell — descendants may
            // outlive the verdict, which the timeout diagnostic must carry.
            treeKillUncertain = true;
            try {
              child.kill("SIGKILL");
            } catch {
              // Already gone — the close event settles the surface either way.
            }
          };
          killer.on("error", fallbackKill);
          killer.on("close", (killerCode) => {
            if (killerCode !== 0) fallbackKill();
          });
          killer.unref();
        } catch {
          treeKillUncertain = true;
          try {
            child.kill("SIGKILL");
          } catch {
            // Already gone — the close event settles the surface either way.
          }
        }
        return;
      }
      // Negative pid = the child's process group (valid because detached).
      try {
        process.kill(-(child.pid as number), "SIGKILL");
      } catch {
        // The group kill failed — the fallback reaches only the direct shell,
        // so descendants may outlive the verdict and the diagnostic must say so.
        treeKillUncertain = true;
        try {
          child.kill("SIGKILL");
        } catch {
          // Already gone — the close event settles the surface either way.
        }
      }
    }, timeoutMs);
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_TAIL_LIMIT);
    });
    child.on("error", (error) => {
      settle({ code: null, signal: null, timedOut, stderr, spawnError: error.message });
    });
    child.on("close", (code, signal) => {
      settle({ code, signal, timedOut, stderr, treeKillUncertain });
    });
  });
}

export async function runBusinessValidate(
  input: ForgeCommandInput,
  context: ForgeRuntimeContext,
): Promise<BusinessValidateResult> {
  void input;
  const workspaceRoot = context.workspaceRoot;

  // Topology: the gate is the direct-mode artifact gate — meaningful only in
  // business enforcement territory. Uncertainty fails closed: unproven
  // evidence cannot authorize execution of declared surfaces either.
  if (!controlPlaneEnforcementActive(workspaceRoot)) {
    return blocked(
      "BIZ-VAL-03",
      "business.validate runs at a business control-plane root in direct mode — this topology is not business enforcement territory",
      "run business.validate from the business root; products use their own validation gates",
      "[business.validate] refused: BIZ-VAL-03 not business enforcement territory",
      "re-run at the business control-plane root",
    );
  }
  const discovery = businessDiscoverySync(workspaceRoot);
  if (discovery.uncertain || discovery.root === null) {
    return blocked(
      "BIZ-VAL-04",
      "business-territory discovery is uncertain — malformed declaration evidence means no manifest (even a valid declared one) can authorize surface execution",
      "resolve the malformed forge.yaml evidence making discovery uncertain, then re-run business.validate",
      "[business.validate] refused: BIZ-VAL-04 uncertain business-territory discovery",
      "resolve malformed declaration evidence in the discovery chain",
    );
  }

  const effectiveIo = context.io ?? ambientIo;
  const business = await loadBusinessManifest(discovery.root as string, effectiveIo);
  let exportEvaluation: ExportEvaluation | { status: "not-declared" } | undefined;
  if (business?.exportsDir !== undefined) {
    exportEvaluation = await evaluateExportLines(discovery.root as string, effectiveIo);
  } else {
    exportEvaluation = { status: "not-declared" };
  }
  const exportDiagnostics = exportEvaluation.status === "not-declared"
    ? []
    : (exportEvaluation as ExportEvaluation).diagnostics.map((d) => ({
        ruleId: d.ruleId,
        severity: d.severity,
        message: d.message,
        ...(d.fixHint ? { fixHint: d.fixHint } : {}),
      }));
  const surfaces = business?.validation?.surfaces ?? [];
  if (surfaces.length === 0) {
    return blocked(
      "BIZ-VAL-01",
      "business manifest declares no validation surfaces — a gate over a vacuum proves nothing",
      "declare business.validation.surfaces (id + run) in the root forge.yaml, then re-run business.validate",
      "[business.validate] refused: BIZ-VAL-01 no declared validation surfaces",
      "declare business.validation.surfaces in the root forge.yaml",
      { exports: exportEvaluation, diagnostics: exportDiagnostics },
    );
  }

  const results: BusinessValidateSurfaceResult[] = [];
  for (const surface of surfaces) {
    // The surface is consumer-declared data executed with the consumer's own
    // authority — the npm-scripts trust model. The engine never interprets
    // surface content; it executes, observes the exit status, and aggregates.
    const executed = await execSurface(surface.run, discovery.root as string, 600_000);
    if (executed.spawnError !== undefined) {
      // Spawn-level failure — the declaration itself cannot execute, which is
      // a violation of the declaration, not of the validated artifacts.
      results.push({
        id: surface.id,
        run: surface.run,
        exitCode: null,
        ok: false,
        error: `surface could not execute: ${executed.spawnError}`,
      });
      continue;
    }
    const exitCode = executed.timedOut || executed.signal !== null ? null : (executed.code ?? 1);
    const stderrTail = executed.stderr.trim() !== ""
      ? executed.stderr.trim().split("\n").slice(-5).join("\n")
      : undefined;
    results.push({
      id: surface.id,
      run: surface.run,
      exitCode,
      ok: exitCode === 0,
      ...(exitCode !== 0 && stderrTail !== undefined ? { stderrTail } : {}),
      ...(exitCode === null
        ? {
            error: executed.timedOut
              ? `surface timed out — a process-tree kill was dispatched (process group on POSIX, taskkill /T on Windows)${executed.treeKillUncertain ? "; the tree kill fell back to the direct shell only — descendants may still be running" : ""}`
              : `surface terminated by signal ${executed.signal ?? "unknown"} — the declaration cannot complete`,
          }
        : {}),
    });
  }

  const failed = results.filter((r) => !r.ok);
  const exportErrors = exportDiagnostics.filter((d) => d.severity === "error");
  const pass = failed.length === 0 && exportErrors.length === 0;
  return {
    data: {
      command: "business.validate",
      status: pass ? "pass" : "fail",
      surfaces: results,
      exports: exportEvaluation,
      ...(exportDiagnostics.length > 0 ? { diagnostics: exportDiagnostics } : {}),
    },
    exitCode: pass ? 0 : 1,
    summary: pass
      ? `business.validate: pass — ${results.length} surface(s) green`
      : `business.validate: fail — ${failed.length}/${results.length} surface(s) failing: ${failed.map((f) => f.id).join(", ")}`,
    ...(pass
      ? {}
      : {
          nextSteps: failed.map((f) => ({
            action: `investigate surface ${f.id}: ${f.run}`,
            kind: "required" as const,
          })),
        }),
  };
}
