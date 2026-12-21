/*
<MODULE_CONTRACT>
<purpose>RFC-0087 remediation lifecycle command module.</purpose>
<non-goals><item>No handler logic — delegates to os/remediation/handlers.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0087: initial four-command remediation module.</item></CHANGE_SUMMARY>
*/

import type { ForgeModule } from "../../src/forge-module.ts";

export async function createForgeRemediationModule(): Promise<ForgeModule> {
  const { runRemediationCapture } = await import("./handlers/capture.ts");
  const { runRemediationBriefing } = await import("./handlers/briefing.ts");
  const { runRemediationSelect } = await import("./handlers/select.ts");
  const { runRemediationClose } = await import("./handlers/close.ts");
  return {
    name: "forge-remediation",
    version: "0.1.0",
    runtime: "autonomous",
    declarations: [],
    pipelines: [],
    commands: [
      {
        name: "remediation.capture",
        description: "Capture schema-valid forge/review-findings@2 deferred observation findings into the immutable per-repo remediation event ledger. No pre-v2/prose fallback. Workspace-scoped.",
        scope: "workspace",
        contract: "remediation",
        rules: [
          { id: "REM-CAP-01", severity: "error" },
          { id: "REM-CAP-02", severity: "error" },
          { id: "REM-CAP-03", severity: "error" },
          { id: "REM-STORE-01", severity: "error" },
          { id: "REM-STORE-02", severity: "error" },
        ],
        mutatesState: true,
        idempotency: "rerun-safe",
        reads: ["docs/reviews/code/**/*.md", "docs/remediation/events/**/*.yaml"],
        writes: ["docs/remediation/events/**/*.yaml"],
        generates: [],
        cacheable: false,
        flags: { review: { kind: "string", required: true, description: "Workspace-relative v2 review report path." } },
        execute: runRemediationCapture,
      },
      {
        name: "remediation.briefing",
        description: "Derive deterministic root-cause remediation proposals. Preview is read-only; --write appends proposal facts and immutable briefing/measurement projections. --fleet-root derives a control-plane projection without writing products.",
        scope: "workspace",
        contract: "remediation",
        rules: [
          { id: "REM-BRIEF-01", severity: "error" },
          { id: "REM-BRIEF-02", severity: "error" },
          { id: "REM-FLEET-01", severity: "error" },
          { id: "REM-FLEET-02", severity: "error" },
          { id: "REM-FLEET-03", severity: "error" },
          { id: "REM-FLEET-04", severity: "error" },
          { id: "REM-STORE-01", severity: "error" },
        ],
        mutatesState: true,
        idempotency: "rerun-safe",
        reads: ["docs/remediation/events/**/*.yaml"],
        writes: ["docs/remediation/events/**/*.yaml", "docs/remediation/briefings/**", "docs/remediation/measurements/**", "docs/remediation/fleet/**"],
        generates: [
          { path: "docs/remediation/briefings/**", phase: "on-demand", volatile: true },
          { path: "docs/remediation/measurements/**", phase: "on-demand", volatile: true },
          { path: "docs/remediation/fleet/**", phase: "on-demand", volatile: true },
        ],
        cacheable: false,
        flags: {
          write: { kind: "boolean", description: "Persist briefing and measurement projections plus proposal open/refresh events." },
          "fleet-root": { kind: "string", description: "Workspace-relative control-plane products root for read-only fleet projection." },
        },
        execute: runRemediationBriefing,
      },
      {
        name: "remediation.select",
        description: "Record digest-bound human selection or plan approval for a current remediation proposal. Selection may raise but never lower the deterministic risk floor.",
        scope: "workspace",
        contract: "remediation",
        rules: [
          { id: "REM-SELECT-01", severity: "error" },
          { id: "REM-SELECT-02", severity: "error" },
          { id: "REM-SELECT-03", severity: "error" },
          { id: "REM-SELECT-04", severity: "error" },
          { id: "REM-SELECT-05", severity: "error" },
          { id: "REM-STORE-01", severity: "error" },
        ],
        mutatesState: true,
        idempotency: "rerun-safe",
        reads: ["docs/remediation/events/**/*.yaml"],
        writes: ["docs/remediation/events/**/*.yaml"],
        generates: [],
        cacheable: false,
        flags: {
          proposal: { kind: "string", required: true, description: "Proposal id." },
          digest: { kind: "string", required: true, description: "Current proposal digest visible to the operator." },
          by: { kind: "string", required: true, description: "human:<handle>." },
          reason: { kind: "string", required: true, description: "Operator decision reason." },
          "risk-tier": { kind: "string", description: "Optional raise-only risk override." },
          plan: { kind: "string", description: "Workspace-relative approved implementation plan artifact." },
        },
        execute: runRemediationSelect,
      },
      {
        name: "remediation.close",
        description: "Record execution linkage plus evidence-bound closure or reopening for a selected remediation proposal, then release the execution lease.",
        scope: "workspace",
        contract: "remediation",
        rules: [
          { id: "REM-CLOSE-01", severity: "error" },
          { id: "REM-CLOSE-02", severity: "error" },
          { id: "REM-CLOSE-03", severity: "error" },
          { id: "REM-CLOSE-04", severity: "error" },
          { id: "REM-CLOSE-05", severity: "error" },
          { id: "REM-CLOSE-06", severity: "error" },
          { id: "REM-CLOSE-07", severity: "error" },
          { id: "REM-CLOSE-08", severity: "error" },
          { id: "REM-CLOSE-09", severity: "error" },
          { id: "REM-CLOSE-10", severity: "error" },
          { id: "REM-CLOSE-11", severity: "error" },
          { id: "REM-CLOSE-12", severity: "error" },
          { id: "REM-CLOSE-13", severity: "error" },
          { id: "REM-CLOSE-14", severity: "error" },
          { id: "REM-CLOSE-15", severity: "error" },
          { id: "REM-CLOSE-16", severity: "error" },
          { id: "REM-CLOSE-17", severity: "error" },
          { id: "REM-CLOSE-18", severity: "error" },
          { id: "REM-CLOSE-19", severity: "error" },
          { id: "REM-CLOSE-20", severity: "error" },
          { id: "REM-CLOSE-21", severity: "error" },
          { id: "REM-CLOSE-22", severity: "error" },
          { id: "REM-CLOSE-23", severity: "error" },
          { id: "REM-CLOSE-24", severity: "error" },
          { id: "REM-CLOSE-25", severity: "error" },
          { id: "REM-CLOSE-26", severity: "error" },
          { id: "REM-STORE-01", severity: "error" },
        ],
        mutatesState: true,
        idempotency: "rerun-safe",
        reads: ["docs/remediation/events/**/*.yaml"],
        writes: ["docs/remediation/events/**/*.yaml"],
        generates: [],
        cacheable: false,
        flags: {
          proposal: { kind: "string", required: true, description: "Proposal id." },
          execution: { kind: "string", required: true, description: "Execution id from the execution lock." },
          evidence: { kind: "string", required: true, description: "Workspace-relative verification evidence artifact." },
          outcome: { kind: "string", required: true, description: "closed or reopened." },
          reason: { kind: "string", description: "Required for reopened outcome." },
        },
        execute: runRemediationClose,
      },
    ],
  };
}
