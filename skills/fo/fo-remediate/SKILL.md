---
name: fo-remediate
description: Execute one selected remediation proposal under a digest-bound lease, with scoped validation and evidence-bound closure. Use after remediation.select, never as a substitute for operator selection.
invocation: user
category: fo
concerns: code-mutation
dependsOn: ['my-preferences']
languagePolicy: ref(PREFERENCES.md)
bindings:
  requires: []
  optional: []
triggerPhrases: ["execute remediation", "run the remediation proposal", "close the remediation proposal", "исполни remediation proposal"]
---

<!--
<MODULE_CONTRACT>
<purpose>fo-remediate skill — bounded execution lifecycle for one digest-bound selected remediation proposal.</purpose>
<non-goals>
  <item>Do not execute skill logic — this document instructs agents; it is not runnable code.</item>
  <item>Do not hand-edit canonical remediation events — only remediation.capture/briefing/select/close append them.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0087: initial severity-aware remediation execution lifecycle</item>
</CHANGE_SUMMARY>
-->

# fo-remediate

Before starting, read `PREFERENCES.md` at the repository root. If the file is missing or `aiLanguage` is unset, ask the operator once and create the file using the `my-preferences` skill semantics.

Execute exactly one operator-selected remediation proposal. The skill is an execution lane, not a selection authority and not a second fix queue: without a current `proposal-selected` event bound to the current proposal digest, stop and instruct the operator to run `remediation.select`. The agent must never run `remediation.select` itself or forge operator approval; selection and plan approval are operator-only acts.

## Inputs

Required:

- `proposalId` (`rmp-<16 hex>`) and the current `proposalDigest` shown by `remediation.briefing`;
- the workspace root of the product repository that owns the proposal;
- the operator selection already recorded through `remediation.select`.

Optional:

- an approved implementation plan path for medium/high risk;
- a narrower file/test scope approved by the operator.

## Lifecycle

### 1. Load immutable truth

Run the workspace-appropriate Forge invocation:

```sh
<forge> remediation.briefing --json
```

Use only the machine output. Confirm the proposal exists, is actionable, and the digest is current. Read canonical events only as evidence; never edit files under `docs/remediation/events/**`.

### 2. Verify operator authority

- Low risk: a current digest-bound `proposal-selected` event is sufficient.
- Medium/high risk: the latest selection for the same digest must also bind `--plan <path>` and its SHA-256. The approved plan must carry `forge/remediation-plan@1` YAML frontmatter with the approved `blastRadius` list and exact non-mutating `validation` contract list (`command`, covered `findingIds`, and `defect absent:` assertion). Before any mutation, reread the current plan bytes and compare their SHA-256 with the selection event; a mismatch is a hard stop, not a close-time discovery.
- The operator may raise risk at selection; execution never treats an override as lowering the deterministic floor.
- A stale digest, missing selection, missing plan approval, or edited plan content is a hard stop. Do not ask the agent runtime to improvise approval. Commit the approved plan artifact before creating the implementation candidate so post-candidate freshness proof can distinguish plan governance from later mutation.
- Classify the selected finding evidence before mutation. If the needed correction touches a contract, schema, generated/public API, trust/policy boundary, security/privacy/data-integrity boundary, migration, or multi-repository blast radius, `fo-remediate` refuses execution: route the work through the ordinary RFC/ADR governance lane. High-risk execution inside this skill is only for high-risk work outside those escalation classes.

### 3. Acquire the repository execution lease

Resolve the common git directory (`git rev-parse --git-common-dir`) and create `<git-common-dir>/forge/remediation-execution.lock` atomically. The JSON payload is `forge/remediation-execution-lock@1` with `proposalId`, `proposalDigest`, `executionId`, agent identity, `startedAt`, `heartbeatAt`, and `pid` when meaningful.

- A fresh lock for another execution refuses this run.
- A lock whose heartbeat is older than ten minutes is stale. Do not delete it silently: inspect it, then either obtain explicit operator removal or use the reopening path with `staleLock` frontmatter binding the exact lock proposal, digest, execution, start, and heartbeat fields.
- Renew `heartbeatAt` after every mutation or validation step and at least every two minutes.
- The lease is cooperative concurrency control, not a security boundary.

