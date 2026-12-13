# Spec-driven product development frame reference

The spec-driven product development frame (RFC-0064) is the governed process posture for building products from specifications: divergence before commitment, amplification before materialization, behavioral sensing before mass RFC scaffolding, and disciplined artifact handoffs. This document is the single normative wording — skills reference it, never fork it.

## The authority rule

**the prototype is a sensing organ, the spec is the authority**

Nothing a sensing probe produces is product input: probe code never merges into product code, never becomes a hidden authority, never substitutes for the spec. Findings enter the spec exclusively as amendments, and the operator re-accepts the amended spec before materialize.

## Vocabulary

| Term | Meaning |
|---|---|
| frame lane | one of `light`, `standard`, `program` — the risk-caliber classification of a spec-driven effort |
| amplification | the extension of spec-level grilling inside `fo-spec-ingest` that expands the spec's open spaces, fixes surfaces visually, and identifies risk seams |
| sensing probe | a disposable prototype built against one approved architectural risk seam to sense behavioral spec deviations before materialize |
| proto-report | the durable evidence artifact of a sensing probe |
| cold-read critique | the receiver's written objection round performed on artifact-only input before any execution |
| collapse | the operator's explicit selection among held-open variants or dispositions |

**the qualified term sensing probe is mandatory** — outcome probes (RFC-0041) verify deployed behavior; sensing probes sense behavioral spec deviations before materialize. The two artifact classes never share the bare word.

### Sensing-prototype phase (RFC-0067)

Phase placement: spec acceptance → amplification → operator-approved seam list → per seam: minimal bespoke probe → proto-report → findings enter the spec as amendments → operator re-acceptance → probe code deleted → `spec.materialize`. Every seam carries a terminal status (`probed`/`resolved`/`dropped` with reason) before materialize proceeds.

Ephemeral discipline and scoping — negative requirements:

- Probe code **never survives** in durable zones or product trees; deletion is deliberate and recorded in the report's disposal block.
- Probes are scoped to **1–3 probes per spec by risk seams** — the seam list is operator-approved; probing everything is forbidden.
- Probes are minimal bespoke throwaway code — no scaffolding, templates, or generators are built for them.

Durable evidence: proto-reports live at `docs/specs/<id>/evidence/prototypes/<seam>-proto-report.yaml` (schema `forge/proto-report@1`), carrying a SHA-256 manifest of the exact code tree that produced the readings — evidence bound to revision even though the tree itself is gone. `spec.validate` validates every report against the schema and rejects orphan evidence naming seams absent from the frame block. The prototype-report zone without a frame block fails validation closed with SPEC-21 because there is no approved seam list to bind the evidence to.



## Lanes

One frame, three lanes — mechanism depth scales with risk, never uniformly. Lane enumeration: **light / standard / program**.

| Lane | Trigger profile (start heuristic) | Obligatory frame phases |
|---|---|---|
| `light` | 1–2 RFC nodes, single product, narrow surface, reversible | cold-read critique at implementation handoff; everything else optional |
| `standard` | 3–7 RFC nodes or significant UI/backend surface, single product | amplification incl. surface mockups; sensing probes per approved seam list; all rituals |
| `program` | `>7` RFC nodes, or cross-product scope, or irreversible actions | full frame incl. external different-model artifact-only critique |

Assignment: machine-computed proposal at ingest plus operator confirmation; upgrading is always free; downgrading requires an amendment-recorded evidence reason. **the >7 boundary is shared with the fo-idea escalation threshold** — one system constant, not two.

All numeric lane thresholds carry the marker **calibration: pending**: they are start heuristics revised on pilot evidence after 2–3 pilot specs. Presenting them as final is a frame violation.

## Artifact classes and boundaries

- Vendored/authored spec packages (`docs/specs/<id>/` with `forge-spec.yaml`) are the input authority. Living feature specs under `docs/specs/live/` are as-built records downstream of implementation — a distinct artifact class the frame does not touch.
- Mockups are durable spec-amplification documents (`docs/specs/<id>/mockups/`) — static, executable-nothing, prove-nothing artifacts that fix inputs/outputs.
- Sensing-probe code is ephemeral scratch, deleted deliberately after report acceptance; durable evidence is only the proto-report.
- Exploration notes with machine-readable rubrics are informational working documents, never governance artifacts.

## Negative requirements (normative)

- No uniform-maximal coverage: never demand prototypes, mockups, or maximal ritual depth everywhere — depth scales with lane.
- No lane downgrade without an amendment-recorded evidence reason.
- No prototype code in durable zones or product trees.
- No pretend-precision: thresholds ship calibration-pending until pilot evidence exists.
- No premature collapse: the agent never selects among held-open variants — the operator collapses.
- No bare "probe" for sensing prototypes; no frame mechanism applied to living specs.

## Frame zones integrity posture

Post-ingest zones `mockups/` and `evidence/` inside a vendored spec are excluded from SPEC-01 integrity comparison with the same semantics as `amendments/` — mutable-by-design zones, never snapshot content. These zones are excluded only as direct children of the vendored spec root; nested directories that happen to carry the same names remain immutable snapshot content. The exclusion set is a **closed zone vocabulary, extension only by superseding RFC** — no configuration mechanism, no globs, no open-ended extension. Hash-covering mutable zones is impossible by construction: every probe run would become an invalidation event.


## The unified objection ritual (RFC-0068)

At every artifact handoff inside the frame — spec to sensing-probe build, spec to implementation, and (program lane) any artifact to independent review — the receiver performs the ritual before any execution. This section is the single normative wording; skills reference it, never fork it.

### Ritual depth

**cold-read critique by the executor at every handoff, plus independent different-model artifact-only critique in program lane**

The executor's own critique is never optional, in any lane. In program lane the independent critique is performed by a different model than the executor, artifact-only, without seeing the executor's critique first — independence, not confirmation. Where a different-model review is genuinely unavailable, the operator records the deviation explicitly rather than silently skipping.

### The ritual steps

1. **Trigger** — the handoff moment itself; no execution planning precedes the critique.
2. **Cold read** — the receiver reads the artifact package alone, explicitly as a critic, with no access to the author's intent beyond what the artifact carries.
3. **Written critique** — objections are enumerated; each objection names what the artifact says, why it is objectionable, and what would resolve it. **an explicitly empty critique is lawful; silence is not** — the absence of a critique artifact is itself a protocol violation.
4. **Dispositions** — every objection receives a recorded disposition from the artifact owner or operator: `accepted` (artifact amended), `rejected` (with reason), or `deferred` (with explicit revisit trigger). **execution begins only after every objection has a recorded disposition**.
5. **Record** — critiques and dispositions are lightweight written records attached to the handoff context (for spec handoffs, in the spec's evidence or amendment trail); they are working records, not governance documents. The protocol fixes their existence and completeness, not a heavy format.


