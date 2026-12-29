# Remediation lifecycle

RFC-0087 establishes the severity-aware closure and remediation lane.

## Fixed severity scope

- `critical` and `warning` findings are serious synchronous implementation work. They start `open` and are fixed through the ordinary review/fix loop before final implementation closure.
- Evidence-backed `observation` findings may be recorded as `deferred`. Deferral is not a waiver: capture creates canonical remediation backlog truth.
- Pure taste is not recorded as a finding or note.
- `fo-fix` uses the default worklist `critical + warning`. An explicit operator `fix all` invocation expands the worklist to every recorded open or deferred finding. Notes remain outside both modes.
- A newest independent review with `blockLevel: warning` is intermediate evidence, never final implementation-closing evidence. Final closure requires `pass` and complete capture of deferred observations.

## Commands and agent lane

The deterministic command surface is exactly:

```sh
forge remediation.capture --review <workspace-relative-review-report> --json
forge remediation.briefing [--write] --json
forge remediation.select --proposal <id> --digest <digest> --by human:<handle> --reason <reason> [--plan <path>] --json
forge remediation.close --proposal <id> --execution <id> --evidence <path> --outcome closed|reopened --json
```

`fo-remediate` is the only agent execution lane. It consumes an operator-selected current proposal digest, acquires the repository-scoped execution heartbeat lease, performs the minimum sufficient change, writes targeted evidence, and invokes `remediation.close`. Agents never hand-edit canonical events.

Closure evidence is machine-targeted: the evidence artifact carries `forge/remediation-closure-evidence@1` frontmatter bound to the proposal and execution, declares the approved blast radius, and records exact validation command results with each command's output artifact bound by path and SHA-256. For medium/high risk it additionally binds a final-pass `forge/review-findings@2` independent review report by path and SHA-256. `remediation.close` revalidates the approved plan digest before recording closure, verifies every evidence artifact hash, re-executes declared validation commands for a closed outcome, requires `REMEDIATION-PROOF <findingId> <claimSha256>` tokens in both the declared artifact and fresh close-time output, and records output digests plus proof bindings in the terminal event. Executable proof binding establishes fresh execution and exact finding coverage; for medium/high risk, semantic adequacy comes from the mandatory independent pass review rather than automated judgment of assertion prose. The close command requires honest reviewer isolation, a committed canonical report satisfying the persisted fo-review contract, schema-valid mode-consistent dispatch provenance (successful OpenCode dispatch, fallback-answering receipt, operator override, or honest isolated-inline fallback), and a schema-valid zero-open-finding pass report. It proves that the reviewed candidate is committed ancestry without later implementation-surface mutation, resolves the review's fixed diff-range base as candidate ancestry, and checks both that the review's `filesReviewed` stays inside the declared blast radius and that it covers every implementation mutation in the reviewed remediation diff.

## Operator authority boundary

`remediation.select` is operator-only. Agents must never invoke it; the handler refuses when a declared agent runtime environment is evident. The operator's own invocation is the authority channel, and `human:<handle>` actor fields are immutable attribution evidence for that invocation. This is a cooperative same-user provenance boundary, not cryptographic protection against a malicious process already controlling the operator account. Disputed or waived findings use the machine-validated operator-attribution resolution format so the actor, disposition, timestamp, rationale, and finding entry remain bound in review evidence.

## Topology and records

Remediation truth is a per-repo canonical ledger under `docs/remediation/events/<YYYY>/<MM>/`. Every lifecycle fact is one immutable `forge/remediation-event@1` YAML file. Derived briefings, measurements, and fleet projections bind the exact input event paths and SHA-256 digests; they are projections, never a second source of truth.

Control-plane fleet projection is read-only inside product repositories. It reads committed product-local artifacts and writes only in the invoking control-plane workspace when `--write` is explicit.

## Capture completeness across rebases

Capture completeness is content-keyed by construction and invariant under rebase. Exact matching is string equality over committed bytes: `reportSha256` is the SHA-256 of the report file content, and `candidateSha`, `reviewId`, the finding identity fields, and `claimSha256` are compared as strings. A rebase rewrites commit identity but never bytes, so a capture bundle that matched before a rebase matches after it — no topology input enters the comparison, and a capture-to-integration window does not need to be scheduled around foreign landings. This answers the multi-session fleet question of how a session can ever capture validly when foreign landings are unschedulable: captures never invalidate across a rebase, surface-preserving or not.

The completeness obligation covers every committed `forge/review-findings@2` report bound to the implementation target, including intermediate rounds a later report supersedes. That scope is deliberate anti-drop design: a deferral recorded in immutable committed evidence must enter remediation truth, and supersession must not silently erase it. The operational rule follows directly — run `remediation.capture` for every report the round persists and commit the report plus its capture event artifacts in the same evidence commit. An integration that carries an uncaptured report in its tree refuses FLOW-INT-21 whatever the freshness state of the closing evidence.

When that refusal names the evidence-input generation delta (`evidence inputs changed since the pre-rebase evaluation`), the delta is informational RFC-0056 transparency, not the refusal cause: any non-empty rebase rewrites `headSha` by construction, and neither capture completeness nor the RFC-0107 review-freshness oracle keys on it. Diagnose the named failure itself — the reports and findings the refusal enumerates — never the generation drift.

## Proposal vocabulary

A root-cause remediation proposal groups deferred findings by deterministic root-cause shape. `proposalId` is stable for the same deterministic group; `proposalDigest` changes when membership, risk, evidence, estimates, or grouping rationale change. Selection is valid only for the digest visible to the operator and is invalidated when a member finding becomes deferred again after that selection; a same-digest `proposal-refreshed` fact makes the redeferral explicit and requires fresh operator selection before execution. Medium/high-risk execution additionally requires digest-bound plan approval. The approved plan carries `forge/remediation-plan@1` frontmatter with the approved `blastRadius` list and exact non-mutating validation contracts (`command`, covered `findingIds`, and `defect absent:` assertion); closure evidence must repeat exactly that scope and contract list, and the final independent review may not inspect files outside it.