### 4. Execute the minimum sufficient change

Work only on the selected proposal's root-cause scope. Prefer the smallest upstream correction that satisfies the grouped findings; do not sweep unrelated debt, reformat foreign files, or broaden the blast radius. For medium/high risk follow the approved plan's blast-radius, rollback, and verification constraints.

Respect ordinary Forge discipline: reproduce defects first where applicable, keep tests honest, do not weaken gates, and stage only files owned by this execution.

### 5. Validate and write targeted evidence

Run the narrowest meaningful validation first, then broader scoped validation warranted by the touched surface. For medium/high risk, commit the remediation diff before closure and run an independent final-pass `fo-review` of that commit at the approved plan's blast radius through `rfc.review.dispatch`; persist and commit the canonical v2 review report plus the provenance required for its honest dispatch mode before closure: a successful dispatch receipt before closure for OpenCode, a fallback-answering receipt, an operator-override selection, or an honest isolated-inline fallback. Write one workspace-relative evidence artifact, for example `docs/remediation/evidence/<proposalId>-<executionId>.md`, with YAML frontmatter shaped as `forge/remediation-closure-evidence@1`:

```yaml
---
schema: forge/remediation-closure-evidence@1
proposalId: <proposal-id>
executionId: <execution-id>
blastRadius:  # approved plan scope; required for medium/high risk
  - <workspace-relative file-or-directory>
validation:
  - command: <exact validation command that emits the proof token>
    findingIds:
      - <finding-id-covered-by-this-probe>
    assertion: defect absent: <observable defect-absence predicate>
    exitCode: 0
    artifact:
      path: <captured-validation-output-or-log>
      sha256: <artifact bytes sha256>
independentReview:  # required for medium/high risk
  path: <workspace-relative-review-report>
  sha256: <report bytes sha256>
---
```

Each validation command must be a semantic probe for its covered findings and emit `REMEDIATION-PROOF <findingId> <claimSha256>` only after the defect-absence check passes. The captured output artifact must contain the same token; `remediation.close` re-executes the command and requires the token in its own fresh output as well. The body records proposal digest, approved plan reference when present, mutations and commits produced, validation context, and remaining risk or the failure signature when validation did not pass. Evidence must exist and satisfy the machine-readable closure contract before closure. A commit landing is never by itself closure evidence.

### 6. Close or reopen through the deterministic command

Invoke:

```sh
<forge> remediation.close \
  --proposal <proposal-id> \
  --execution <execution-id> \
  --evidence <workspace-relative-evidence-path> \
  --outcome closed \
  --json
```

Use `--outcome reopened --reason "<failure>"` when validation fails, the approved plan cannot be followed, or execution must stop after partial mutation. `remediation.close` validates the digest-bound selection, risk/plan gate, fresh matching lease, evidence SHA-256, validation artifact hashes and proof tokens, re-executes the declared validation commands itself for a closed outcome and verifies their fresh proof output, independent-review freshness, and review scope; it appends the execution-linkage and terminal facts and releases the matching lease in a finally path, including validation failures and exact idempotent retries. The review fixed-point must resolve as candidate ancestry and `filesReviewed` must cover every implementation file in the reviewed remediation diff, not merely fit inside the blast radius. If close fails after lease acquisition, correct the evidence or execution state and acquire a fresh lease before retrying; existing linkage truth is reused rather than duplicated. The rule is simple: never hand-edit canonical events, event files, or the lock to simulate closure.

### 7. Commit truth atomically

Commit the implementation and evidence artifacts together with the canonical event additions that `remediation.close` appended. The commit message identifies the remediation proposal. If implementation and evidence were already committed earlier, the trailing remediation records may be a process-evidence commit; do not amend public or reviewed history.

## Hard stops

Stop without mutating when:

- selection or plan authority is absent/stale;
- a fresh conflicting lease exists;
- canonical events are malformed;
- the proposal no longer exists in the current derivation;
- the approved plan forbids the contemplated mutation.

Stop after mutation through the reopened outcome when validation remains red or the execution cannot finish honestly. Partial mutation hidden by a deleted lock is a governance violation.
