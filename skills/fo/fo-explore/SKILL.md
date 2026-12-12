---
name: fo-explore
description: Explore an idea in the codebase without creating an RFC or ADR. Produces a markdown exploration note in docs/explorations/. Use when weighing options before committing to a specification.
invocation: user
category: fo
concerns: document-only
dependsOn: ['my-preferences']
languagePolicy: ref(PREFERENCES.md)
bindings:
  requires: [paths.invariantsFile]
  optional: []
triggerPhrases: ["нам надо закрыть открытые вопросы", "explore this idea", "let me think about this", "what are the options for", "what if we"]
---

<!--
<MODULE_CONTRACT>
<purpose>fo-explore skill — Explore an idea in the codebase without creating an RFC or ADR. Produces a markdown exploration note in docs/explorations/. Use when weighing options before committing to a specification.</purpose>
<non-goals>
  <item>Do not execute skill logic — this document instructs agents; it is not runnable code.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1097: sweep — SKILL.md headers + classification fixes

Sweep batch 1: add Compass v2 headers to 45 SKILL.md files (purpose derived from frontmatter description). Fix non-skill-markdown exclusion to check filename not workspace-relative path (packages/AGENTS.md escaped it). Add .coverage to ignoredDirs.</item>
  <item>RFC-1247: triggerPhrases vocabulary sync — mined operator phrasing applied to this skill's trigger set.</item>
  <item>RFC-0065: generalized into the divergent-convergent exploration cycle — machine-readable rubrics before variants, explicit no-premature-collapse protocol, operator-only collapse authority, two invocation points (pre-spec and spec amplification).</item>
</CHANGE_SUMMARY>
-->

# Explore an idea before specification

Before starting, read `PREFERENCES.md` at the repository root. If the file is missing or `aiLanguage` is unset, ask the operator once and create the file using the `my-preferences` skill semantics.

> **This is a document-only skill.** It produces exploration notes in `docs/explorations/` — nothing else. It must never modify, create, or delete source code files. It must not run build commands, tests, or validation suites. Exploration notes are not governance documents — they have no status transitions, no validation, and no acceptance step. They are informational artifacts that may precede an RFC or ADR.

## Process

This skill implements the divergent-convergent exploration cycle (RFC-0065). One mechanism, two invocation points — pre-spec exploration and spec amplification inside `fo-spec-ingest`. Both produce the identical artifact shape.

### The cycle

```
rubrics (machine-readable, written FIRST)
  → divergent variants (2–5 per open question, distinct in kind)
  → evaluation against the pre-written rubrics
  → operator collapse (recorded: chosen / rejected / rationale)
  → optional re-divergence on operator bounce
  → convergent handoff (to spec authoring, spec amplification, or shelving)
```

### Protocol rules (normative)

1. **rubrics before variants** — hard ordering. Writing or adjusting rubrics after variants exist is forbidden unless the operator explicitly orders a re-divergence, in which case rubric changes are recorded with a reason. Criteria written under the influence of existing options are reverse-fit to a favorite.
2. **Variants distinct in kind** — cosmetic variations of one approach are one variant. Each variant carries: approach, trade-offs, invariant alignment (from `ref(forge.yaml bindings.paths.invariantsFile)`), blockers, estimated effort (small / medium / large).
3. **No premature collapse** — the agent never selects, never implements, never narrows to one branch before the operator collapses. A recommendation is lawful only when explicitly labeled with reasoning. Violation of this rule is a protocol violation, not a style issue.
4. **the operator collapses the superposition** — selection authority is never the agent's. The collapse is recorded: chosen variant, rejected variants, rationale in the operator's words where given.
5. **Honest evaluation** — the agent's own favorite must lose where it loses; evaluation language cites rubric criteria, not taste. `unknown` scores stay unknown — never upgrade an unverified score to fill the grid.

### Rubrics — machine-readable, schema forge/exploration-rubrics@1

Every exploration note embeds a rubrics YAML block validated against the closed schema `forge/exploration-rubrics@1` (`packages/forge/src/spec/exploration-rubrics-schema.ts`):

```yaml
schema: forge/exploration-rubrics@1
question: <string>
criteria:
  - id: <kebab-case>
    name: <string>
    weight: low | medium | high        # closed vocabulary; numeric weights forbidden
    description: <string>
evaluation:
  - variant: <kebab-case>
    scores:
      <criterion-id>: strong | adequate | weak | unknown
    notes: <string, optional>
collapse:
  status: open | collapsed | bounced
  chosen: <variant id or null>
  rejected: [<variant ids>]
  rationale: <string or null while open>
```

Unknown fields are rejected; numeric weights are forbidden — no pretend-precision before calibration evidence.

### Artifact shape

Write or extend `docs/explorations/<slug>.md`:

```markdown
# Exploration: <title>
**Date:** YYYY-MM-DD · **Invocation point:** pre-spec | spec-amplification · **Status:** open | collapsed | bounced

## Question
<what is being explored and why>

## Rubrics
```yaml
<the rubrics YAML block>
```

## Variants
### Variant: <kebab-id>
- **Approach** — ...
- **Trade-offs** — ...
- **Invariant alignment** — ...
- **Blockers** — ...
- **Estimated effort** — small / medium / large

## Evaluation
<per-variant assessment against the pre-written criteria — cite criteria ids, not taste>

## Collapse record
<chosen / rejected / rationale — empty while open>

## Handoff
<where the collapsed outcome goes: spec authoring, spec amplification amendments, or shelving with reason>
```

An existing note gains a new dated section rather than overwrite. Both invocation points produce this identical shape.

### Invocation point: spec amplification

When invoked from `fo-spec-ingest` amplification, the exploration targets open spaces inside a specification under ingestion. Collapse outcomes do not edit the spec directly — they enter as amendment proposals through the spec's amendment channel.

## Completion

Report in `aiLanguage`: the question, the variants held open, the rubric criteria, and the collapse state. If the superposition is still open, stop — the operator collapses, never the agent. Never end an open exploration with a recommendation phrased as a decision.
