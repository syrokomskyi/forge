---
name: fo-harvest
description: Boundary friction/insight harvest — triage live pain jots at integration, close, remediation-release, or substantial-deliverable boundaries, then write exactly one validated receipt.
category: fo
invocation: user
concerns: document-only
dependsOn:
  - my-preferences
languagePolicy: ref(PREFERENCES.md)
triggerPhrases: ["harvest frictions", "triage pain jots", "boundary harvest"]
---

<!--
<MODULE_CONTRACT>
<purpose>fo-harvest skill — agent-judgment triage of repository-local pain jots at work-unit boundaries (RFC-0091).</purpose>
<non-goals>
  <item>Do not execute skill logic — this document instructs agents; it is not runnable code.</item>
  <item>Do not scan code for portable patterns — that operator-invoked self-growth loop is fo-port-harvest.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0091: boundary harvest skill for friction/insight triage.</item>
</CHANGE_SUMMARY>
-->

# fo-harvest

Harvest live friction and insight capture at a work-unit boundary. This skill owns **judgment and content**. The journal module and commands own only validated transport.

## When to invoke

Invoke after a successful non-dry-run `flow.integrate`, `flow.close`, or `remediation.close`; after completing a substantial deliverable whose pain is still fresh; when `friction.harvest.status` reports `gaps` or open jots; or when the operator explicitly asks for friction harvest. Do not run it on a schedule and do not invoke it for a trivial zero-friction step unless a jot exists.

## Inputs

Read `PREFERENCES.md` at the repository root. Use `aiLanguage` for all communication.


- `.agents/jots/<writer>.ndjson` — local live capture. Read structurally; never edit it by hand.
- `friction.harvest.status --json` — coverage context, trigger metadata, open jots, and damage counters.
- The friction registry under `docs/frictions/` — read-only input for recurrence matching.

Narrative fields (`pain`, `ref`, `wave`) are repository-local. Never copy them into telemetry, exported evidence, or status output.

## Process

1. **Establish writer continuity.** Determine the lower-kebab writer id used for this work session (`--writer`, `FORGE_JOT_WRITER`, or the flow-session-derived writer). If none exists in direct mode, mint one stable id for the work session and record it in session state so every subsequent jot and receipt uses the same identity.
2. **Scan the just-completed unit first.** Look for unnoticed frictions — refusals, retries, misleading errors, workarounds, or manual recovery the agent pushed through without jotting. When one is genuine, jot it immediately through `friction.jot` before triage; do not invent friction to make the harvest nonzero.
3. **Select open jots honestly.** Read open jots for the current writer first. Scan repository-wide open jots only when the agent owns them or can attribute them safely; otherwise leave them open and report them instead of claiming another writer's pain.
4. **Triage each selected jot by judgment.** One jot may produce zero or more outcomes:
   - **friction record** — match existing records first. New records go only through `friction.add`; recurrences go through `friction.add --recurrence-of F-NNNN`. Preserve ownership classification and measure quality.
   - **insight** — route to exactly one inherited route: `memory`, `agents-rule`, `adr`, `dna`, or `forge-pattern`. Portable code-pattern candidates remain pending for `fo-port-harvest`; never invoke that interactive portability loop inside a boundary close.
   - **drop** — drop only with one closed reason: `noise`, `duplicate`, `not-preventable`, or `unclear`.
5. **Land routed artifacts through their owners.** Friction records use `friction.add`; durable memory/rules/ADRs follow their owning surfaces. This skill never reimplements validation, id allocation, generated-file ownership, or command registries.
6. **Write exactly one receipt.** After all triage for this boundary completes, invoke `friction.harvest.receipt` once with every processed `--jot-id` and every `--outcome` (`friction:F-NNNN`, `insight:<route>`, or `dropped:<reason>`). Include exact `--session-id` / `--trigger-invocation-id` only when they are real, observed identities. The receipt line is the coverage proof; without it the harvest did not count.
7. **Verify and report compactly.** Re-run `friction.harvest.status --json`; report records written, insights routed, drops, remaining open jots, and the final coverage verdict. Gaps warn; they never block integration, closure, or release.

### Recurrence and escalation routing

Match by `category` plus normalized signature (lowercase, volatile dates/ids/paths/session stamps removed, mechanism noun kept):

- **Match on `open`** → run `friction.add --recurrence-of <F-NNNN>` and report the recurrence.
- **Match on `addressed`** → run `friction.add --recurrence-of <F-NNNN>`, then set `status: escalated` on that one per-record file: recurrences against an already-addressed entry mean the measure did not hold. NEVER append a second docs-rule measure to the same entry; its `measure` must name the mechanical obligation (RFC/ADR id, queue item, repo path, or command token).
- **Match on `escalated`** → increment recurrences and keep the existing mechanical measure unchanged; backlog pressure is the signal.
- **No match** → create the record through `friction.add` with ownership classification and, when the measure already landed, `--status addressed --artifacts <paths>`.

## Constraints

- Never machine-generate friction content. Recognition, measure authoring, recurrence judgment, and insight routing remain agent judgment.
- Never hand-edit `.agents/jots/`; appends go only through `friction.jot` and `friction.harvest.receipt`.
- Exactly one triage receipt per harvest invocation — even when every jot is dropped or the input set is empty but a boundary was explicitly triaged.
- No invented numeric duration/size thresholds and no new telemetry event kinds.
- Coverage warnings never block work. Honest `no-activity` degradation is preferable to fabricated coverage.
