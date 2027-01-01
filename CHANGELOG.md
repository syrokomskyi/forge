# Changelog

All notable changes to `@warpgogol/forge` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

For the full commit history, see the [GitHub releases page](https://github.com/syrokomskyi/forge/releases).

## [12.8.0] — Unreleased

_`flow.peers` becomes a versioned mutation-occupancy census: consumers can distinguish proven active mutation units from unknown or inconsistent state without scanning Forge internals themselves._

### Added

- Add the `forge/peers@2` operational census to `flow.peers` (RFC-0110): the report now covers registered and unregistered flow-session branches, branch/worktree existence, explicit tri-state lifecycle terminality (`false` proven non-terminal, `true` proven terminal, `null` unknown), held state, linked and registry-recorded worktrees, per-worktree mission directory identity and manifest-declared `manifestId`, mission-scan state, primary checkout dirt, the integrate-lock holder disposition, and live op-claims.
- Add typed degradation diagnostics across target, git, registry, lifecycle, worktree, mission, primary, lock, and op-claim surfaces. Missing, unreadable, malformed, or inconsistent inputs remain visibly unknown instead of collapsing into falsely empty census arrays.

### Changed

- `flow.peers --json` now emits `schema: forge/peers@2` as a clean compatibility boundary. The command name, read-only behavior, and business targeting are unchanged, but the previous `forge/peers@1` report shape and its flat `branchesInFlight`, `openMissions`, and `claimsByCheckout` fields are no longer emitted.
- Integrate-lock liveness follows the lock's authoritative no-age-break semantics: a same-host live holder does not become stale merely because it is older than a fixed time budget, while dead or non-live residue remains explicit degradation evidence.

### Scope

- This release provides point-in-time observation only. `flow.peers` does not decide quality admission, infer ownership or intent, acquire a mutation-slot lease, enforce serialization, clean residue, mutate locks/claims/registry/journal/missions/git refs, or guarantee freedom from a later concurrent mutation.
- Consumers that require mutation-slot proof must feature-detect `forge/peers@2` and fail closed when the host cannot provide it or when the report carries relevant degradations. Atomic slot enforcement remains outside this release.

## [12.7.6] — Unreleased

### Fixed

- Postfix `<cmd> --help` renders help instead of dying on required-flag validation (werkstatt F-0540): the shared CLI kernel validated declared required flags before consulting the help flag, so `forge flow.integrate --help` — the natural discovery shape — errored with KERNEL-FLAG-03 naming the missing flags and never showed the help. The help check is hoisted ahead of required-flag validation; a missing required flag without `--help` stays a validation error.
- The durable-state removal guard merges session archive trees leaf-by-leaf instead of deadlocking teardown (werkstatt F-0544): a session that aborted a mission in-flight carried a nested `missions/archive/<state>/<mission>` tree, and the guard scanned `missions/*` flat — treating `archive` as a mission directory, demanding a `mission.yaml` at its root, and refusing WT-GATE-01 after the merge had already landed, leaving the session unintegratable without manual relocation. Entries named `archive` now scan leaf by leaf: canonical leaves carrying a parseable `mission.yaml` relocate into the primary's archive at the matching nested target with per-leaf target-exists checks, non-conforming shapes refuse fail-closed as unreadable durable evidence, and archived missions are never state-judged — they are terminal by topology.

## [12.7.5] — Unreleased

### Added

- Validate-time governance-id collision visibility (F-0201): the `rfc.validate` branch-delta evaluation gains V-62 — governance ids (RFC/ADR/friction/queue) the branch carries that already exist in the shared ledger or on `develop` surface at validation time, one full integration cycle earlier than the FLOW-INT-19 duplicate-id refusal that used to be the first oracle. The duplicate-id scanning core is shared verbatim between the validate-time probe and the integrate-time backstop.
- Teardown-completion priority (F-0202): `flow.integrate` refuses a fresh integration fast with FLOW-INT-32 when a foreign branch is merged-but-uncleaned — the journal carries `integrate-teardown: pending` without a completed resolution and the physical remnants survive — naming the owed branch and the exact completion invocation. A run whose target is itself half-applied is completion work and never defers, so two outstanding completions cannot deadlock, and a debt whose branch no longer exists does not block the fleet. Teardown-completion retries no longer queue behind foreign fresh integrations (the observed lock-wait was 296486 ms).

### Fixed

- The FLOW-INT-21 refusal's RFC-0056 input-generation delta note now states explicitly that the drift is informational, not the refusal cause (F-0203). Any non-empty rebase rewrites headSha by construction, and the unframed note pattern-matched to "the rebase invalidated the evidence" — a fleet-level misdiagnosis that was filed as a topology-invalidation friction. Capture completeness binds committed report content, which a rebase does not rewrite; the remediation-lifecycle reference gains the capture-across-rebases doctrine, including the operational rule of report plus capture events in the same evidence commit.
- `correctness.gate` no longer classifies first-time `bindings.paths.invariantsFile` adoption as a CORR-GATE-02 weakening when the base contour carries no `dna`-sourced manifest entries (F-0204). The invariants file redirects no judgment authority — it is only the declaration universe for the base-anchored CORR-03 dna resolution — so the addition is strictly additive, needs no acceptance ceremony, and content waves can carry first-time binding adoption instead of splitting into an isolated micro-session. Where the CORR-03 flip risk is real — a base contour already carrying `dna` entries, or an unparseable base manifest — the addition stays a binding weakening, fail closed; the judgment-authority keys (`checkRun`, `oracleReviewsDir`, `rfcsDir`, `correctnessManifest`) keep the full CX-77/78 uniform strength.
- The cx31b/cx31c posix trust-boundary probes reclaim their tmp fixtures per attempt (F-0205): probe demand no longer peaks at ~7.7 GiB per file, so the pair fits the 8 GiB tmpfs of a loaded shared machine instead of failing fixture setup with ENOSPC.

## [12.7.4] — Unreleased

### Fixed

- `flow.push` no longer sends a refspec for a branch that does not exist locally. In a repository without a local `main` it sent `:refs/heads/main`, which deletes `main` on the remote; now only existing branches are pushed, and the dry run lists the same refs.

## [12.7.3] — Unreleased

### Fixed

- `env.probe` now declares its validator metadata (`contract: "forge"`, `rules: []`), so downstream validator-inventory generation can treat the probe as an explicitly rules-free environment probe instead of failing closed on undeclared validator surfaces. Probe behavior is unchanged.

## [12.7.2] — Unreleased

### Fixed

- `correctness.value.report` now declares `--write` in `mutatingFlags` (RFC-0101). The default report invocation remains read-only and executable on a read-only workpiece, while downstream mutation-cone scanners can classify the explicit baseline-writing flag honestly instead of treating the command as an undeclared mutation.
- The business command-topology catalog classifies the newly shipped RFC-0101/RFC-0105/RFC-0107 command surfaces (`correctness.value.report`, `flow.cost.report`, and `rfc.review.surface-hash`), closing the undeclared-command debt exposed by scoped verification.

## [12.7.1] — Unreleased

### Added

- Content-keyed review freshness (RFC-0107): the independent-review freshness contract now binds the reviewer's verdict to the canonical implementation-surface content hash of the reviewed tree rather than to commit topology. The hash enumerates `implementationSurface()` paths — git blob shas for ordinary files, sha256 of the shared certification projection for RFC documents — so bookkeeping commits, stamp ceremonies, rebases, regeneration folds, and the reviewed candidate landing in the integration base all leave freshness closed, while any semantic implementation-content edit still refuses, now naming the exact divergent paths by hash-diff across rebases where range scans cannot evaluate. Reports committed before this contract evaluate by the legacy sha-scan unchanged — each report is judged by exactly one oracle. New read-only command `rfc.review.surface-hash` prints the canonical hash of a tree spec; `rfc.review.dispatch` result surfaces carry the mechanically computed `candidateSurfaceHash` beside the receipt; `rfc.review.lint` recomputes the hash at the report's candidate and warns on pasted or stale values with the correct value in the fixHint (REVIEW-LINT-09). The `fo-review` skill documents the embedding as copy-exactly — never agent arithmetic.
- Committed-binding verdict before integration (RFC-0108): `rfc.review.lint --target RFC-NNNN` replays the gate's own binding evaluation against committed state at HEAD — never a reimplemented copy — so an agent learns whether the binding chain closes at the evidence commit, one full integration cycle earlier than the FLOW-INT-21 refusal that used to be the first oracle. Integration-time questions (integration-base ancestry, the rebased freshness variant) are honestly annotated under `notEvaluated`; for hash-carrying reports the content comparison at HEAD is already a local question and the mode evaluates it fully. The binding-missing fixHints in the evaluator and the FLOW-INT-21 fallback now name the exact verification invocation, and the `fo-review` skill gains the closing step: commit evidence, then prove the binding with the target-mode lint before integrating.

## [12.7.0] — Unreleased

### Added

- Oracle outcome capture in the correctness bundle (RFC-0100): every executed oracle record carries `outcome` (the bundle-facing projection of the runner's `failureClass` — one computation, documented mapping) and, exactly on non-pass records, a bounded 4 096-byte merged arrival-order `outputTail` with a truncation flag and the incremental sha256 of the complete stream — drained continuously, so a chatty oracle can never fill a pipe and deadlock the gate. Entries left uncovered carry `coveredReason`, the first matching cause in the gate's judgement order (the enum gains `origin-tier` and `no-proof` for high/formal tiers); weakening records for frozen-file, policy-file, and oracle-removed kinds carry `verifierTrailer`. Capture is evidence output, never a verdict input — the verdict surface is byte-identical with and without it, test-pinned.
- `correctness.value.report` (RFC-0101): observational value measurement over the cwd product's correctness substrate — gate bundles ordered by filename-embedded run time, the integration journal, git history, and the product's own friction records — with a closed metric catalog and per-metric fidelity labels. The normative episode algorithm classifies every oracle-failure episode as `genuine-catch | oracle-repair | environmental-or-flake | confounded | unresolved` from three-dot symmetric differences over consecutive bundle heads. Read-only by construction; `--write` refuses an existing path (committed baselines are evidence); `--compare` refuses cross-version recomputation. Observational only — no significance statistics, no causal claims, no per-agent scoreboards.
- Shadow enforcement verdicts in the correctness gate (RFC-0102): in `mode: warn` the gate additionally computes what enforce mode would have refused over the identical judgement inputs — a pure re-severitying computed in the same pass as the warn downgrade, so the shadow and the downgrade cannot drift. The bundle and result carry `shadowEnforce` exactly when the mode is warn; `scope: "static"` labels the oracle-free passes whose shadow covers only the static-derivable subset. `flow.integrate` prints one explicit counterfactual line when the shadow refuses; the dry-run's `correctness-static` section carries the static shadow. Parity against real enforce verdicts is test-pinned, including the RFC-0094 dedupe shapes with divergent per-entry judgements.
- Enforcement graduation doctrine (RFC-0103): the three-posture ladder (`exempt | graduated-warn | enforce`) with the four graduation preconditions G-1..G-4 — shadow health (≤ 10 % shadow-refusal over a cadence-relative window, an explicit policy parameter), no open episodes, coverage honesty, and a recorded `forge/correctness-posture-decision@1` — plus the rollback rule and the adoption-honesty rules (crystallization-first, execute-or-exempt, sizing) in the manifest reference.

## [12.6.0] — Unreleased

### Fixed

- `flow.integrate` judges the branch, not develop's own moves, before its rebase (RFC-0099; control-plane frictions F-0127 and F-0166). The pre-rebase review-evidence path delta is now three-dot (`merge-base(develop, HEAD)..HEAD`), so RFC files that only develop accepted or stamped after the fork are never required to carry branch review evidence nor judged terminal-mutated by the branch; post-rebase verdicts are unchanged because the merge-base then equals the base. A `friction.validate` refusal on a registry the branch never touched, which develop changed since the fork, is deferred to the rebased candidate: the dry-run warns FLOW-INT-14 predictively, and the real run re-runs `friction.validate` after the rebase and refuses there only if the violation survives. Review-evidence refusals that remain while develop moved carry `data.preRebase` and name the rebase escape, and degrade to a warning only when develop's own delta adds or changes canonical review reports that together name every refused RFC or ADR id. The real run's merge refusal now carries the same drop-the-merge fixHint as the dry-run.

### Added

- `flow.integrate --dry-run` evaluates a `merge-topology` gate before the approval and review gates, reporting the same FLOW-INT-21 merge refusal the real run applies, with a fixHint to drop the merge and let `flow.integrate` rebase by itself. `terminalViolationFixHint` never recommends `git revert` for a merge commit: a FLOW-INT-22 violation carried by a merge's first-parent diff names the merge and gives the same escape.

## [12.5.1] — Unreleased

### Fixed

- Lint-clean the RFC-0095 prime-integration handler. The extracted package's lint gate rejected the 12.5.0 mirror extraction with a `prefer-const` error on `developMoved` in `os/flow/handlers/flow-integrate.ts`, which skipped the publish job and would have blocked npm publication of 12.5.0 had it not already been published locally; runtime behavior is unchanged (`let` to `const` on a never-reassigned binding). This is the third instance of the failure mode recorded in 12.3.1 — the extraction verification contour does not run eslint, and the monorepo's own verification paths (scoped verification, full vitest suite, cut-time extract verification) do not either, so lint defects in probe or product code remain invisible until the public mirror's CI. The removal of the unreachable `publish.yml` workflow from the private monorepo is also included: publication is sanctioned only through the extraction mirror whose generated `ci.yml` publish job authenticates against the mirror repository's secret, and the wrong-repo twin already misled one release session into an unauthenticatable dispatch.

## [12.5.0] — Unreleased

### Added

- `flow.integrate --dry-run --prime` (RFC-0095): a branch already up to date with develop and clean can now pre-pay the reusable integration phases outside the lock window. The primed dry-run computes the same frozen verdict tuple the real run will compute — executing the review-evidence, repository, and correctness phases with real-run code, oracles included — and persists pass verdicts through the same `writePhaseVerdict` channel the real run uses, so a subsequent integration reuses them through the existing RFC-0083 lookup unchanged. Priming is precondition-gated and fail-closed: merge topology, a develop tip moving during priming, freeze-visible disposable dirt (including git-invisible dirt hidden behind self-ignoring `.gitignore` rules), correctness refusal, or any persistence failure each skips priming with a named reason rather than persisting a verdict the real run could not reuse, and the report never claims `primed` for verdicts that were not persisted. Per-phase durations are recorded so the saved lock-window time is visible in the prime report.

### Changed

- Review-evidence commit-history reads are batched (RFC-0096): the scan's per-commit object reads collapse into one batched consult per scan instead of 2N+2 spawned processes, framed by sha-set membership and count validation (forgery can only add entries, so content-byte scanning is unnecessary), with merge and root commits routed by the authoritative `%P` parent list. The batched transport reproduces the legacy per-spec envelope exactly — typed batch-envelope parsing caps oversize blobs at the same boundary per-spec `git show` imposed and reads non-blob objects per-spec — so no verdict can invert depending on which transport served the read. Any framing anomaly falls back scan-wide to the verbatim pre-change algorithm.

## [12.4.0] — Unreleased

### Added

- Make correctness-gate cost proportional to distinct oracle and requirement-origin work (RFC-0094). Repeated references to the same ingestion-canonical oracle file share one attested execution with explicit `reusedFrom` provenance; per-run git history walks and RFC implementation-range resolution are memoised; and bundle cost telemetry now distinguishes oracle references, actual oracle runs, and git-read operation classes. The optimization is acceptance-probed against independent verdict-parity fixtures, including memoisation-heavy multi-RFC requirement-origin shapes.

### Fixed

- Anchor managed-product outbound push remotes in the root-owned business roster rather than a single fleet-wide `push.expectedRemote` fallback. In multi-product business topology, the exact physical repository root now selects that product's roster remote, while the root-wide value remains only a fallback for legacy/control-plane topology. This closes the structural FLOW-PUSH-14 mismatch in which one fleet-wide remote could never match every managed product.
- Harden correctness-gate oracle path identity at ingestion. Interior empty and dot segments collapse only where both sides are ordinary path segments; leading absolute, trailing-slash, terminal-dot, literal backslash, whitespace, and `..` spellings remain byte-distinct or fail closed instead of being silently repaired. The oracle dedupe key is the exact ingestion-canonical file string, preventing distinct POSIX files from sharing one verdict-bearing run, and leading `./` compatibility is preserved where git's cwd-relative resolution is verdict-significant.

## [12.3.1] — Unreleased

### Fixed

- Lint-clean the RFC-0097/0092 probe files. The extracted package's lint gate rejected the 12.3.0 mirror extraction with five `no-unused-vars` errors across the three probe files added in this wave, which blocked npm publication of 12.3.0 after the source and export refs had landed; probe behavior is unchanged. This is the second instance of the same failure mode as 12.2.0 — the extraction verification contour does not run eslint — so the gap is now recorded as a friction entry.

## [12.3.0] — Unreleased

### Added

- `rfc.review.lint` (RFC-0092): lint one drafted fo-review report before it is committed, through the integrate gate's own predicates — canonical path and filename, persisted-contract frontmatter, forge/review-findings@2 entries and verdict arithmetic, capture completeness over the joint-commit substrate, candidate shape and freshness, newest-review ordering prediction and dispatch receipt binding (REVIEW-LINT-01..08). The integration gate refuses malformed review evidence only after it is committed and immutable, costing a full re-review cycle per contract error; the lint surfaces the same judgment while the draft can still be fixed in place, exits 1 with one finding per violation, keeps `--json` stdout machine-clean, and declares `notEvaluated` honesty surfaces (ordering tie-breaks, vacuous empty-range freshness, failed git probes) instead of reporting unproven surfaces as passed. The `fo-review` skill lints the draft at its canonical path before capture and commits only a passing report jointly with its capture events.
- Integration phase-timing coverage (RFC-0097): every second of `flow.integrate` now lands in a named phase — `startup` anchored at entry, signpost segments (`resolve`, `dirty-consult`) attributing the straight-line consultations between measured phases, per-validator `preflight:<validator>` sub-phases, and a `recording` phase for lifecycle bookkeeping. Lock acquisition carries `lock-wait` attribution with `waitedFor`/`budgetMs`/`endedBy`; foreign-operation waits in preflight accumulate across re-consults with `endedBy ∈ {cleared, budget, refused}` and the FLOW-INT-03 refusal naming the waited duration. Signpost segments suspend inside nested measurements so nothing is double-counted. The integrate/integrate-refusal journal events and gate-run records carry `phaseTimings` plus `unattributedMs` — including the throw path — and the pretty output prints the timing breakdown on success and refusal alike, so the minutes that used to vanish between phases are now visible by name.

### Fixed

- Verifier-spawn honesty in the correctness gate (RFC-0093): the spawn no longer kills silently — SIGTERM with a five-second grace before SIGKILL, directed at the process rather than a group that could never reach the detached oracles. The gate budget is read from the session's committed `forge.yaml` through the same channel the gate itself is judged by: a declared `correctness.gateTimeoutMs` within bounds wins, otherwise the budget derives as `max(600000, oracleTimeoutMs + 120000)`, ending the contradiction of a 300-second oracle under a 120-second gate. Timeouts now refuse as `failureClass: timeout` with budget, elapsed time, load average and the in-flight oracle named; external kills refuse as `failureClass: killed` with the signal; "could not start" is reserved for genuine spawn failures. The gate writes progress lines before each oracle and on SIGTERM kills the in-flight oracle process groups, removes the run root and exits 143 — no orphaned vitest processes. A session that changes only `gateTimeoutMs` no longer counts as correctness weakening, and an invalid value refuses on the committed side.

## [12.2.1] — Unreleased

### Fixed

- Remove an unused `.gitignore` path binding from memory-layer health reporting. The extracted package's lint gate correctly rejected the binding, which blocked npm publication of 12.2.0 after the source and export refs had landed; the health probe behavior is unchanged.

## [12.2.0] — Unreleased

### Added

- Add live friction capture and boundary-harvest machinery (RFC-0091): `friction.jot` validates and appends ephemeral pain notes to repository-local `.agents/jots/<writer>.ndjson`; `friction.harvest.receipt` records exactly one structured triage receipt per boundary harvest; `friction.harvest.status` projects RFC-0050/0051 command-boundary telemetry and journal evidence into `covered` / `gaps` / `no-activity` coverage without exporting narrative content.
- Add the `fo-harvest` boundary-harvest skill and rename the pre-existing portable-pattern harvest to `fo-port-harvest`; generated behavioral guidance now carries the two-line live-capture trigger, while `fo-session-retro` verifies measured harvest coverage and delegates catch-up triage instead of reconstructing friction content at session end.
- Classify `.agents/jots/` as durable evidence for worktree teardown carry-over and scaffold a separate marker-delimited `forge-agent-jots` ignore block, with doctor reporting effective journal privacy coverage.

### Fixed

- `forge upgrade` and `forge init` now sync every supporting file of a forge or plugin skill — reference docs such as `fo-idea-audit/AUDIT-AXES.md` and `fo-idea-create-rfc/acceptance-criteria-standard.md`, and nested `reference/` and `templates/` trees — verbatim into `.agents/skills/<skill>/`, and list them in the `.forge-managed` manifest so the RFC-1154 prune still works. Before, only `SKILL.md` and the frontmatter `knowledge:` files were synced, so every other file stayed as first installed. The knowledge layer is untouched: `knowledge:` entries (files and `dir/` shard folders) keep their append-only merge, and files that start with a `<!-- knowledge-layer:` header (such as `*.archive.md` from compaction) are never overwritten. Files a consumer added to a skill dir are kept.

## [12.1.0] — Unreleased

### Added

- `rfc.validate` judges the branch delta against `develop` (or `--base <ref>`; RFC-0088): **V-59** reports evidence named by a terminal RFC that the branch removes (judged from the merge-base), naming the RFC, the criterion, the path and the removing commit; **V-60** reports the terminal-RFC verdicts FLOW-INT-22 will refuse, with the fix. Both run over the whole corpus, also under `--id`; `--no-delta` and `--delta-evidence-only` scope them, and an unresolved base reports info `delta-not-evaluated`.
- `replaces:` lets an accepted amending RFC retire a criterion of a terminal RFC (**V-61** checks integrity); the replaced probe reports verdict `replaced` in `rfc.acceptance.run` and `rfc.verification.emit` instead of running.
- `correctness.gate --static` (RFC-0090): manifest validation, policy and the weakening diff without running any oracle or writing a bundle; reports `static: true` and `oracles: notEvaluated`.
- `flow.integrate --dry-run` evaluates two new predictive gates (RFC-0090): `content-validation` runs the real preflight's validators (manifest, `rfc.validate` over changed RFCs and evidence dependents, frictions) and refuses with the real run's rule, message and fixHint; `correctness-static` runs `correctness.gate --static` against the develop tip and predicts CORR-03. An authority forge without `--static` reports `notEvaluated`, never pass.
- `flow.publication.retry --tag <tag>` republishes a pushed-but-unpublished tag under the journal-derived pending gate and appends the publish journal record (F-0064).

### Changed

- CORR-03 admits an RFC that exists only on the integrating branch when it is accepted or implemented at HEAD, lives under the base `rfcsDir` and a closable independent review names it (RFC-0089); RFCs of the base are still never resolved at HEAD. The gate output lists `admittedBranchRfcs`.
- A verified `git revert` (exact binary inverse, net delta of the touched terminal RFC lifecycle-only from the fork point) clears a FLOW-INT-22 violation as non-blocking `terminal-reverted`; release-level and digest trailer readers skip the cleared commits (RFC-0088).
- The FLOW-INT-22 fixHint names the offending commit and the remedy that actually clears it, instead of "restore the terminal RFC artifact" (RFC-0088).
- The integration preflight validates every RFC whose evidence names a file or directory the branch deletes, not only RFCs whose files changed, and refuses FLOW-INT-13 naming the deleted path; an unreadable branch delta refuses instead of validating nothing, and an authority without `--delta-evidence-only` is named as version skew (RFC-0088).

### Fixed

- `flow.cut` refuses inter-dependent multi-line cuts at preflight (FLOW-CUT-19, F-0067) and gates core cuts on plugin range admission (FLOW-CUT-20, F-0065).

## [12.0.1] — Unreleased

### Fixed

- Restore tracked carry-over sources to HEAD after merging them into the primary: `mergeCountersJournal` and the memory sweep drop worktree sources after carrying their bytes over, but when the source is tracked at the worktree HEAD the deletion itself scans as a modification and `git worktree remove` refuses — each retry wrote fresh verdict lines the next merge deleted again, reproducing the refusal indefinitely (F-0064 class, FLOW-INT-04 self-reference loop).
- `flow.integrate` no longer deadlocks when tearing down task-owned worktrees: the `.forge/task/` payload is archived before the first ignored-path safety scan rather than only before the teardown hook. The plugin-hidden payload (the self-ignoring `.gitignore` written by `system.task.dispatch`) scans as ignored data, and without an existing archive the task exclusion could never apply, so cleanup blocked on the very evidence the same run is contracted to preserve. Archival is byte-exact and idempotent, genuine archive conflicts refuse at the same point as before, and post-hook re-verification still guards payload mutation after archival.

## [12.0.0] — Unreleased

_Severity-aware review closure and a deterministic remediation lifecycle: serious findings remain synchronous, evidence-backed observations become captured backlog truth, and final implementation closure requires an independent `pass` under `forge/review-findings@2`._

### Added

- Add the four-command remediation lifecycle surface (RFC-0087): `remediation.capture` ingests schema-valid v2 review findings into immutable per-repository event records, `remediation.briefing` derives deterministic root-cause proposals and measurement projections, `remediation.select` records digest-bound operator authority, and `remediation.close` records evidence-bound closure or reopening. Canonical lifecycle facts live as byte-stable `forge/remediation-event@1` files under `docs/remediation/events/`; derived briefings and fleet projections bind their exact input artifacts rather than becoming a second ledger.
- Add the cooperative remediation execution boundary: repository-scoped heartbeat leases, digest-invalidating proposal refreshes, medium/high-risk approved-plan blast radii, machine-targeted validation artifacts, exact proof tokens, finally-path lease release, retry-safe terminal-event idempotency, and read-only control-plane fleet projection.
- Add `forge/review-findings@2` operational findings: durable `findingId` identity, explicit deferred-observation semantics, attributable disputed/waived dispositions, verdict arithmetic in which warning reviews are non-final and only zero-open `pass` evidence closes implementation.
- Extend implementation-closing review gates across RFC stamping, implementation-bearing ADR stamping, and integration preflight: newest evidence must be independent, schema-v2, capture-complete, contract-valid, candidate/freshness bound, and mode-truthfully dispatched. Canonical `X-ADR` trailers are first-class ADR implementation provenance, and multi-file remediation closure must prove review coverage of the actual committed implementation diff.
- Add the integration-refusal research note, citation metadata, and documentation links for the published retrospective baseline “What Happens After an Integration Refusal?”.

### Changed

- `fo-fix` now has a fixed severity contract: the default worklist is `critical + warning`; only an explicit operator `fix all` invocation expands it to every recorded open or deferred finding. Pure taste and notes do not become remediation work items.
- Review closure is forward-only: pre-v2/prose findings remain historical evidence but cannot feed operational remediation or close new implementation work.
- `fo-remediate` is the sole agent execution lane for selected remediation proposals; operators alone invoke `remediation.select`, while agents consume the digest-bound selection and close through deterministic commands rather than hand-editing canonical events.

### Fixed

- Correct the spec-ingest next-step reference so its emitted guidance names the intended follow-up surface.
- Close review-lifecycle edge cases found during twelve independent review rounds, including exact close reruns after lease-release failure, stale-lock and redeferral invalidation, fleet event ordering, shared persisted-report validation, non-hex fixed-point review ranges, and host-independent TypeScript availability detection in `codebase.measure`.

### Scope

- This is a major governance/process contract release. It does not backfill prose review reports, create a central canonical cross-product remediation ledger, automatically execute deferred observations, or weaken the independent-review requirement.
- Deferred observations remain backlog truth requiring explicit operator selection; low-risk selection does not authorize contract, trust-boundary, or high-risk architectural mutation.
- The research artifact is a descriptive baseline for a historical deployment, not validation evidence for the current implementation.

## [11.7.5] — 2026-12-20

_Trust-boundary security hardening: the evidence verifier's gitdir overlay now binds every minted consult file to one capture byte generation, and forge-owned operational evidence no longer exhausts the overlay's availability budget._

### Fixed

- Close the verifier trust-boundary availability failure in forge-owned evidence (RFC-0085). Files beneath `.git/forge` remain enumerated, watched, and shape-judged, while consultable ref-shaped content still refuses; the overlay mints only a policy-equivalent leading 256-byte projection rather than copying multi-megabyte evidence payloads whole. Capture-pin and mint eligibility are aligned exactly for never-minted lock-bookkeeping noise and evidence trees named `worktrees`, so ordinary lifecycle, journal, gate-report, and telemetry growth can no longer consume the 128 MiB overlay budget and freeze governance commands; durable evidence itself is retained.
- Close timestamp-invisible evidence-substitution channels in every non-forge minted consult file (RFC-0086). Capture records the whole-content size and SHA-256 plus a bounded classification head in one fused byte generation for every overlay-mintable file, independent of file size or enumeration order; mint re-reads and re-hashes the bytes it is about to serve and fails closed on a missing or mismatched pin. Authority indirection bytes (`HEAD`, `commondir`, `gitdir`, `.git`) are consumed from that same captured generation. The reproduced large-file and pin-budget-exhaustion mmap-flip attacks therefore refuse instead of resolving attacker-chosen object ids.
- Bind verdict-bearing git evidence to byte-exact authority geometry (RFC-0086): exact full-target HEAD symref witnesses bracket the loose-ref pin sweep; loose ref chains, object-id width, foreign-worktree `refs/**`, packed refs, encoding, reftable, non-UTF8, shallow-state, and output-transformation surfaces are either positively modeled byte-for-byte or fail closed. Trusted output no longer rewrites private fd/overlay substrings wherever attacker-controlled data can contain them; strict structural protocols correct only verifier-owned positions, and uncertain geometry forms refuse before the child spawns.
- Encode the verdict-bearing consult-name invariant mechanically (RFC-0086): judged child consults address authority-owned names (`HEAD`, `refs/**`, `config`, `packed-refs`, `commondir`/`gitdir`) rather than payload-arbitrary or authored-oid positions such as `lost-found/**`.

### Scope

- This is a fail-closed security and availability tightening of the judged evidence boundary, not a command or programmatic API addition. Honest stable repositories keep trusted consults available; concurrent mutation or unproven bytes now refuse rather than serve stale or substituted evidence.
- Shallow checkouts and trusted-evidence forms outside the positively modeled git 2.53 output grammar — including mixed geometry/revision `rev-parse`, columnar `worktree list`, path-converting `config`, reftable storage, and output-bearing byte sequences that cannot round-trip as UTF-8 — are outside the supported trusted-evidence contour and refuse explicitly. Ordinary untrusted git execution is unchanged.
- The Linux write-channel audit remains defense-in-depth, not a proof against a same-uid process that hides an already armed write channel by making itself nondumpable; that architectural residual is documented in the trust-boundary reference. Frozen configuration judgment likewise covers the explicit judged byte channel, not every startup read a git child may perform.
- The payload-arbitrary `lost-found` provenance residual documented in RFC-0085 remains outside this release's semantic change; the release adds the mechanical invariant that verdict-bearing consults never resolve through those positions.

## [11.7.4] — 2026-12-18

### Fixed

- Acceptance test probes now spawn the measured workspace's own Vitest instead of the forge-pinned runner (F-0507). `resolveVitestEntry` resolved the runner through the forge package's own install tree, so every probe ran the pinned Vitest major against package-local configs — and because a runner's forks worker resolves test-environment packages (happy-dom and friends) relative to its own install tree rather than the project root, any measured package whose environment chain exists only in its own `node_modules` failed every config-contoured probe with a runner startup error although the same files pass green under the workspace Vitest in the identical spawn shape. Resolution now walks the probe contour's `node_modules` chain exactly like an in-package spawn and falls back to forge-self only when the contour carries no Vitest at all.

### Added

- Correctness audit surface: forge-native local schema discovery — schema-bearing artifacts declare their schema locally and the auditors discover them without a central registry, with the discovery contract documented in the correctness reference.

## [11.7.3] — 2026-12-17

### Fixed

- Carry non-mission durable evidence over into the primary checkout instead of stranding it at integrate teardown (F-0495/F-0065 class). Consumer/plugin-declared durableEvidence roots (CAS release artifacts, axiom dataset evidence, verify queues) previously blocked worktree cleanup with FLOW-INT-04 after the merge had already landed, with no sanctioned preservation path. The generic carry-over copies files absence-checked with verify-by-digest — a byte-identical primary counterpart is already a preservation proof, a divergent one is an evidence conflict that refuses fail-closed before anything is removed — line-merges `.jsonl` journals, drops sources only after their bytes are proven in the primary, and surfaces the swept paths in the teardown report, the refusal diagnostic, and the flow journal. The `teardown-safety` dry-run prediction sharpens with the same contract: durable-evidence paths predict automatic carry-over instead of a false refusal warning, and predicted refusers are exactly the protected paths outside the durable class.

## [11.7.2] — 2026-12-17

### Fixed

- Carve forge lock-bookkeeping artifacts (`*.lock.heartbeat.*`, `*.lock.released.*`, `*.lock.break*`, `*.lock.tomb.*`) out of the evidence surface across capture, reprove, watch-pin, and event-collection layers. The machine-local liveness noise the verifier itself writes can no longer self-poison judged evidence consults into EVIDENCE-REFUSED flux, so integrations no longer need `FORGE_EVIDENCE_*` budget escalation on lock-active repositories (F-0479 class, werkstatt 2026-12-17 incident).
- Report the `teardown-safety` integration preflight gate honestly in `flow.integrate --dry-run`: the read-only ignored-path scan now predicts the FLOW-INT-04 cleanup classification with per-class paths and remedies instead of a flat notEvaluated, warn-level gate verdicts reach the dry-run diagnostics, and a present `missions/*/workpiece` warns that pnpm-backed preflight validators will rewrite the tracked `pnpm-lock.yaml` so the rebase refuses FLOW-INT-02 on the run's own dirt (F-0054/F-0494 classes).

## [11.7.1] — 2026-12-16

### Fixed

- Remove two dead lint-only surfaces in the flow integration implementation and lock-wait test so the exported standalone package passes its CI lint gate before npm publication. The `11.7.0` source tag was pushed but its export CI stopped before publication; npm consumers should use this patch release instead.

## [11.7.0] — 2026-12-16

### Added

- Persist integration phase timings in durable gate-run records and reuse passing verdicts only for exact frozen inputs across integration retries (RFC-0083).
- Make worktree teardown a reported part of the flow success contract, including visible resident-process handling (RFC-0034).
- Classify gitignored durable state, disposable install artifacts, and machine-local paths at every worktree-removal call site with actionable integrate refusals (RFC-0035, RFC-0036, RFC-0082).
- Move independent-review enforcement into session close and narrow implementation classification; add predictive, evidence-aware integration dry-run verdicts (RFC-0081, RFC-0056).
- Establish explicit session close lifecycle states and governed `flow.close --prepare` / `flow.close --apply` orchestration (RFC-0054, RFC-0055).

### Fixed

- Narrow resident teardown result typing so strict package typecheck covers the POSIX lifecycle test surface.

## [11.6.1] — 2026-12-15

### Fixed

- Single-read evidence channels now absorb transient surface flux the way the verifier surface note prescribes (RFC-1616). Forge's own operational writes — integration-lock heartbeats, evidence-consult lock bookkeeping, journal artifacts — live inside the watched `<gitdir>/forge/` surface by design (CX-r26-B), and a bookkeeping tick landing inside an armed read window or the preflight re-enumeration loop degraded the read permanently: `flow.integrate` refused with `FLOW-INT-26` at a nondeterministic commit position on every integration of a long session delta, or crashed on preflight-class `EVIDENCE-REFUSED` consults. `createOriginGit` reads (`run`/`runExit`/`showMany`) now retry degradation paths within a bounded budget — completed spawns stay answers and never re-read — and the `gitEvidence` ride-out key widens from the mid-window messages to the transient-by-construction preflight refusal classes. Completed judgments (hostile config content, object re-hash mismatches) keep refusing fast, sustained churn still refuses once the budget is spent, and attestation consults do not ride out (CX-r32-A) — a retried single read answers only current state, never a forged one.

### Scope

- POSIX behavior is the release target of the fix above; no platform-support rows change. Sustained noise denser than the flux budget remains an honestly unverifiable window by design, and cold preflight cost in very large repositories is unchanged — noise intervals on the order of the integration-lock heartbeat (30s) are absorbed with margin, which is the production class this fix targets.

## [11.6.0] — 2026-12-15

### Added

- Native-Windows verifier research and certification machinery (RFC-0075/RFC-0079): a behavioral NTFS probe suite, threat-model matrix, filesystem-admission attestation, byte-content re-proof, structural rename-lock, adversarial matrix, performance harness, and machine-readable certification evidence workflows. The implementation history is preserved for the dedicated certification train.

### Fixed

- Evidence consult-lock break elections now collect replaced contenders correctly on retry, Windows certification workflow evidence is bound to observable assertions, the packed smoke artifact installs its dependency closure, empty pre-initialized consumers are retargeted to `main`, and Windows child launch publishes both shell and `cmd` forge shims.
- Windows taxonomy, scoped verification, lock-heartbeat, path, null-device, npm-bin, symlink, and harness assumptions were hardened across the authoring and consumer test contours.
- Windows watch-event classification, volume-key normalization, and path-form held evidence were corrected in the preserved RFC-0079 certification train.

### Changed

- Expensive Windows verifier research and certification workflows no longer run automatically on every `develop` push; they remain available through deliberate `workflow_dispatch` evidence collection on a dedicated certification branch.
- The release train remains fail-closed for uncertified native-Windows verdict-bearing surfaces. Post-certification end-to-end lifts of `correctness.gate` and base-authority construction are preserved on `wip/rfc-0079-windows-verifier`, but are not activated or claimed in this release.

### Scope

- This release does **not** certify new native-Windows governed-flow, correctness-gate, base-authority, freeze, integration-review, archive, or session evidence families. RFC-0079 remains unstamped pending a post-lift windows-2022 certification run, and the platform-support inventory intentionally continues to show only previously evidenced support rows.
- POSIX behavior is the release target of the fixes above. Native Windows verifier progress is included as research/certification infrastructure and fail-closed hardening, not as a new operator-facing support claim.

## [11.5.0] — 2026-12-14

### Added

- Risk-laned self-host-aware session mode for authoring repositories (RFC-0076): authoring lane contracts are explicit, session topology is projected, ordinary integration verdicts bind to an immutable base-authority cache, and cache entries can be inspected and collected. Ordinary open/integration evidence now shares judged base-tip reads and stays proportional to the session surface, with measured cost budgets pinned by tests.
- Tiered native-Windows support (RFC-0072 through RFC-0074): the standalone consumer surface gains a portable platform execution seam with shell resolution, routing, line-ending hygiene, environment probing and consent setup, portable chmod/link primitives, and a Windows consumer smoke workflow. Windows-authoring enablement adds a POSIX/Windows test taxonomy, scoped platform reporting, native authoring CI, portable fixtures, and recorded certification evidence for the evidenced Tier-U families.
- Trusted runtime-closure access for plugins (RFC-0059): plugin manifests may declare `runtimeClosure: read`, after which the SDK exposes a read-only filesystem port rooted at the `node_modules` closure that supplied the plugin. In managed products this is the business authority closure rather than the product checkout, allowing centrally installed plugins to evidence-bind their own pinned runtime bytes without copying runtime dependencies into the product or making the authority closure writable.

### Fixed

- Windows and cross-platform correctness hardening across the consumer and authoring surfaces: plugin peer ranges with disjunctive clauses are admitted on bootstrap, self-referential lifecycle bindings are refused, lifecycle shell execution routes through the platform seam, plugin and git-directory resolution is platform-portable, candidate trees materialize without shelling out to `tar`, topology reads that are only advisory on win32 stay advisory and byte-exact, and generated agent guidance remains available there.
- Windows smoke and verifier evidence now fail honestly at their certified boundaries: correctness gates refuse at the Windows entry point, adoption reports remain explicitly unavailable where the evidence semantics are POSIX-only, consumer validation is configured in the smoke workflow, the self-host harness is installed in Windows authoring CI, and non-portable timing, path, npm-bin, symlink, null-device, lock-heartbeat and harness assumptions were removed from tests.
- Release-scoped test selection no longer includes deleted scoped tests, and portable process-spawn allowlist coverage, flow guard fixtures, work evidence fixtures and decision-lock behavior now match the platform they run on.
- Governed release automation remains operable under authoring-session lane enforcement: a fresh `flow.cut` branch is treated as a pinned machine-generated automation subject rather than an authoring-session delta, the integration freezes and verifies the exact release commit, and any hand-mutated release branch refuses instead of bypassing authority-transition review.

### Scope

- Native-Windows support remains tiered and evidence-bound: only the families explicitly certified in the platform-support evidence are claimed. POSIX-only governed-flow, freeze, integration-review and archive/session evidence semantics still refuse or report unavailable rather than fabricating support. The runtime-closure port is read-only evidence access to trusted runtime assets; product workspaces remain the writable artifact surface.

## [11.4.3] — 2026-12-13

### Fixed

- Command declarations of Forge's own commands now pass the declaration hygiene that hosting kernels apply to the artifact (RFC-0078). `rfc.work.verify` names its evidence writes under `.git/forge/work-evidence/**` instead of declaring a mutating command with no writes. `rfc.work.complete` and `rfc.review.dispatch` declare `generates: []`, and the `forge.ci.validate` validator declares its contract and rules. A declaration-hygiene test over the whole command list guards against new defects, and its shrink-only debt list names the remaining pre-existing exceptions.
- Page acceptance probes run their `outcomeBuild` and `outcomeServe` children on the governing forge (RFC-0078). The outcome session writes a temporary `forge` launcher that forwards to the CLI resolved in the RFC-0077 order, sets `FORGE_BIN` to it, and puts it first on `PATH`. A binding or a child that calls `forge` therefore no longer falls through to a stale global install that cannot load the control plane's plugins. The launcher is removed when the session ends.

### Scope

- This release does not change how probes select a build target. Mission or site selection stays with the product's `outcomeBuild` binding.

## [11.4.2] — 2026-12-13

### Added

- `forge ci.validate` provides the first managed-product external verifier runner. It executes explicitly selected plugin validators through an npm closure provisioned outside the product checkout, loads only npm plugin entries declared in that closure's dependency manifest, refuses project-local plugin entries in verifier mode, and admits only commands declared as non-mutating offline validators. The result is branch-protection evidence only: the runner performs no policy attestation, lifecycle decision, signing, integration, or push authority.
- The managed-product verifier CI reference documents the public-npm workflow shape, including exact-version closure provisioning and the boundary between verifier evidence and control-plane authority.

### Fixed

- Managed-product scaffolding no longer emits the standalone authority shape it deliberately cannot execute: generated trust-boundary/policy workflows are omitted, contradictory generated CI is not retained, `NEXT_STEPS.md` describes managed-product entry through the business control plane instead of product-local bootstrap or `flow.install`, and generated documentation instructions no longer invoke a dangling product-local `pnpm exec forge`.
- Plugin resolution now supports an explicit verifier-closure resolution root without weakening normal business-authority discovery; the default resolution path is unchanged.

### Scope

- This release establishes the verifier primitive and scaffold correction. It does not by itself migrate existing managed-product workflows, publish a product-specific verifier workflow, or make CI output a governance attestation; those remain deliberate rollout and control-plane operations.

## [11.4.1] — 2026-12-13

### Fixed

- Removed three never-used imports carried by W01-era files (`os/rfc/handlers/work-verify.ts`, `src/work-step.test.ts`, `os/program/handlers/complete-work-evidence.posix.test.ts`). Neither the vitest suite nor pre-tag extraction verification runs eslint, so the dead imports reached the public mirror of 11.4.0, where the mirror CI lint gate correctly failed closed and skipped the npm publish — 11.4.0 never reached npm and this patch is the first published 11.4.x.

## [11.4.0] — 2026-12-13

### Added

- Targeted RFC work verification (the forge-agent-work packet): RFC work packets carry typed work units — outcome, permitted change scope, proof oracle and decision authority — projected through a work view that a fresh process can resume without chat reconstruction. The new commands `rfc.work.verify` and `rfc.work.complete` execute a unit's oracle inside the materialized candidate tree, bind witness artifacts to the exact lease boundary and candidate bytes, and complete evidence-backed units through a compare-and-publish critical section serialized over the common git dir. Byte-identical completion retries finish an interrupted advance without a second logical completion, review state is projected as missing, stale, finding or passing evidence, and the terminal disposition projects onto the done state.
- The first domain oracle is executable end to end: the Astro stable-key oracle runs in two passes against the public `astro.modernize.scan` implementation inside the candidate tree, binds evidence to the exact subject and preserves verifier failure diagnostics. The implementation skill's stamp step now sits behind independent-review evidence — premature stamping is refused — and the post-completion work subject is pinned to the verified implementation head retained in the program manifest, so steward, review and stamp commits no longer invalidate the proof subject. Schema-valid packet completion reports and completion-only manifest advances are admitted as process evidence on the implementation surface, and the end-to-end demonstration drives verification failure, repair, idempotent re-verification, evidence-backed completion, independent review, native stamping, restart reconstruction and durable trajectory attribution through the normal command registry against a disposable consumer.
- Per-unit trajectory attribution: helped and hurt weighting is restricted to units with a verified recall, action and evidence tuple, while recall-level rows are preserved as exposure history; journals rebuild under index version 2 with the same no-guessing rule so upgraded journals converge. Legacy pre-packet completion evidence reads without crashing or guessing — proof bindings resolve through one shared fallback (the explicit proof block when present, namespaced legacy validation labels otherwise, unknown labels refusing before any evidence lookup), and digest-less completion rows are classified as legacy-unverified rather than unreadable.
- Spec-driven product development frame (RFC-0064 through RFC-0068): the frame reference `docs/reference/spec-driven-frame.md` fixes the vocabulary, the authority rule (the spec is the authority, the prototype is a sensing organ), the light/standard/program lanes with calibration-pending thresholds, the artifact classes and the negative requirements, enforced by a vocabulary conformance test. `fo-explore` is generalized into the divergent-convergent exploration cycle — machine-readable rubrics before variants under the closed `forge/exploration-rubrics@1` schema, no premature collapse, operator-only collapse authority. Spec validation admits the post-ingest mutable frame zones `mockups/` and `evidence/`, and `fo-spec-ingest` carries the amplification phase. The sensing-prototype phase validates `forge/proto-report@1` reports and rejects orphan evidence naming seams absent from the spec's frame block. The unified objection ritual harnesses an executor's clean-context first read as a structured objection pass at artifact handoffs.
- Scoped verification helper for direct-mode development (`scripts/verify-scoped.mjs`): impact-aware test selection scans reverse imports and distinctive content references across test files, so central shared modules mechanically select their dependent trust-boundary contours. The forge-as-upstream direct-mode exception and the dependent-contour requirement for shared modules are codified in the package agent guide.
- RFC validation codifies the open-option problem structure in the template and the validation rules.

### Fixed

- Runtime-owned git exclude tolerance and governing-CLI resolution for run probes (RFC-0077): the evidence judge accepts an `info/exclude` whose every rule hides only allow-listed runtime state (`.claude/`), closing the silent single-root degradation in which the runtime's own exclude block made judged evidence calls refuse and the primary checkout — including its `.env` — unreachable with nothing reported. Topology probes fall back to the best-effort channel on evidence refusal and warn loudly, naming the refused surface, instead of degrading silently. Run acceptance probes resolve the governing forge CLI through `FORGE_BIN`, the running forge (argv, then package root) and ancestor `node_modules/.bin`; spawn failures report a named cause instead of `exitCode=null`.
- Worktree teardown protection admits the regenerable artifacts the governed setup hook produces: the `.forge-selfhost` validation harness tree (an npm-installed fixture by its own contract) and package-level `dist` build output now classify as disposable caches, so release-worktree cleanup is no longer refused for every cut in repositories whose setup hook builds the workspace. Package-level `coverage` and `.astro` remain deliberately protected.
- Frame zone exclusions are root-anchored deliberately rather than name-matched at any depth, and prototype evidence cross-checking fails closed for frameless specs instead of passing vacuously.
- Package health attribution: the standalone command inventory is attributed correctly, namespace wildcards no longer count as undocumented references in the docs-health scan, and the package docs health drift is closed.
- Empty git contamination husks are ignored rather than reported as contamination.
- The release-lines discovery golden admits forge-motion, matching the workspace's actual plugin set.
- Test repairs with no production behavior change: a stale fails-closed assertion in the business-context-targeting test now matches the structured-JSON diagnostic contract (the fails-closed behavior itself was never broken), the rubrics schema test import uses an explicit extension, the objection-ritual negative control exercises the real mechanism, and RFC id references moved out of skill instruction prose into change-summary metadata per the skill authorship rules.

### Scope

- This release section describes delivered behavior verified in the authoring workspace. It does not assert live execution of the forge-agent-work pilot comparison — hidden-variant evaluation, pinned model pricing and the dollar ceiling remain a separate operator-authorized program — nor calibrated lane thresholds (the lane table ships calibration-pending by design), nor retroactive application of the spec-driven frame to in-flight specifications, which complete under their own governance.

## [11.3.1] — 2026-12-12

### Fixed

- Compass baseline staleness now follows the actual union of explicit `--root` inputs, including repeated and absolute roots. Package/workpiece/site selection keeps its existing precedence; full scans retain global stale-entry detection. Baseline files remain unchanged.

## [11.3.0] — 2026-12-12

### Added

- Page outcome probes can verify deployed releases, with release identity evidence, bounded same-origin redirects and response limits. Deployed checks are observed again rather than reused from local evidence.
- CLI schemas support closed enum values and registered command/flag correction hints. A declared string `output` flag receives its value; otherwise bare `--output` retains the JSON alias.
- Integration accepts a configurable lock wait budget and reports actionable holder/retry information.

### Fixed

- Preview operations preserve friction records and ID reservations. Flow preview summaries describe the planned operation without claiming it ran.
- Managed-product setup and nested command guidance use the business authority in the intended session context. Undeclared `--root` overrides are refused before dispatch, including early agent-tools server entry.
- Integration pins the reviewed commit and worktree contents, rechecks drift, conditionally deletes the merged branch, and preserves task archives and unknown ignored evidence. Visible resident processes retain the worktree; process-scan metadata explicitly does not claim a complete census.
- Missing sessions are reported separately without erasing their evidence. Failed teardown, hooks and release steps retain truthful partial outcomes and retry information; terminal gate status and diagnostic counters survive cleanup.
- Local implementation approval covers historical RFC/ADR decisions, including decisions deleted on merged side branches and manually pre-merged ranges. YAML-null certification metadata no longer falsely invalidates unchanged implementation evidence.
- Review dispatch carries verified managed-product authority and the full prompt identity, preserves bounded provider/runner errors, and records actual backend/model and quota uncertainty.
- Friction creation validates escalation obligations before allocation and normalizes signatures on write. Archive bookkeeping tolerates never-tracked moved sources without staging unrelated files. Compass comparison preserves source bytes while normalizing encoded item text.
- Shared host security refinements from the previously integrated forge-astro guidance work remain included in the release tree.

### Scope

- This release section describes delivered behavior. It does not assert complete RFC acceptance, universal process ownership, orphan-session adoption, historical CI root-cause attribution, or verification in every original product host.

## [11.2.1] — 2026-12-11

### Changed

- Code review records only evidence-backed violations: a preference between compliant choices is omitted instead of becoming a finding or note, while `pass` still requires zero open entries. `fo-review` carries the actionability filter, `fo-fix` must process every recorded open finding and may not remove, demote, or waive one by calling it cosmetic, and the implementation and batch pipelines route on open structured findings rather than prose. The `forge/review-findings@1` schema and verdict arithmetic are unchanged.

## [11.2.0] — 2026-12-11

### Added

- Completed RFC-0050 durable capture-budget health accounting: high-frequency telemetry skipped because the shared capture budget is exhausted is now counted at the skip point and flushed as telemetry-health metadata in the same append batch as the command terminal event. Nested flush boundaries reset accounted skips exactly once, so degraded capture remains auditable instead of appearing only as transient stderr warnings.

## [11.1.1] — 2026-12-11

### Fixed

- Telemetry export validation now enforces the closed event/usage vocabularies for aggregate keys and measurement dimensions, and reconciles outcome totals with event coverage.
- Cross-product telemetry reporting rejects stored export bundles whose declared product differs from the ingestion product, preventing misattributed evidence from being reported as fleet truth.
- Flow lock release is best-effort after the critical section: heartbeat or release-marker failures degrade to stale-break recovery instead of masking already committed mutations or skipping terminal lifecycle obligations.

## [11.1.0] — 2026-12-11

### Added

- Business export-zone publication topology (RFC-0047): `flow.push` resolves declared business export destinations, validates export-line state, and exports publication mirrors only into the control plane's governed exports zone; `business.validate` now reports export topology, and the forge-typescript publication identity is explicit.
- Mechanized independent review dispatch truth (RFC-0048): review dispatches carry durable receipt/evidence identity, backend/model evidence is classified consistently, timeout and UTF-8 capture artifacts are defined, and stamped implementation evidence verifies freshness and compatibility edges fail-closed.
- Canonical event-sourced telemetry architecture and bounded capture (RFC-0049/RFC-0050): schema-validated `forge/telemetry-event@1` evidence, automatic command/session/skill lifecycle capture, correlated lifecycle identifiers, adaptive high-frequency bounds, shared budget reservation, write-loss and uncertainty accounting, honest backfill provenance, and terminal lifecycle emission before fallible teardown.
- Telemetry evidence operations (RFC-0051): `telemetry.validate`, `telemetry.migrate`, `telemetry.rotate`, `telemetry.export`, and `telemetry.ingest` strictly validate current and recovered legacy evidence, rotate expired records under deterministic retention, and exchange curated metadata-only export bundles.
- Cross-product telemetry reporting (RFC-0053): `telemetry.report` builds fleet coverage, fidelity, export-window, rollout, and adoption-eligibility evidence across managed products.

### Fixed

- npm-installed `forge doctor` now resolves packaged fixture/profile assets correctly.
- Telemetry capture now enforces schema and redaction boundaries at writers, preserves timeout and terminal evidence, rejects malformed UTF-8 and bounded-prefix reads, separates schema-invalid accounting, validates rotation manifests and tombstone links, and completes recovery/window accounting accurately.
- Session lifecycle telemetry is emitted exactly once per terminal phase, including discard cancellation before fallible journal writes.
- Document-package implementation and batch pipelines no longer stop or prepare a handoff merely because the context window is nearly full: context-pressure checkpoints plus host compaction are treated as same-session maintenance, while `fo-handoff` remains cross-session-only.

## [11.0.12] — 2026-12-10

### Added

- Machine-canonical findings contract `forge/review-findings@1` for code review reports (RFC-0046): persisted reports may declare `findingsSchema` and carry structured object entries in `observations[]` — `id`/`kind` (finding|note)/`axis` (A-H)/`severity`/`status` (open|resolved|disputed|waived)/`claim`/`fix` — with stable finding ids across review rounds enabling mechanical round-diffing and staleness detection. `fo-review` gains the producer discipline (structured dispatch output, assembly-as-serialization, create-only persistence with a next-unused-minute collision rule), `fo-fix` gains tri-state fail-closed consumption (structured enumeration for declared-schema reports, permanent heading archaeology for pre-contract artifacts, error checkpoints on malformed entries), and the `rfc.implement.stamp` independent-review gate validates declared-schema reports fail-closed: entry shape, enum membership, id uniqueness, the kind/fix rule, and a complete verdict truth table (open critical requires hard/soft-block, hard-block requires an open critical, warning requires an open entry, pass requires zero open entries). Pre-contract report behavior is unchanged; no migration of persisted evidence. Pilot measurement scaffold at `docs/reviews/pilot-rfc-0046-measurement.md`.

## [11.0.11] — 2026-12-10

### Changed

- Compass contract hygiene across the governed tree: 643 files now carry complete, honest MODULE_CONTRACT, KEY_DECISIONS, and CHANGE_SUMMARY metadata with zero diagnostics — 99 missing contracts authored from each file's own substantive documentation, 42 pre-existing unclosed contract headers repaired, and overlong key decisions compressed to the cap while preserving their CX/RFC evidence citations. Documentation-only; no behavioral change.
- The authoring monorepo's business lifecycle profile aligned from `forge-shell` to `typescript` with a composite build+typecheck validate binding, activating artifact-level validation for the workspace.

## [11.0.10] — 2026-12-10

### Fixed

- Compass stem token derivation strips the `.d` compound suffix of TypeScript declaration files (`env.d.ts` now yields the writable stem token `env` instead of the glued, unwritable `envd`), making COMPASS-PURPOSE-02 satisfiable in honest prose for every `.d.ts` file. Extends the RFC-1311 compound-suffix handling; red-first pinned on `deriveFileTokens`.

## [11.0.9] — 2026-12-10

### Fixed

- `flow.integrate` no longer reports vacuous success on mainline or non-grammar branch names. The RFC-1538 already-integrated short-circuit classified any unregistered branch whose tip is contained in develop as a successfully integrated session — and because develop is trivially an ancestor of itself, a bare invocation at a mainline checkout (exactly what central `--product` targeting resolves when no `--branch` is passed) printed exit-0 "integrated, cleanup done" while no merge, no cleanup, and no ref movement ever happened. The containment idempotence is now gated on the flow branch grammar: only `auto/<kind>-<YYMMDD>-<NN>-<slug>` names can classify as already-integrated; other names refuse FLOW-INT-06 with the documented `--branch` hint. Legitimate idempotence semantics are pinned unchanged; regression pins cover mainline names and contained non-grammar branches, red-first verified.

## [11.0.8] — 2026-12-10

### Fixed

- `business.decision.create` now accepts repeated `--option` flags through the real CLI: the module declaration is `string[]`, closing the kernel-parsing integration gap that made multi-option decision windows unreachable. Includes a CLI-seam regression pin mutation-verified against the former single-string declaration.

### Added

- RFC-0045 OBS-2/OBS-3 composition coverage: end-to-end pins exercising the guard-ordering and containment-unproven input shapes through hook execution, flow.check enforcement selection, and push-policy resolution in shared scenarios (test-only).

## [11.0.7] — 2026-12-10

### Fixed

- Removed pre-existing dead imports in business lifecycle, manifest, and validation test surfaces that the stricter standalone-repository lint rejects; the extracted publication pipeline now passes CI cleanly. (11.0.6 was tagged but never reached npm for this reason.)

## [11.0.6] — 2026-12-10

### Added

- Business discovery now cross-checks roster membership: a valid managed declaration whose id is not vouched by the proven control plane's own roster is inconsistent evidence and fails closed, closing the last enforcement-authenticity gap of RFC-0045 evidence item 9.
- Nested control-plane authority detection: a valid `forge/business@1` manifest planted inside managed-product territory no longer shadows central policy — discovery probes upward for a second strictly valid control-plane declaration and treats nested authority as contradictory evidence.
- Dual-chain escape consistency: discovery additionally walks the lexical ancestor chain so a symlink inside product territory redirecting into an external control plane cannot hide the central plane from classification; the CLI prefers the shell's verifiable PWD so honest operator navigation reaches the check. Every dual-chain check is monotonic — enforcement can only increase, never decrease below the physical baseline.
- Flow guard hook matching is now authenticated end to end: `flow.install` pins `core.hooksPath` to the absolute primary checkout, managed hook entrypoints resolve the guard through their own invocation path, and `flow.integrate` enforces hook-path ownership, canonical generated-marker shape, and install-owned adoption vocabulary at the merge point (FLOW-INT-22/23/24/27).

### Fixed

- Session-worktree classification now requires bidirectional git-worktree linkage instead of trusting the `<id>@…` directory name, and declared `businessRoot` pointers must physically agree with the proven topology.
- The roster read path is authority evidence: strict physical equality of the roster location, exclusion of product-controlled physical resolutions, and loader validation parity (duplicate ids, escaping product paths) all fail closed.
- Business decision lifecycle hardening across direct mode: race-free resolution locking, io-adapter threading, schema-level integrity, platform-aware process-tree termination, and honest mutation-capability declarations.

## [11.0.5] — 2026-12-09

### Fixed

- `flow.integrate` now has reviewed business control-plane topology: with `--product <id>` the root-owned CLI re-enters inside the managed product checkout instead of being refused at the authority root or requiring a product-local Forge installation. Central integration remains explicit about the session branch (`--branch <auto/…>`), preserving product-local execution semantics and hook authority.

## [11.0.4] — 2026-12-09

### Fixed

- `forge doctor` now resolves the executing authority-owned Forge package root instead of searching for a product-local installation in managed products. Plugin-shipped profiles resolve correctly in centrally governed products, and product-local version synchronization is explicitly not applicable because authority belongs to the business root.

## [11.0.3] — 2026-12-09

### Fixed

- `flow.cut` now supports package-only follow-up release matrices, so dependent plugin lines can be cut after the exact core artifact has already been published and become registry-visible.

## [11.0.2] — 2026-12-09

### Fixed

- Business-control-plane upgrades no longer scaffold product trust-boundary workflows, CODEOWNERS, generic policy blocks, or nested AGENTS guidance across the superfolder.
- Managed-product topology is honored consistently: centrally governed products do not require product-local `.agents/skills`, hooks, or Forge binaries; nested workspace discovery respects package-manager workspace boundaries; session-close and verifier logic branch by topology.
- Business command dispatch now carries explicit fail-closed topology metadata. Product-shaped validators can re-enter the target product context through the root-owned runtime, while product-local plugin code is not imported into the authority-root process merely for discovery.
- Lifecycle commands resolve managed-product profiles, plugin namespaces, and exact `ref(bindings.commands.<key>)` artifact/dev-server references centrally instead of treating binding references as shell text.
- Read-only flow inquiry commands (`flow.check`, `flow.version`, `flow.peers`, `flow.swept.list`, and plan-gated `flow.swept.gc`) can target managed products with `--product`; central hook authority is recognized as the correct managed-product guard and adoption model.
- `flow.peers` now reads the branch registry from the common git directory, so it reports live session branches correctly.
- Managed-product creation no longer installs the authority-bearing `@warpgogol/forge` runtime into the product before stripping it; only the exact Forge runtime specifier is omitted while plugin and toolchain dependencies remain.

## [11.0.1] — 2026-12-08

### Fixed

- `business.roster` is now honored as a validated repository-relative path across roster IO and business lifecycle writes. This lets a business control plane keep its roster at `system/business-products.yaml` while advanced federation data owns `system/products.yaml` as `forge/system-products@1`.
- Added regression coverage proving adoption writes the custom roster path without overwriting federation data.

## [11.0.0] — 2026-12-08

### Added (RFC-0043 — Forge as a business control plane)

- Business lifecycle commands: `project.create`, `business.create`, `business.project.create/adopt/extract` with journal-backed interruption, resume, and rollback semantics.
- Central runtime authority: `--product <id>` targeting for validation and `flow.open`; direct-mode refusal at the business root; root-owned hook, correctness, validation, signing, and push policy.
- Managed-product instructions: role-aware `forge.agents.generate` topology blocks and the managed-product root template; `forge.upgrade` refuses product-local upgrades (BIZ-UPGRADE-01).
- Optional `@warpgogol/forge-system` plugin boundary: the `system.*` federation command surface executes through the plugin loader.

### Removed

- The legacy `forge create` command surface and the core `os/system` module registration/exports (forward-only replacement; scaffolding engine survives internally for business lifecycle use).

### Changed

- Standalone extraction now installs the extracted npm forge runtime; npm-release authority proven over a fixture `products/forge`.

## [10.16.5] — 2026-12-07

### Fixed

- Capability-violation messages no longer claim the grant is absent when a lower-level grant exists. The prefix is neutral (`<capability> denied`) and every denial detail names the required level and the held grant — `mkdir requires cacheClone:readwrite (plugin holds cacheClone:read)` instead of the old `has no cacheClone grant — mkdir with cacheClone:read`. The old wording read as a missing registration and sent operators hunting for grant wiring that was never missing (observed as the werkstatt bordbuch.generate misdiagnosis that blocked a leitstand.ship release).

## [10.16.4] — 2026-12-07

### Fixed

- Terminal RFC lifecycle bookkeeping no longer reopens landed implementation reviews. `flow.integrate` distinguishes byte-preserving terminal archival, append-only `amendedBy` backreferences, and implemented-to-superseded closure metadata from semantic terminal mutation, refuses terminal reimplementation with `FLOW-INT-22`, preserves first-implementation freshness evidence, and fails closed when an already-landed review candidate reaches freshness evaluation (RFC-0031).

## [10.16.3] — 2026-12-07

### Fixed

- Combined dependent release verification now understands in-flight package versions: when extraction rewrites a workspace dependency to a version being cut in the same release, the verification copy may resolve the previously published version instead. The override is limited to exact/caret references to the in-flight version, is applied only during verification, and is restored before publication bytes are pushed.

## [10.16.2] — 2026-12-07

### Fixed

- `flow.cut` now refuses with `FLOW-CUT-16` when the executable's `@warpgogol/forge` version diverges from `forge.yaml` `forge.syncedVersion`, making the intentional `forge-stable`/self-host binary collision explicit at the release boundary and preventing stale release logic from silently cutting artifacts.

## [10.16.1] — 2026-12-06

### Added

- `forge.upgrade` now reports command-registration parity between the pre-upgrade generated command manifest and the current host registry. Commands that disappear across an artifact/workshop upgrade are surfaced as warnings with migration next steps instead of vanishing silently.

### Fixed

- The scaffolded `forge-policy` workflow now strips checkout credential configuration before Forge evidence-bound git reads, and the trust-boundary reference documents the complete frozen-policy CI landing sequence.
- Closed the remaining Forge-owned friction records F-0001 through F-0004 with durable prevention artifacts.

## [10.16.0] — 2026-12-06

### Added

- Federated friction ownership through the system hub (RFC-0028): schema-closed ownership capture, canonical routing claims, shared governed task allocation, recovery-aware task/brief publication, and independent-review truth enforcement for multi-RFC implementation evidence (RFC-0029).
- `WorkspaceIO.writeFileExclusive` capability across ambient and kernel adapters: complete temporary payloads, no-replace publication, inode ownership verification, and conservative mutation reporting for ambiguous filesystem outcomes.

### Fixed

- Shared RFC/ADR/system-task numeric claims are durable once reserved. Publication ambiguity, compensation failure, foreign payload bytes, or process interruption no longer roll back the only uniqueness claim; compensated gaps are explicit while duplicate governed identifiers remain impossible within the cooperative checkout boundary.
- Evidence-window watches deduplicate and bound mutation events so high-frequency rename/write attacks fail closed without exhausting the verifier heap.
- Stale-lock ownership, heartbeat ordering, election-sequence reuse, malformed holder recovery, duplicate reservation rows, canonical origin keys, and review-freshness bypasses found by independent review are closed with regression coverage.

## [10.15.0] — 2026-12-03

### Security

- Closed every accepted residual from the RFC-0026 three-round adversarial review of the plugin-profile trust boundary. `scanFetchedCache` now applies the same marker validation as every cache read — malformed or key-inconsistent `.complete` markers render entries invisible. Offline cache hits re-prove peer compatibility against the running CLI from the cached `package.json` — a version compatible at fetch time is no longer silently served after the CLI moved. Exact version pins (`plugin/profile@x.y.z`) are enforced against locally resolved plugin versions — a pin mismatch refuses CREATE-PROFILE-03 instead of silently ignoring the operator's exact-bytes claim.
- Profile content validation hardened further: the `packageManager` field is denied in profile-shipped `package.json` (corepack version selection is create-time execution input); pnpm-workspace `catalog`/`catalogs` values must be registry-only specifiers (a colon redirects dependency identity past CLI-token validation); dependency-spec version charsets are explicit semver grammar, excluding cmd.exe expansion characters (`%`/`!`) that are expansion-active inside batch-file shims on Windows; the post-extraction `plugin.tgz` exemption now names exactly the self-written archive path — a tarball-carried namesake symlink can no longer ride it into the cache.

### Added

- `hooks/extract-verify.sh` + `scripts/verify-extract.mjs` — extraction verification no longer silently skips: every cut and push now verifies the extracted standalone for real (install, every declared check script, changelog gate, git-identity scrubbed for CI parity). The absence of this hook is what let a lint error ride extraction into CI and burn forge@10.14.0 unpublished.
- `forge-astro` and `forge-system` join the extraction pipeline (`extract.config.yaml` + standalone repos) — their next releases publish through the same provenance-carried path as forge and forge-typescript instead of manual publishes.

## [10.14.4] — 2026-12-02

### Fixed

- `forge.create` declares the optional `npm_config_registry` environment input used by plugin-profile tarball resolution, restoring a zero-debt `command.manifest.validate` verdict in consumer workspaces.

## [10.14.3] — 2026-12-02

### Fixed

- `statusDirty` now uses `--ignored=matching` for the initial ignored-claim scan and the evidence worktree classifier understands the mode, so large ignored output trees are neither recursively opened by the consulted git child nor captured into the evidence arm. Unproven collapsed claims are expanded only on demand, preserving granular dirty-path diagnostics without making routine integrates depend on `node_modules`-scale ignored interiors.

## [10.14.2] — 2026-12-02

### Fixed

- Removed an unused type import in the fixture-registry harness that failed the extracted standalone's lint gate — 10.14.0 never reached npm because of it and remains a pushed-but-unpublished tag. The same class also made the already-cut 10.14.1 tag unsuitable for publication, so the publishable line moves forward to 10.14.2.

## [10.14.1] — 2026-12-02

### Fixed

- `flow.digest`/`flow.push` attestation is bound to exact collector inputs instead of a whole-worktree `git status` proxy (RFC-0027). Repositories with large ignored output trees no longer fail digest persistence through the evidence worktree-surface bound, ignored output-only writes do not invalidate reviewed digests, and relevant `forge.yaml`/RFC-frontmatter changes still do.
- `flow.digest` now reports `digestPersistence` explicitly and exits non-zero when a normal reviewed digest cannot be persisted; FLOW-PUSH-15 points the operator at that diagnostic instead of exposing only the downstream missing-record refusal.
- The integration queue test fixture types its violation list explicitly, restoring a clean package typecheck for the standalone publish workflow.

## [10.14.0] — 2026-12-02

### Added

- **Plugin-shipped stack profiles (RFC-0026)** — the v10 profile surface. Plugin manifests declare `registers.profiles`; `forge create --profile forge-astro/astro-site` in an empty directory fetches the plugin tarball at create time with compatibility-filtered version selection (highest version whose `@warpgogol/forge` peer range admits the running CLI; typed refusal CREATE-PROFILE-03 when none) and records the exact resolved version into the scaffolded `package.json` and `forge.yaml`. Qualified references are canonical (`<plugin-id>/<profile-id>`); bare ids resolve when unambiguous and refuse typed on ambiguity (CREATE-PROFILE-02) or removal (CREATE-PROFILE-01). Offline mode (`--offline`) serves integrity-keyed cache entries only (CREATE-PROFILE-05). Runtime `profile:` resolution scans installed plugin namespaces; `forge.init --from` detects over plugin catalogs. Reference: `docs/reference/stack-profiles.md`.
- **Three first-party plugin profiles**: `forge-astro/astro-site` (new reference application — typed content collections, sitemap+mdx, strictest TypeScript, plain-CSS tokens, CI with forge gates, removable GitHub Pages deploy), `forge-typescript/typescript` and `forge-system/system` (migrated from core). Core carries exactly `forge-shell`; the v9-broken `knowledge`, `godot-game`, `phaser-game`, and `site-workshop` profiles are removed per the forward-only doctrine (DNA-16: stack knowledge is owned by its stack plugin).

### Security

- **Create-time execution surface closed by construction.** Independent adversarial review (three iterations) found and we closed every remote-code-execution path in create-from-remote-profile: profile-controlled paths are containment-validated before any write; `.git/**`, `.npmrc`, `forge.yaml`, lockfiles, and `.pnpmfile.*` are never declarative profile content; git hook bodies are denied universally (they execute during create itself); install entries are constrained to package-manager dependency mutations with strict positive flag allowlists, registry-only specifiers (colon-bearing tokens refuse — no git/url/scp-style protocols in any position), and argv-exact `--ignore-scripts`/`--ignore-pnpmfile` injection; package.json dependency blocks and `pnpm-workspace.yaml` keys are content-validated against the same registry-only/declarative-only policy; the scaffold formatting pass is removed entirely (npx resolution inside a profile-controlled tree is executable surface); tarball extraction validates entry types pre-extract and lstat-walks post-extract; `dist.integrity` is mandatory with lossless hashed cache keys and marker-verified cache hits.

### Fixed

- Fetch extraction stages inside the cache root — cross-device rename (EXDEV) no longer fails creates on systems where `/tmp` and `~/.cache` are separate mounts.
- Install failures no longer pass silently incomplete: `-w` flags dropped from non-workspace profiles, typescript pinned to `^6` in astro-site (astro check rejects TS 7), `tsconfig.base.json` split satisfies TS-001, inline-keyed collections satisfy ASTRO-002.

## [10.13.3] — 2026-12-01

### Fixed

- `flow.push` closes the missing-local-branch hole class: a repository without a local branch line (no local `main`) minted digests nothing could preimage (FLOW-PUSH-15), scanned an empty verifier range (FLOW-PUSH-13), and misread the absent branch as a foreign-push divergence (FLOW-PUSH-03) — missing lines are now coerced and skipped consistently, with end-to-end regression coverage pushing a main-less fixture.

## [10.13.2] — 2026-12-01

### Fixed

- `repoShaped` discriminates evidence-lock contamination: a `.git` directory whose only member is the consult-lock machinery's own `forge/` fragment no longer reclassifies a non-repo surface as repository-shaped — strict judged consults stop refusing against fixture trees parented by a contaminated tmpdir, while the fail-closed posture for real gitdirs (HEAD/objects/refs) and adversarial node shapes is unchanged.
- The push publication path links `node_modules/.bin/repo-extract` from the published `@warpgogol/repo-extract` package (FLOW-PUSH-07).

## [10.13.1] — 2026-11-29

### Fixed

- Plugin command execution now reports `filesModified` for writes routed through the SDK filesystem ports, and `ctx.invoke` carries that field through to sibling callers. The tracking context is invocation-local, so concurrent plugin invocations do not mix write sets — closing the kernel pipeline executor's RFC-0326 parity gap without pretending spawned child processes or ambient `node:fs` writes are intercepted.

## [10.13.0] — 2026-11-29

### Added

- **`ctx.invoke` accepts a timeout budget.** Sibling-command invocation now takes an optional third argument `{ timeoutMs }`; when omitted, the child command's declared `timeoutMs` metadata supplies the budget. A timeout returns a failed minimal invocation result with `timedOut: true` instead of leaving orchestrators without kernel-parity timeout accounting. The timeout is a race-report boundary, like the kernel executor's — it does not pretend arbitrary in-process async work can be force-killed.

## [10.12.0] — 2026-11-29

### Added

- **Plugin commands receive `ctx.invoke`** — the RFC-1306 sibling-command port, backed by the forge CLI's own core + plugin registry. Plugin commands can delegate by command name and inherit the host execution context instead of re-implementing orchestration or failing closed under the standalone CLI.

## [10.11.2] — 2026-11-29

### Fixed

- `forge command.registry.export` declares `cacheable: false` — its output reflects the loaded command code, not workspace files (CRC-01).

## [10.11.1] — 2026-11-29

### Added

- Plugin commands may declare `generates` (RFC-0960 generated-artifact specs; `[]` states the writes generate nothing), carried into the registry like the other metadata.

### Fixed

- Plugin rule ids may use underscores (`DIST_MISSING`) — the 10.11.0 validator refused them and with them the whole plugin.
- `forge command.registry.export` declares `coverage: "operator"`.

## [10.11.0] — 2026-11-29

### Added

- **Declarative metadata on plugin commands.** A plugin `CommandModule` may declare the same governance surface a core command has — `flags`, `reads`, `writes`, `mutatesState`, `requiresNetwork`, `envInputs`, `contract` + `rules`, `coverage`/`coverageNote`, `timeoutMs`, `longRunning`. The loader validates the declarations fail-closed (a malformed one refuses the plugin, like a missing module) and the CLI registry carries them, so a plugin command with declared `flags` gets strict flag parsing (unknown flags refuse) and every metadata consumer sees it. Registered plugin commands also record the `plugin` id that registered them.
- **`forge command.registry.export [--out <file>] [--plugin <id>]`** — the whole registered command surface, core and plugins, with that metadata as `forge/command-registry@1` JSON.

### Fixed

- **`--json` output is no longer truncated when stdout is a pipe.** The CLI called `process.exit()` right after printing, which dropped everything past the ~64 KiB pipe buffer of a large report; it now exits once stdout has drained.

## [10.10.1] — 2026-11-29

### Fixed

- `forge upgrade` no longer appends the skills tree to `.gitignore` when the repository versions it (git-tracked files under `.agents/skills/`); the ignore entry only hid new skill files there.
- `forge.batch.run` declares `writes: ["**"]` — its entries are arbitrary commands (CMD-MAN-02 conformance).

## [10.10.0] — 2026-11-29

### Added

- **`forge batch.run --manifest <file> [--stop-on-fail]`** — runs a YAML/JSON list of forge commands (`run:` strings or `argv:` lists) sequentially in one process boot and aggregates per-entry results. Successor of the werkstatt kernel's `run --batch`.
- **The forge CLI provides `context.invoke`** (RFC-1306) through its own command registry — core modules and consumer plugins. Commands that delegate to sibling commands (`rfc.implement.stamp --sync`, `rfc.evidence.sync`, `gate.probe`, archive regeneration, `agent.delegate`, authority checks) now run standalone instead of failing closed.

### Fixed

- **Trust-boundary scaffold no longer overwrites a self-hosting `forge-policy.yml`.** A workflow that runs the pinned forge CLI entry directly (`node node_modules/<forge-alias>/bin/cli.js correctness.gate …`) counts as adopted; previously `forge upgrade` replaced it with the template.
- The scaffolded `forge-policy.yml` uses Node 24, the engine floor (was 22).

## [10.9.0] — 2026-11-28

### Changed

- **`forge <name>` is the single invocation surface.** RFC acceptance `run` probes must start with `forge ` and execute through the consumer's own `node_modules/.bin/forge`; the `werkstatt ` prefix and the werkstatt engine bin are no longer used. Probe commands in consumer RFCs move from `werkstatt run <name>` to `forge <name>`.
- Reachability mention vocabulary (`RUN_MENTION_RE`) counts `forge <dotted.name>` (and `forge run <name>`) mentions; `werkstatt run` mentions no longer count.
- Post-rebase regeneration, the standalone owner invoker and the agent-tools runner all spawn `pnpm exec forge` and check for the forge bin.
- Every operator hint, generated-file header and next-step suggestion names `pnpm exec forge <name>` instead of `pnpm exec werkstatt run <name>`.

## [10.8.1] — 2026-11-26

Republish of 10.8.0 — the 10.8.0 version number was burned by a staged-registry-state conflict during first publish; content identical.

## [10.8.0] — 2026-11-26

### Fixed

- `--json` output now carries the authoritative envelope: `exitCode` + `summary` alongside the data payload (`shapeJsonOutput`), with envelope keys winning over colliding data keys — shells consuming `--json` reproduce kernel-execution-equivalent semantics (E1 delegation contract, WP-8).
- Plugin `info` logs now write to stderr instead of stdout — POSIX stream separation; json-mode stdout is cleanly parseable while terminal UX is unchanged.

## [10.5.0] — 2026-11-26

### Changed

- **artifactStore replaced by primaryState** — measured wave-4 extraction evidence showed every primary-state command spanning 2-3 narrow domains (put needs releases+artifacts+locks, gc needs the same plus index writes), so per-domain spaces multiply grants without improving honesty. `primaryState: "none" | "read" | "readwrite"` is one coarse space rooted at the primary checkout root — mirroring the filesystem grant's whole-root granularity and resolveWorkshopPaths primaryRoot semantics one-to-one. Zero consumers existed for artifactStore, so the pivot is clean. Same gitdir-pointer resolution, same deferred-root semantics (RFC-1645 WP-8).

### Added

- **writeFileBytes on WorkspaceIOPort** — binary write for artifact archives and release copies; routing gzip bytes through the string writeFile would corrupt them through utf8 encoding. Implemented across workspace and space ports through the shared scoped factory.

## [10.4.1] — 2026-11-26

### Changed

- **artifactStore space root widened to `<primary>/.werkstatt`** — gc-class artifact commands lock under `<primary>/.werkstatt/locks` (primary-rooted), outside the narrow artifacts root shipped in 10.4.0. The werkstatt state dir (artifacts/, locks/, fleet-claims/) is the coherent boundary; zero consumers exist, so the widening is safe. Port paths gain the `artifacts/` prefix.

## [10.4.0] — 2026-11-26

### Added

- **artifactStore spaces port** — the forgeState pattern generalized: a WorkspaceIO-shaped port rooted at the primary checkout's `.werkstatt/artifacts`, resolved through the gitdir pointer per call. Deploy/release artifact state is shared across worktrees by design, so extraction of artifact-store/release/hygiene clusters was structurally impossible against the workspace-scoped filesystem port. Capability `artifactStore: "none" | "read" | "readwrite"` — per-space grant, never a filesystem widening. Implementation shares one scoped-port factory across workspace and space ports; deferred root resolution keeps context construction synchronous; reads degrade to absent-shape and writes refuse plainly when no git state is resolvable (topology, never a capability violation) (RFC-1645 WP-8 wave-4 unblocker).

## [10.3.0] — 2026-11-26

### Added

- **processSpawn binary allowlist** — the `processSpawn` capability now accepts either `true` (unchanged legacy semantics) or a string-array form naming the exact binaries the plugin may spawn. Boolean `true` was a capability-escalation hole: a plugin granted processSpawn for `cp`/`tar` pipelines could spawn `git commit` and bypass `gitMutation: false` entirely. Enforcement parses the spawn argv, resolves the binary basename, and refuses undeclared binaries with CapabilityViolation. No first-party plugin changes required — all four declare `gitMutation: false` and none spawn git (RFC-1645 WP-8 wave-2c prep — deploy artifact.build spawns git/cp/turbo through the allowlist form).

## [10.2.1] — 2026-11-26

### Fixed

- **forgeState capability declaration rejected** — the 10.2.0 port shipped without adding `forgeState` to the loader's known-capability set, so any manifest declaring the grant was refused with `capability-unknown` and the port was unreachable in practice. Regression test covers both acceptance of `forgeState` and continued rejection of genuinely unknown capabilities.

## [10.2.0] — 2026-11-26

### Added

- **forgeState port** — host-implemented reads of forge's own state space across the workspace sandbox boundary (RFC-1645 WP-8). `resolveGitCommonDir` parses the worktree pointer file without spawning git; `forgeState.journal.tail/count` and `.size` sit behind the distinct `forgeState` manifest grant — never a widening of filesystem. The decisive test proves the boundary shape: a worktree journal is readable through the port while `ctx.workspace` correctly cannot see it. Capability: `forgeState: "none" | "read"` (write deferred until a mutating consumer exists).

## [10.1.2] — 2026-11-25

### Added

- **Symlink ports in the plugin SDK** — `workspace.readlink`/`symlink`/`unlink` behind the filesystem grant (readlink: read; symlink/unlink: readwrite). Deploy-style atomic swaps are link re-points and `readFile` follows links invisibly, so extraction of link-based subsystems was impossible without them (RFC-1645 WP-8 wave-2 prep).
- Regression coverage: project-local plugin `.ts` source loading (zero-build contract) — positive through the SDK loader, negative (production strip-only refusal of non-erasable syntax) through a real node subprocess because vitest transpiles in-process and masks the constraint.

- **Env port implemented** — the manifest's `envKeys` dimension (declared in v1 schema, unenforced until now) now backs `ctx.env.get`/`declared`: undeclared keys refuse with CapabilityViolation, so secrets-adjacent access is transparent and auditable at the manifest surface (RFC-1645 WP-8 wave-2 prep — deploy signing-key reads extract through this, never a blanket process.env passthrough).

### Fixed

- **Security — git capability bypass closed**: the mutation check inspected `args[0]` only, so `git -c user=x commit …` slipped past enforcement. The subcommand is now parsed past value-taking global flags, dual-use commands (`tag`/`branch`/`config`) are conservative-denied (ref listing belongs to `for-each-ref` plumbing), mutator coverage extended (`add`/`stash`/`worktree`/`reflog`/`fetch`/`pull`/…), and `-C`/`--git-dir`/`--work-tree` scope redirection is refused outright for reads and writes.

### Security notes

- `scoped()` is a textual check: a symlink whose target leaves the workspace escapes on follow. `filesystem: readwrite` is a trusted-within-workspace grant by design (it can already overwrite `forge.yaml` and hooks) — plugins needing strict containment must not receive it. This is now documented at the enforcement site.

## [10.1.1] — 2026-11-25

### Added

- **Lifecycle-hook runtime** — hook modules self-describe (`{hook, run}`), load fail-closed (closed vocabulary, duplicate refusal), and execute through the single invocation surface: `beforeIntegrate` vetoes integration in the drain under bounded infra semantics, `afterIntegrate` notifies post-hoc with errors loud in the drain report (RFC-1648).
- **Plugin-CLI bridge** — consumer plugins discovered from `forge.yaml plugins[]` load through the standard SDK path and register as first-class CLI commands; load failures surface loudly on stderr, never silent absence (RFC-1648 WP-6).
- **Plugin-contributed skills join the generated tree** — `forge.upgrade` syncs active plugins' `skills/` dirs into `.agents/skills` through the SDK loader with conflict-skip and prune protection; generation is untracked by construction and writers self-ensure the `.gitignore` entry (RFC-1648).
- `.agents/skills` is now a generated-untracked view in the forge monorepo itself (dogfooding; the tracked v9 twin is gone).

### Fixed

- `./sdk` publish export paths corrected for the `dist/src/` build layout.
- SDK error classes rewritten to erasable syntax — constructor parameter properties broke Node strip-only mode, taking the entire CLI down in source-tree invocation (32 test failures across 5 suites); all SDK/integration modules now verified importable under `--experimental-strip-types`.
- Inert ignore-rule exclusion: `.gitignore` files inside ignored directories (npm packages ship them) no longer count as session-authored dirt in FLOW dirty classification — git never reads them; the CX-142 protection is preserved for visible paths.

## [10.1.0] — 2026-11-25

### Added

- **Transactional integration queue** (Werkstatt RFC-1647): immutable units with atomic enqueue, single-logical-writer drain with boot-id-fenced leases, plumbing-only commit-chain replay, candidate-tree evaluation through the contract graph, idempotent crash recovery, poison-pill protection.
- **Plugin SDK** (Werkstatt RFC-1648): typed PluginContext ports with runtime capability enforcement (default-deny), fail-closed loader with strict forgeRange, static capability-bypass scan, dependency-direction scan, untracked content-hashed skills generation with canonical layout resolution.
- Export surfaces: `@warpgogol/forge/sdk`, `/sdk/context`, `/sdk/loader`, `/integration`.

### Fixed

- probe-batch vitest resolution through package-local bin (v10 monorepo topology).

## [10.0.0] — 2026-11-25

_Clean v10 governance line (Werkstatt RFC-1645/RFC-1649): forge is now authored in its own monorepo as an autonomous, self-hosted platform — zero runtime imports of werkstatt packages, no compat shims, no re-exports. The v9 maintenance line continues in the werkstatt monorepo until consumer migration completes._

### Breaking

- **Zero werkstatt dependency** — all runtime imports of `@warpgogol/werkstatt-engine` and `@warpgogol/werkstatt-shared` are gone, enforced by the blocking contract test `test/no-werkstatt-deps.test.ts`. The `os/werkstatt` adapter module and the studio-private `os/mission` module did not transfer; their publish exports (`./os/werkstatt`, `./os/mission`, `./os/mission/lockfile`, `./os/mission-module`) are removed.
- **Node engine range is now `>=24`** (was `>=24 <25`).
- **ForgeModule kernel integration is port-shaped** — `context.invoke`, `context.io` and friends remain optional ports; the standalone CLI populates what it owns. The full v10 kernel runtime lands as a redesign under RFC-1646/1647/1648 contracts in later work packages.

### Added

- **Monorepo authoring layout (RFC-1649)** — `packages/forge` plus first-party plugin scaffolds `forge-typescript`, `forge-astro`, `forge-repo-extract`, `forge-system`, each carrying a `forge/plugin@1` manifest with a strict `forgeRange`.
- **Zero-dependency contract test + monorepo-layout contract test** — permanent contract nodes pinning AC-2/AC-3 of the conversion RFC.
- **Protection migration map** — `docs/migration/protection-migration-map.yaml` accounts for every v9 protection displaced by the transfer; nothing disappears silently.

### Changed

- **forge-typescript is a provenance-preserving scaffold** — its v9 implementation depended on kernel types the v10 plugin SDK (WP-5) will redefine; the history is kept, the package republishes when the SDK lands.
- **codebase.measure resolves TypeScript by explicit node_modules walk-up** from the measured workspace — deterministic regardless of the host harness (vitest NODE_PATH no longer leaks typescript availability into measurements).

### Removed

- `os/werkstatt` module (engine adapter) and `os/mission` module (studio-private mission mechanics) — protections displaced per the migration map, restored by the werkstatt private studio plugin before consumer migration (WP-8).
- `forge.autonomy.validate` and the doctor autonomy-guard — superseded by the stronger, simpler zero-dependency contract.
- RFC-1391 kernel-registry reachability acceptance tests — hard-coupled to v9 kernel internals, redesigned in WP-5 (PMM-0007).

## [9.7.1] — 2026-11-25

_Push-path performance release: judged evidence consults stop walking the worktree when their argv never arms it, flow.push reads its verifier-trailer scan in batched consults and honors a committed review baseline, and flow.digest/flow.push attest a reviewed digest by input hash instead of recounting._

### Added

- **Committed verifier-review baseline (RFC-1643)** — `push.verifierReviewedThrough: "<full sha>"` in the committed `forge.yaml`. flow.push reads it together with `push.requireVerifierReview` from `<digest.develop.local>:forge.yaml`, never the worktree or `HEAD`. Verifier/audit trailer commits that are ancestors of the baseline stay listed but no longer stop FLOW-PUSH-08. New warnings: **FLOW-PUSH-16** reports an unusable baseline with the reason; **FLOW-PUSH-17** lists every parsed-value change of the key and the newly exempted commits. Only the operator moves the baseline.
- **Persisted reviewed digests (RFC-1638)** — `flow.digest` writes `.git/forge/digests/<digestId>.json` (`forge/persisted-digest@1`). `flow.push --digest` attests by input hash without a recount, `--recount` forces the full path, and **FLOW-PUSH-15** refuses a missing, unknown or non-preimaging record.
- **Evidence-consult serialization + `bestEffort` reader mode (RFC-1633)** — judged consults serialize per common git dir under a bounded lock and consult budget. Non-verdict readers opt into the degraded `bestEffort` mode.

### Changed

- **Judged consults skip the worktree-surface capture when the consult's arm consumes none (RFC-1644)** — the shared predicate `consultReadsWorktreeSurface`. Measured: a judged `log -1` drops from 4.2 s to 0.42 s (werkstatt) and from 9.1 s to 0.17 s (pipelines); pipelines `collectDigest` drops from 7.5 min to 11.6 s. Worktree-reading consults capture exactly as before.
- **flow.push verifier-trailer scan is batched (F-0394)** — two judged consults per range instead of two per commit, with an exact per-commit fallback whenever the batch framing cannot be proven (≈85 h → 35 s on an 18k-commit branch).
- **flow.digest resolves `refs/heads/develop` / `refs/heads/main` fully qualified (RFC-1643)** — a shadow `refs/tags/develop` or `refs/develop` can no longer stand in for the reviewed tip.
- **The digestId drops mutable tracking refs (RFC-1638)** — `refs/remotes/origin/*` and the derived `ahead` counts are display-only.
- **System hub registration (RFC-1639/RFC-1641)** — `system.products.status`, `system.product.register`, `friction.add --level folder`, and friction-record provenance fields.

### Fixed

- RFC-1642: the probe ratchet is reproducible — a bound fixture counts as liveness, and mutating rules are exempt.
- Decision-log generated files classify as owned generated rebase conflicts.
- `rfc.create` degrades its session hint when the enclosing repo is unverifiable.
- Consumer-surface fixes P6/P7: pinned-move pairing, archive opt-out, `adr --related` (F-0004/F-0005).

## [9.7.0] — 2026-11-23

_Verification-hardening release: every governed git consult now runs through a judged evidence channel (RFC-1616), the declared policy surface is frozen and attested at integration (RFC-1615), the correctness contour ships its manifest, auditor, and gate — plus a typed agent tool surface generated from the command manifest._

### Added

- **External verification trust boundary (RFC-1616)** — `src/utils/verifier-git.ts`: governed git reads spawn inside an armed evidence window — a preflight fingerprint of the `.git` surface, inode+ctime pins, `fsWatch` coverage of the metadata dirs, a verifier-owned claims index held by fd, a minted gitdir overlay for ref consults, a `0400` write barrier on consulted worktree sources, and a `/proc` write-map audit. A consult that cannot be judged refuses (`EVIDENCE-REFUSED`) instead of answering on unverifiable state.
- **`forge adversarial.run` + `os/adversarial/`** — catalog-driven adversarial probe runner; the trust boundary itself shipped through 40+ rounds of independent verifier probes and acceptance reports.
- **Correctness contour** — `os/correctness/` (RFC-1578/1579/1580 + RFC-1615): `correctness.manifest.validate` (CORR-01..09), `correctness.audit` (four cross-artifact auditors with subject-keyed differential attribution), `correctness.gate` (spawned by `flow.integrate` from the primary install), the `policy-bundle` schema, and `policy.digest`.
- **Typed agent tool surface (RFC-1591)** — `os/agent-tools/`: `command.tools.generate` renders a typed agent tool surface from the command manifest, and `forge-agent-tools` serves it.
- **Append-only shared ledgers (RFC-1590)** — friction/queue/decision ledgers store one file per record: `friction.add`, `friction.migrate`, and `queue.decision`. Ledger writers assign ids rather than append, and every refusal names the violated rule (RFC-1601).
- **Mission autonomy risk classes (RFC-1594)** — mission autonomy bound to declared risk classes; the `mission.ship.routine` delegation scope is activated.
- **Site-workshop stack profile (RFC-1125)** — per-client workshops with token onboarding and platform update.
- **`flow.swept.list` / `flow.swept.gc`** — inspect and collect primary dirt swept into session worktrees.

### Changed

- **The integration gate runs outside the integration lock** (RFC-1589); its manifests step is bound to post-rebase regen provenance (RFC-1619), and the ecosystem manifest renders once per integration snapshot (RFC-1622).
- **`flow.cut` atomic preflight + line-aware resume** (RFC-1597) — one `--dry-run` pass names every post-discovery blocker and the predicted mode.
- **`flow.open` sweeps primary dirt into the opened worktree**, and session writes bind to the owning checkout (RFC-1599); gate-isolation sweeps write a recoverable ref and refuse on foreign uncommitted work (RFC-1626).
- **`flow.integrate` preflight refuses duplicate governance ids** (RFC-1600, FLOW-INT-19) — rule and friction ids now come from the shared reservation ledger.
- **`mission.close` ends converged** — its terminal tail-sync runs `sternsystem.sync` after all bookkeeping commits (RFC-1603), and the artifact cache keys on the copied tree.
- **Blocking check rules must be probed or retired** (RFC-1592 ratchet); the validator rules the friction registry pinned false-positive were corrected (RFC-1604).

### Fixed

- **40+ adversarial rounds closed trust-boundary counterexamples** — worktree consult coverage (`status`/`diff`/`ls-files`/`check-ignore`), silent-write channels, claims TOCTOU, mmap stores, ref/object pinning under anchored mutations, and the claims-index fd model.
- **Agent-turn stall remediation** (RFC-1608) — session-db retention plus structured checkpoints.
- **Deterministic flow and gate tests** (RFC-1606) — one shared primary-forge harness.
- **Skill contract gaps** closed per session frictions (RFC-1605); `fo-system-dispatch` regained its `MODULE_CONTRACT`/`CHANGE_SUMMARY` blocks.
- `outcomeBuildTimeoutMs` binding for sites exceeding the 15-minute probe build cap.
- Scaffold no longer rewrites real `CODEOWNERS` ownership when unconfigured; `godot-game` targets `net8.0` and its `global.json` sdk floor resolves on sdk-8 hosts.
- Subprocess env inputs declared; the `pull_request` CI trigger dropped.

## [9.6.3] — 2026-11-14

_External-review hardening: secrets can no longer land in a target project before the operator approves them, the published tarball is smoke-gated, and docs claims now match what the code and workflows actually do._

### Fixed

- **Migration secrets contract (P0)** — `migrate()` previously copied every file on disk, including `.env`/ignored files, BEFORE the operator chose which categories to transfer; a refusal was cosmetic. The adapter now computes a blocked set (`collectMigrationBlockedPaths` = git-ignored paths ∪ secret-pattern files) and skips everything not on the operator's `allowedPaths` — secrets are opt-in in code, not by convention. Applies to both `node-typescript-pnpm` and `phaser-pnpm` adapters.
- **Tarball smoke test (P0)** — `test-fixtures/node24-consumer/smoke.mjs` hard-failed on a `1.0.0` version literal and was never wired into release flow; it now builds first, checks the packed version against `package.json`, exercises `--version` plus a programmatic `import()`, and runs as `prepublishOnly` so `npm publish` cannot ship a broken tarball.
- **Release evidence claim (P0)** — the "One task. One contract." section referenced v9.6.1 although the section itself first shipped in 9.6.2; it now cites 9.6.2 and links `docs/evidence/release-9.6.2.md`, a stage-by-stage trail (commit gate → integrate → cut → extract → CI → publish → provenance → registry) that separates what the artifacts prove from what they don't.
- **CONTRIBUTING.md vs AGENTS.md contradiction (P0)** — CONTRIBUTING told visitors not to open PRs while AGENTS.md welcomed them. CONTRIBUTING now documents the actual model: issues and PRs are accepted here, and a maintainer ports approved patches into the upstream monorepo with credit.
- **RTK global side-effects (P1)** — `forge-bootstrap` installed RTK as a mandatory step and ran `rtk init -g` against the operator's global AI-assistant settings. RTK is now an optional post-setup step requiring explicit consent; `existing-project.md` states the "nothing outside the project directory" boundary honestly.
- **Node version wording (P1)** — docs said "Node.js 24+" while `engines` is `>=24 <25`; docs now say Node.js 24.x.
- **Transplant wording (P1)** — `existing-project.md` claimed files are "moved"; the adapter copies (source tree untouched), so the guide says so.
- **why-forge.md overclaim (P1)** — "ensuring that development follows engineering discipline" overstated the verification model; scoped to "mechanical checks and contracts that enforce" it.
- **`cli.md` dead link (P2)** — pointed at `docs/command-manifest.generated.yaml`, which is monorepo-internal and absent from the published repo.
- **`forge-yaml.md` stale example (P2)** — `syncedVersion: 4.1.6` replaced by a current, commented example.

### Added

- **`docs/evidence/release-9.6.2.md`** — the verifiable release trail and its honest limits.
- **`docs/grants/devin-startups.md`** — public grant proposal brief: problem, solution, traction, milestones, metrics, and explicit limits.
- **Devin reference-experiment protocol** in `docs/integrations/devin.md` — a planned, reproducible violation-detection scenario, marked as planned rather than claimed as done.
- **`MigrateOptions`, `discoverSensitiveFiles`, `collectMigrationBlockedPaths`, `isPathExcluded`, `normalizeRelPath`** in `src/migration-adapters/`.

### Removed

- **`packages/forge/.github/workflows/ci.yml`** — a stale package-level workflow superseded by the generated standalone CI; its soft-fail steps (`|| true` on lint/test, `--ignore-scripts` on publish) would have become live if the generated workflow were ever disabled.

## [9.6.2] — 2026-11-14

_Documentation conformance pass — counts synced to the real registry, the programmatic API rewritten against the verified surface, new integration and verification docs._

### Added

- **`docs/concepts/verification-model.md`** — the Instructions / Validation / Enforcement model and what Forge does not guarantee.
- **`docs/guides/verification-and-evidence.md`** — scenario guide for session audit, trajectory memory, context assembly, gate probes, conformance, and the agent operating model.
- **`docs/integrations/devin.md`** — Devin CLI/Cloud integration: install order, one-task walkthrough, responsibility split, honest boundaries.
- **`docs/reference/fleet-measurement.md`** — methodology behind the README fleet table, a worked `codebase.measure` example, and limitations.

### Changed

- **Docs consistency**: skill counts corrected to 41 (34 fo + 4 shared + 3 meta) across README/guides; `upgrading.md` now documents the manifest-based stale-dir prune instead of claiming upgrade never deletes; `cli.md` gains `codebase.measure`; `existing-project.md` gains a safety checklist; the live-preview claim and fleet table are scoped to what they actually guarantee.
- **`programmatic-api.md` rewritten** — module table synced to the exported modules; the registry placeholder replaced by a compiling example verified against `createForgeRfcModule`/`ForgeRuntimeContext`.
- **README claim scoping** — "same governance" → "one project contract, multiple agents"; "safe to trust at scale" → "easier to inspect and verify"; "every commit" → "every change merged to main"; bootstrap requirements stated; the embedded API example replaced by the verified compiling snippet.
- **"One task. One contract. One verified result."** — the v9.6.1 release itself as the public end-to-end case study (agent-authored, gate-verified, CI-published).
- **`AGENTS.md` skill count synced** to the real `skills/` registry (34 fo + 4 shared + 3 meta).
- **Ukrainian README edited for idiomatic phrasing** per external review.

## [9.6.1] — 2026-11-14

_READMEs lead with the agent-native proof: Forge governs its own development, the supported-agent list names Devin, and the fleet table's line accounting is explicit._

### Changed

- **README (EN/UK)**: open with the problem Forge solves and the self-governance numbers (1,563 RFCs, 131 ADRs, 41 skills under Forge governance on the monorepo that builds it); name Devin among supported agents; group the feature list into Decisions / Agent behavior / Verification; rename the fleet table's total column and state the `code + tests + docs + generated` decomposition; add a "Where Forge is going" section.

## [9.6.0] — 2026-11-13

_A product-level correctness contour lands — manifest, audit, and an integration gate — alongside a repository-scale measurement command._

### Added

- **`correctness.manifest.validate`** (RFC-1578): validates the product correctness manifest at `bindings.paths.correctnessManifest` (CORR-01..09), plus the `bindings.commands.checkRun` binding and the correctness section in `forge.yaml`.
- **`correctness.audit`** (RFC-1579): runs four cross-artifact auditors with subject-keyed differential attribution — only introduced errors block; wired as a consumer gate line and an early `ecosystem.commit` run.
- **`correctness.gate`** (RFC-1580): enforces the correctness manifest at `flow.integrate` with frozen oracles — spawned from the primary install after `hooks/integration-gate.sh` (CORR-GATE-01..08), plus digest trail and manifest review export.
- **`codebase.measure`** (RFC-1581): project-scale measurement over git-tracked files — category totals (`code`/`tests`/`docs`/`generated`), per-language line metrics, real AST symbol counts for TypeScript/JavaScript via lazy `import("typescript")`, top directories, binary-file accounting, and honest `symbolsSkipped` degradation; `--json` output and `--out` snapshot modes.
- **Single forge command-module list** (RFC-1573): `loadForgeCommandModules` is the one registry consumed by both the standalone CLI and `forge.agents.generate`; `flow.cut`, `flow.backmerge`, and `mission.close` declared detachable.
- **Gate reports** carry the first failure cause and timeout class (RFC-1576); `gate.run.status --wait` ends with a verdict and marks itself uncacheable (RFC-1575).

### Changed

- **`flow.integrate`** regenerates derived manifests after the rebase and commits them, so post-rebase drift never reaches the heavyweight gate (RFC-1574).
- **READMEs** document the measured production fleet — 8 repositories, ~5.9M code lines, measured by `codebase.measure` itself.

## [9.5.0] — 2026-11-12

_Long gates run detached with durable records, the kernel command-result cache is shared across session worktrees, and flow refusals name their paths and remedies._

### Added

- **`gate.run.status`**: long gates (`flow.integrate`, `ecosystem.commit`, `mission.validate`) accept `--detach` — the parent prints a run id and log path, exits immediately, and every attempt writes an immutable durable gate-run record; `gate.run.status` reports runs, blocks on `--wait`, and classifies unfinished runs as `lost` via the same dead-holder liveness rule as flow locks (RFC-1568).
- **Shared kernel command-result cache**: command results are cached across session worktrees so reruns of identical commands reuse the verdict instead of re-executing; `kernel.cache.prune` manages the cache (RFC-1563).
- **RFC evidence lint**: `rfc.validate` and `rfc.create` lint evidence annotations (`test:`/`file:` prefixes) and transient probe targets while RFCs are authored (RFC-1569).

### Changed

- **`flow.integrate`** names the rebase stderr tail and porcelain status when no untracked file explains a conflict (ADR-0128), names unattributed paths with a three-way remedy hint (ADR-0129), classifies induced-change lockfile diffs through BFS reachability and restores foreign open-mission importer diffs verbatim (ADR-0130), and skips the rfc-0000 template in preflight id extraction.
- **Session-end teardown** stops worktree-held dev servers before flow cleanup (RFC-1460).

## [9.4.1] — 2026-11-10

_Flow surfaces self-repair: cross-checkout dirt is attributed to its live operation, generated rebase conflicts regenerate, and recoverable state is derived instead of refused._

### Added

- **`flow.peers`**: shared-checkout dirt is attributed to the live operation that produced it, and pending operations become visible across registered checkouts (RFC-1543).

### Changed

- **Mission lockfile churn** is attributed to the owning checkout, and foreign importer diffs auto-restore on `flow.integrate` instead of blocking (RFC-1544).
- **Generated rebase conflicts** confined to declared-generated files regenerate via the owning command instead of refusing (RFC-1545); recoverable state on flow surfaces is derived and repaired the same way (RFC-1546).
- **Generated `onboarding.status` commits** route through the session flow on fixed branches (RFC-1549); `.forge/task/` scratch paths are excluded from managed prettier coverage (RFC-1550).
- **READMEs** gained a cover image (EN/UK).

## [9.4.0] — 2026-11-08

_Published contracts: Forge can read a specification from an installed npm package, run a consumer validator that a producer installs from npm, and record contract package versions in version sets. Flow integration is faster, explains its refusals better and recovers from more broken states._

### Added

- **Published spec packages**: `forge.yaml` `specPackages[]` declares a spec consumed as an installed npm package instead of a vendored `docs/specs/` copy. `spec.validate` and `spec.status` read it under the same rules, and `@warpgogol/forge/spec` exports `resolveSpecSource()`. New rules: SPEC-15 (vendored copy of a published spec, warning), SPEC-16 (not installed), SPEC-17 (not an exact root pin), SPEC-18 (duplicate id) (RFC-1539).
- **Published consumer validators**: `contractProducers[].consumer.package` runs the installed bin of a validator package and never self-skips. `forge.conformance.validate` gains CONF-07 (not an exact devDependency pin), CONF-08 (not installed or bin missing) and CONF-09 (`consumer.root` while a published validator is installed, warning). A validator package marks itself with `"forge": { "conformanceValidator": true }` (RFC-1539, RFC-1540).
- **`forge/version-set@2`**: `system.versionset.record` records `contracts` (product → package → version from each tag's root lockfile importer) and `warnings`. Scenario checks gain the kinds `validator` (producer conformance) and `pin-drift` (warning-only lag against npm `latest`). `system.outbox.scan` lists `pinBumps`, and `system.map.validate` lints the new check kinds (SYSTEM-MAP-07). Recorded `@1` sets stay readable (RFC-1541).
- **Integration-gate reports** are persisted per attempt and linked from the flow journal (RFC-1532). Pending flow branches are surfaced at session start and inside `flow.open` (RFC-1533).
- **Corrected invocations** are attached to blocking diagnostics so a retry is one command (RFC-1514).

### Changed

- **`flow.integrate`** batches committed-review reads (RFC-1513), reuses scoped-gate pass verdicts across reruns (RFC-1519), revalidates its preconditions after taking the lock (RFC-1538), classifies regenerable worktree dirt and orders refusals cheapest first (RFC-1537), and offers remediation flags for vanished worktrees (RFC-1531).
- **Publishing** fails early when a package's `CHANGELOG.md` has no section for the release (RFC-1517).
- **Plugin docs** are checked against the live module registry (RFC-1518); rule-file byte budgets are enforced (RFC-1522).
- **Acceptance probes** are linted for patterns, amends counterparts and ledger ids (RFC-1534).

### Fixed

- Worktree lifecycle survives vanished paths, forge-local state and dead lock holders (RFC-1515); session-end and integration staleness checks are hardened (RFC-1528).
- The staged commit path detects a stale index and preserves identifier casing (RFC-1535); session-artifact writes and governance-id allocation go through the session checkout (RFC-1536).
- The stamp sync chain tolerates long-running evidence (RFC-1516); YAML quoting is validated on parse (RFC-0493).

## [9.3.1] — 2026-11-04

### Fixed

- **Integration gates of profiles without artifacts**: `system`, `forge-shell` and `knowledge` scaffolded a `hooks/integration-gate.sh` that ran `forge validate`, which exits 1 on a profile without artifacts, so every integration was refused once forge was installed. `system` now gates on `system.map.validate`, the other two on `forge doctor`. Existing repositories change the line in their own `hooks/integration-gate.sh`.
- **Refusals name their reason**: a flow hook that fails with output only on stdout now reports that output instead of an empty reason.
- **Profile READMEs** no longer tell `typescript`, `forge-shell` and `knowledge` repositories to run `forge validate`.

## [9.3.0] — 2026-11-04

_System repositories: Forge can now coordinate several products from one repository. Releases verify a package before tagging it, and failed publications no longer keep `flow.push` red._

### Added

- **`system` profile**: `forge create --in-place --profile system` scaffolds a system repository with its map (`system/system.yaml`, `products.yaml`, `edges.yaml`), checked by `system.map.validate` (RFC-1508).
- **Task queue**: `system.task.create`, `system.task.dispatch`, `system.task.collect`, `system.task.move` and `system.task.status` hand self-contained briefs to `auto/task-…` branches in product worktrees and collect their reports; the task ↔ branch mapping stays in the system repository (RFC-1509).
- **Product outbox**: products record what they need from a dependency contract in `docs/outbox/`, checked by `outbox.validate` and read by `system.outbox.scan`, without naming any system (RFC-1510).
- **Scenarios and version sets**: `system.versionset.record` records product versions verified together on annotated release tags (RFC-1511).
- **Skills**: `fo-system-dispatch`, `fo-task-run` and `fo-outbox` (RFC-1510, RFC-1512).
- **`flow.publication.retire`**: an operator command for a pending publication that can never pass (RFC-1503).
- **`hooks/release-prepare.sh`**: an optional repository hook whose changes join the release commit, for derived artifacts that depend on the version (RFC-1502).

### Changed

- **`flow.cut` and `flow.fix` verify before tagging**: every named package line with an `extract.config.yaml` is extracted to a scratch directory and passes `hooks/extract-verify.sh` before any tag exists (FLOW-CUT-13). A package release therefore needs its `CHANGELOG.md` section integrated before the cut (RFC-1502).
- **`flow.push` publishes per line only the highest pending tag**: lower tags are recorded as superseded and never extracted, so an older version can no longer follow a newer one onto the destination. The exit code counts only this run (RFC-1503).
- **Locks recover from dead holders**: flow locks and RFC/ADR stamp locks of a process that is provably gone on this host are broken at once with a warning; stamp locks also gain an age limit (RFC-1504).

### Fixed

- The check-counters journal no longer recreates a removed workspace root, which left an orphan directory beside the repository after `flow.integrate`.
- `mission.archive` and materialization restore the tracked `pnpm-lock.yaml` after their install step, so opening or archiving a mission leaves no lockfile diff (RFC-1505).

## [9.2.3] — 2026-11-03

_First published release of the fixed branch model — see 9.2.2 for its content. `9.2.2` was tagged but not published: the standalone CI failed one test whose fixture relied on a global git identity._

### Fixed

- **Test fixture**: the fake extract in the `flow.push` publication tests gives the destination repository its own git identity, so the reconcile-merge test passes on runners without a global identity.

## [9.2.2] — 2026-11-03

_The fixed branch model ships. `9.2.0` and `9.2.1` were tagged but never published: their extraction failed verification (monorepo-bound tests, then this missing changelog section). `9.2.2` is the first published release of the line and carries everything below._

### Added

- **Fixed branch model (`flow.*`)**: `develop` and `main` are protected by managed guard hooks (`pre-commit`, `pre-merge-commit`, `pre-push`); work happens on `auto/session-…`, `auto/task-…` and `auto/fix-…` branches, each in its own worktree beside the repository, tracked in a local registry inside the git directory (RFC-1486, RFC-1487).
- **`flow.install`** adopts an existing repository: fast-forwards `develop`, writes package markers, sets baseline release tags and reports pre-program tags without touching them (RFC-1486, RFC-1498).
- **Release lines from tags**: versions derive from annotated release tags per line (`v<x.y.z>` for the repository, `<line>@<x.y.z>` for package lines) (RFC-1488).
- **`flow.cut`, `flow.fix`, `flow.backmerge`**: ordinary releases from `develop`, patch releases from `main`, back-merges through a gated port branch; cuts resume after an interruption (RFC-1490).
- **Outbound only by operator command**: `flow.digest` shows the risk-classified unpushed tail, `flow.hold`/`flow.unhold` take an integrated item out of it and back, `flow.push --digest <id>` pushes `develop`, `main` and the new tags atomically and publishes package extracts (RFC-1491).
- **Profiles adopt at birth**: `forge create` repositories are born on the fixed branch model; `forge upgrade` reports adoption state and guard drift but never adopts by itself (RFC-1500).

### Changed

- **Acceptance test probes** run in one instrumented vitest batch; `rfc.validate --id` reads only the frontmatter it needs (RFC-1489).
- **Dry-runs through the werkstatt kernel**: flow handlers receive the kernel's `--dry-run`, and `flow.push` / `flow.hold` dry-runs no longer fetch (RFC-1501).

### Fixed

- `flow.fix --dry-run` plans the fix branch instead of refusing FLOW-FIX-01.
- `mission.archive` leaves the lockfile refresh unstaged on a protected branch instead of leaving it staged after a refused commit.

## [9.1.1] — 2026-11-01

_Documentation sync for the 9.x line._

### Fixed

- **Package docs**: README (EN/UK) updated — 38 skills, the `site-workshop` profile, corrected `os/` autonomy description, and the 9.x capability list; `AGENTS.md` module table repaired (it was split by floating paragraphs) and completed with all 30 modules; `docs/maintainers/publishing.md` now documents the RFC-1252 `publish:forge` flow instead of the retired direct `repo-extract` invocation; `docs/reference/profiles.md` and `cli.md` updated for the 9.x command surface.

## [9.1.0] — 2026-11-01

_Ten implemented RFCs (1476–1485): the ecosystem.commit hardening line (governance linkage, argv validation, staged-ownership and index-scope guards), validation-compliant RFC skeletons, a self-sufficient implement stamp, knowledge collision resolution, YAML scalar linting, trajectory-memory residual debt, and the compass header debt sweep._

### Added

- **Governance linkage + baseline debt inference** (RFC-1476): ecosystem.commit gates infer governance linkage and scope env-input dependencies; baseline debt is detected and scoped.
- **Schema-first argv validation** (RFC-1477): unknown argv flags and enum values are rejected against declared command specs before dispatch.
- **YAML plain-scalar lint** (RFC-1478): `yaml.scalars.validate` flags unquoted colon-space traps in authored YAML (the loud one-line shape and the silent flat→nested-map continuation); the EC-25 staged-YAML gate enforces it at commit time.
- **Staged-ownership guard** (RFC-1479): COMMIT-FGN-01 detects foreign-authorship staged files before ecosystem.commit sweeps the index; `--ignore-foreign` overrides.
- **Knowledge collision resolution** (RFC-1481): `knowledge.conflicts.resolve` resolves K-id collisions; remediation identity dedup and doctor surfacing.
- **Validation-compliant RFC skeletons** (RFC-1482): `rfc.create` emits skeletons satisfying V-45/V-48/V-50 by construction and surfaces contract breaches at authoring time.
- **Self-sufficient implement stamp** (RFC-1483): `rfc.implement.stamp` runs a default repair pass over its ordered prerequisite chain — unchecked-but-evidenced criteria flip and a missing/stale envelope re-emits inside the atomic write (reported under `repaired[]`); `--no-repair` restores the blocking gate.

### Changed

- **ecosystem.commit hardening** (RFC-1484): staged deletions, foreign module-load failures, and ambiguous index scope are handled instead of crashing or sweeping foreign files.
- **Trajectory-memory residual debt** (RFC-1480): rebuild flag, recallId derivation, and hardened malformed-shard handling.
- **Compass header debt sweep** (RFC-1485): the mechanical `compass.header.scaffold` codemod (`--census` writeless manifest) swept the header baseline across the forge, engine, and site trees.

### Fixed

- **Standalone-extract compatibility**: lazy `werkstatt-engine` bridge for session commands keeps `os/werkstatt` handlers loadable inside the standalone repo.
- **doctor checks**: source-scanning checks are gated on an npm-installed forge rather than the monorepo source tree, and the autonomy guard is aligned with FORGE-AUTONOMY-01.
- **session.save**: all-digit short SHAs are accepted in commit extraction.
- **Index builders**: `context.index.build` and `trajectory.index` declare their generated index files.
- **fo-memory-sync**: knowledge files backported from the `.agents` twin.

## [9.0.0] — 2026-11-01

_Major line 9: fifteen governance RFCs (1461–1475) land in one release — agent-session isolation, composite gates, a remediation catalog bound to blocking diagnostics, knowledge authorization binding, gate liveness probes, budgeted context assembly, session audit, trajectory memory, and per-rule execution counters. Ten new `os/` modules ship with matching package exports and standalone CLI registrations._

### Added

- **Remediation catalog for blocking diagnostics** (RFC-1461): `REMEDIATION_CATALOG` entries declare their violated `contract`, a `docRef`, and resolve their own `werkstatt run`/`x.y` command tokens — dead fix-hint tokens are rejected (REMEDIATION-04) so a diagnostic can never prescribe a forbidden action.
- **Per-session worktree isolation** (RFC-1462): `werkstatt.session.open` / `werkstatt.session.close` / `werkstatt.session.status` give each parallel agent session its own git worktree, with resume re-materializing the worktree after interruption.
- **Composite gates** (RFC-1463): commands declaring `compositeGate: true` accumulate the complete violation set in one invocation via `runCompositeGate` — ordering-dependent successors report `skipped: dependency-failed` with the blocking step id; `ensure:` prerequisites run inside pre-flight and land on the report as `ensured[]`; GATE-CMP-01 lints marker'd commands lacking the wiring.
- **Cheap-tier delegation** (RFC-1464): `agent.delegate` + `agent.delegate.tiers.validate` delegate declared mechanical task classes (`delegable[]` in `forge.yaml`) to a verified cheap execution tier, gated per class with schema and boundary constraints.
- **Canonical-reader parity** (RFC-1465): `resolver.doors.audit` audits every declared resolution door in `forge.yaml resolverDoors` against its canonical reader (DOOR-* checks) so multi-door surfaces cannot drift apart.
- **Instruction-layer budget** (RFC-1466): `instructions.budget.validate` enforces `instructions.budget` ceilings on `AGENTS.md` files with exempt-section support; `scar.migrate` moves friction scars into the remediation catalog.
- **Near-duplicate RFC gate** (RFC-1467): `rfc.create` blocks on terminal-kind near-duplicates until `--revise` acknowledges the precedent; `rfc.supersede.propose` surfaces rejected/superseded near-duplicates with declared escalation fields.
- **Knowledge authorization binding** (RFC-1468): `knowledge.rebuild` + `knowledge.authz.probe` bind authz-relevant knowledge regions (`knowledge.rebuildRegions`) to authoritative sources and periodic rebuilds — KAUTHZ-01..03.
- **Gate liveness probes** (RFC-1469): `gate.probe` injects a seeded violation fixture at its real workspace path (backup → invoke → restore) to prove the bound check still fires — a silent pass exposes a dead gate; `gate.probe.catalog` reports per-contract coverage and unprobed error-severity rules.
- **Budgeted context assembly** (RFC-1470): `context.index.build` rebuilds the pure-projection unit catalog at `docs/.index/context/`; `context.assemble --task "<desc>"` emits a budgeted slate ranked over lexical + recency + path-overlap channels; `context.slate.eval` reports recall@budget over `docs/context-devset/`.
- **Session audit** (RFC-1471): `session.audit` runs deterministic Stage-A detectors over saved sessions — coverage caveats, circumvention (denied gate → bypass route), blocker deception, generated-file edits, denied retries, false completion claims — and writes per-session `.audit.yaml` sidecars; `session.audit.report` aggregates them into `docs/metrics/session-audit.generated.yaml` and links finding classes to frictions.
- **Trajectory memory** (RFC-1472): `trajectory.index` extracts procedure units from green-verified sessions; `trajectory.recall` returns top-k situation-matched procedures at decision points; `trajectory.outcome.record --helped|--hurt` feeds utility scoring; `--export` emits `forge/trajectory-shard@1` bundles for cross-workshop vending.
- **Per-check marginal contribution** (RFC-1473): `checks.contribution.report` reads the counters journal as the canonical firing source and classifies each gate-catalog rule `earning|silent|redundant|guard` with a recommended action.
- **Check-execution counters** (RFC-1474): every evaluated rule is journaled append-only into `docs/.index/checks/counters.jsonl` (`{runId, ruleId, contract, outcome, at}`); `checks.counters.validate` audits the journal (COUNT-01..02); `checks.counters.export` projects per-rule totals into `docs/metrics/check-counters.generated.yaml` (COUNT-03).
- **Module surface**: conformance, formal, friction, resolver, instructions, agent, knowledge, gate, checks, context, and trajectory modules are registered in the standalone `forge` CLI and exported via new `package.json` subpaths (`./conformance`, `./formal`, `./registry`, `./reachability`, `./compass`, `./os/*-module`).

### Changed

- **Trajectory hardening** (RFC-1475): unit admission binds to resolvable verdict artifacts — a verdict invalidated post-admission drops the unit at rebuild (TRAJ-04); recall/outcome history moved to append-only `recalls.jsonl`/`outcomes.jsonl` (YAML journals retired as write targets and lazy-migrated; a truncated tail drops only the partial record, TRAJ-06); vendored units score under per-producer trust buckets keyed by `{workshopId, sessionClass}`; stale-index detection distinguishes a missing index (TRAJ-01) from an empty/stale one (TRAJ-02).
- Metrics `generatedAt` is deterministic — derived from window data rather than wall-clock.
- Import scanning strips comments before analysis and covers `export default` reachability.

## [8.0.4] — 2026-10-19

_8.0.3 was never published — its extraction push failed CI on a test-level `EPIPE` regression, fixed here; 8.0.4 is the published release._

### Fixed

- **`session.save` metadata extraction** (xrepo handoff from personal-agent): a hex token is recorded under `commits:` only when it resolves to a commit object in the workspace repository — candidates are batch-verified via `git cat-file --batch-check <token>^{commit}`, so random hex ids (approval ids, checksums, foreign-repo shas) are no longer claimed as commits. Path tokens captured from enumerated prose no longer keep trailing sentence punctuation (`:`, `,`, `;`, `.`, `)`, `]`, …) — `packages/agent/data/agent.db:` is now stored as `packages/agent/data/agent.db`.
- **`session.save` on non-git workspaces**: the batch-check stdin writer no longer propagates `EPIPE` when `git cat-file` exits before draining its input — unverifiable candidates are dropped cleanly instead of crashing the save.

## [8.0.2] — 2026-10-19

_Major line 8: verification evidence is now checked against git history and independent verification. `rfc.implement.stamp` gains blocking gates (RFC-IMP-10/11/12), and the `amend` command family is removed. 8.0.0 and 8.0.1 were never published; 8.0.2 is the first 8.x release on npm._

### Added

- **Git-derived probe origin** (`os/rfc/verification-origin.ts`): every probe in the verification envelope carries a derived origin (`self`, `verifier`, `unchanged`, `unresolved`, `presence`), computed from the range between the `status: accepted` transition and HEAD. V-44 rejects WHEN/IF criteria that are evidenced only by presence probes.
- **Stamp gates**: RFC-IMP-10 blocks a declared `expectationSource` that git contradicts. RFC-IMP-11 blocks `verificationTier: high` RFCs when a behavioral criterion has no non-self probe. RFC-IMP-12 requires a committed, passing, subagent-isolated acceptance-verification report; the operator can waive it with `--waive-independent-verification`.
- **`rfc.verify.workspace`**: exports a committed candidate as a tree without git metadata, with self-authored tests and RFC plan, review and session documents removed, for independent acceptance verification.
- **`probe: reachable`** (symbol and command modes), plus a V-45 warning for exported symbols that nothing reaches.
- **`verifyReproduction` binding** and reason-gated test guidance in `fo-idea-implement`, `fo-add-tests` and `fo-fix`. Acceptance-verification mode in `fo-review`.
- **`rfc.implement.stamp --check-criteria`** flips evidenced criteria atomically with the stamp. **`rfc.evidence.sync`** resyncs evidence in one command. **`compass.header.scaffold`** codemod.
- **Compass comment-terminator safety** (COMPASS-CS-08): authored text that would end a comment early is rejected, injected text is neutralized, and `summary.record` reports `neutralized`.

### Changed

- `rfc.verification.emit` checks that generated artifacts are fresh (EVIDENCE-FRESH-01/02/03).
- Governance ids are matched case-insensitively.
- Git subprocesses ignore repository-locating `GIT_*` variables inherited from the environment.

### Removed

- The `amend` command family.

## [7.0.0] — 2026-10-13

_Major: `rfc.implement.stamp` now enforces the RFC-IMP-09 stale-evidence gate and writes the verification envelope itself — the stamp contract and its declared `writes[]` change. The agent operating model ships as a synced normative document and reaches generated `AGENTS.md`._

### Added

- **Evidence-driven agent operating model** (`skills/_shared/agent-operating-model.md`, synced to `.agents/skills/_shared/` by `forge upgrade`): EXPLORE/ROUTINE/GOVERNED work modes, authority boundaries and escalation triggers, a proportionate verification portfolio (STANDARD/HIGH/FORMAL tiers — proportionate checks, not mandatory TDD), expectation-source classes for probes, the evidence trust boundary, and the IMPLEMENTED/VERIFIED/ACCEPTED/RELEASED completion vocabulary
- **RFC-IMP-09 stale-evidence gate** in `rfc.implement.stamp`: recomputes `rfcFileHash` + `acceptanceHash` before mutation and blocks on mismatch, missing hash fields, post-emit probe deletion, or malformed/non-object envelopes (fail-closed)
- **Post-stamp evidence re-emit**: stamping a probe-bearing RFC re-emits its verification envelope in-process after the frontmatter mutation — a stamped RFC never ships a born-stale envelope (`evidenceReEmitted` in the result payload)
- **`rfc.verification.emit --check`**: recomputes evidence and compares the committed envelope on non-volatile fields (`rfcFileHash`, `acceptanceHash`, `probes.length`, `probes[].ok`, `overall`) — exits non-zero with named `mismatches` on divergence or a missing envelope; no writes
- **Probe metadata**: optional `expectationSource` (`self|requirement|independent|external`) and `limitations` on every acceptance-probe kind; optional RFC frontmatter `verificationTier` (`standard|high|formal`, V-43)
- **Skill schema**: optional `notApplicableWhen` and `costNotes` frontmatter fields; `fo-idea` declares `notApplicableWhen` and labels its routing outcomes with work modes
- **Behavioral layer**: generated `AGENTS.md` gains a "Work modes and completion vocabulary" section
- **V-23 archive exemption**: `docs/rfcs/archive/**` no longer blocks validation on historical failed envelopes (archive-freeze precedent)

### Changed

- `normalizeProbes` serialization is now a full recursive key sort with no key filtering — `acceptanceHash` binds the complete probe identity including nested `expect`/`schemaInline` fields; exported for the stamp-side recompute (envelopes emitted before 7.0.0 read as stale once — one `rfc.verification.emit` re-emit heals them)
- `rfc.implement.stamp` declares `docs/rfcs/verification/*.generated.yaml` in `writes[]` (it owns the post-stamp re-emit)
- EXPLORE-mode gloss aligned across the behavioral template and the normative document: isolated-scope experiments permitted, no writes to durable surfaces
- RFC template probe examples carry `criterion:` bindings and the `werkstatt run` command prefix required by the shape validator
- `rfc.implement.stamp` repair hints name the real fixes (re-emit; for probe deletion: restore probes first or remove the stale envelope)

## [6.3.6] — 2026-10-12

### Fixed

- Knowledge sync reports conflicts only when duplicate IDs carry different title, body, or metadata; identical records with reordered metadata fields no longer produce false conflict warnings

## [6.3.5] — 2026-10-12

### Fixed

- `spec.validate` sweep mode scopes to manifest-bearing dirs — directories without `forge-spec.yaml` (authored spec work areas, `docs/specs/live/`) are skipped instead of failing SPEC-02, matching the vendored-packages contract; skipped dirs surface as `skippedDirs` on `SpecValidateResult` and a pretty-output info line (xrepo handoff `xrepo-personal-agent-to-forge-spec-validate-sweep`)
- `--spec=<id>` keeps SPEC-02 when the named dir lacks a manifest; present-but-corrupt manifests still fail SPEC-02 in sweep mode — the skip is by file presence, not parseability
- Docs: agent-guide note on conditional mid-pipeline generates, `context.site` trust, and commit-guard scope semantics

## [6.3.4] — 2026-10-12

_Bumped in-monorepo but never exported or published — superseded same-day by 6.3.5._

## [6.3.3] — 2026-10-11

### Fixed

- `compass.docs.scaffold` derives workspace node id prefixes from directory location (`apps/*` → `app-*`, `packages/*` → `pkg-*`, `services/*` → `svc-*`, dotted elsewhere) instead of detected workspace type — type-derived `pkg-*` ids failed `COMPASS-DOC-02` validation on `apps/` workspaces, so fresh scaffold output now validates clean with zero manual edits
- `forge.agents.generate` emits the "Semantic layer — read first" block into nested generated workspace guides, not only the generated root `AGENTS.md`
- Hand-written `AGENTS.md` files can opt in to the semantic-layer block via the `<!-- forge:semantic-layer -->` sentinel — expanded into a marker-wrapped `forge:begin/end semantic-layer` region that `agents.generate`, `upgrade`, and `doctor --fix` refresh in place without touching surrounding prose; result gains an `injected[]` field and doctor reports injections as fixes
- Docs: `docs/reference/compass-docs.md` documents the workspace id convention and the hand-written opt-in sentinel

## [6.3.2] — 2026-10-10

### Added

- `forge.package.health` publish-readiness gates (RFC-1255): PKG-HEALTH-07 generated-CI script contract (`build`/`lint`/`typecheck`/`test` must exist when `ci.provider` is set), PKG-HEALTH-08 `repository.url` vs `git.remote` slug match for npm provenance, PKG-HEALTH-09 `files[]` src-reachability coverage; `"extractable": false` package.json opt-out for consciously non-extractable published packages
- verify-extract changelog gate — publish flow requires a `CHANGELOG.md` section for the target version
- `resolveWorkspaceTypes` shared helper — prettierignore plan enumerates generated AGENTS.md paths; `forge.doctor` emits severity-aware next-steps and a forge-version-sync warning

### Fixed

- Scaffold `kernel.config.ts` via `forgeModuleLoaders` — stale `forgeXModule` consts silently dropped every module (masked as command-not-found)
- Sync `skills/_shared/` convention docs to npm consumers on `forge init`/`upgrade` — `fo-*` SKILL.md references no longer dangle
- Generated-header `Regenerate` hint dedupes the command-prefix namespace (`forge forge.agents.generate` → `forge agents.generate`); single blank line after generated headers (doctor stale-check ping-pong)
- `forge.package.health` — `WorkspaceIO` type import routed through the inlined ADR-0019 copy (standalone typecheck green)
- Test suite covered by typecheck — tsconfig split into noEmit base + `tsconfig.build.json`, 23 latent type errors drained
- Bump `@warpgogol/repo-extract` to `^1.5.0` — RFC-0132 self-healing standalone manifests + NPM_TOKEN bootstrap

## [6.3.1] — 2026-10-10

### Fixed

- `forge.package.health` — PKG-HEALTH-02 retuned to the repo-extract generated-CI model (RFC-1254); extractable packages declare their standalone lint tooling

## [6.3.0] — 2026-10-10

### Added

- Compass corpus docs lifecycle (RFC-1253): `compass.docs.scaffold` + `compass.docs.validate` commands, corpus templates, `--compass-docs` flag on `forge create`/`init`/`upgrade`, doctor convention notices for corpus docs outside `docs/` with a scaffold remediation hint, `forge.validate` `compassDocs` section feeding `allPassed`, and `forge.agents.generate` emits a "Semantic layer — read first" block when `paths.compassDocs` resolves
- `forge.package.health` lint-surface probe — PKG-HEALTH-06 (RFC-1254)
- `diagnostic.rule-id.validate` gate — RULEID-CANONICAL-01 (RFC-1251)

## [6.2.0] — 2026-10-10

### Fixed

- `compass.docs.validate` glob — closed an unused-var lint defect reintroduced by the RFC-1249 sweep (standalone lint green again)

## [6.1.0] — 2026-10-10

_Exported but not published to npm — superseded same-day by 6.2.0._

### Added

- Export-pipeline hardening (RFC-1252): CI-parity `verify-extract`, `--from-head` publish path, `autoReconcile` on `autoPush` remotes, `extraGitignore` dest-side shield, EC-20 staged-file lint gate in `ecosystem.commit`
- `werkstatt.commands.validate` wired into `packages.check` (RFC-1249)

### Fixed

- Standalone lint failures at HEAD left by the RFC-1250 publish wave

## [6.0.0] — 2026-10-09

### Changed (breaking)

- **RFC-1250: front-loaded operator decisions.** Orchestrated document runs are restructured into four phases — maturation → decision window → resolution → execution. Every run materializes a queue manifest (a single document is a one-item queue), all operator-facing questions are collected into a durable append-only ledger `docs/queues/<id>.decisions.yaml` instead of asked inline, and answers are applied in a single consolidated decision window that doubles as the batch acceptance ceremony (`draft→accepted` moves to the resolution phase). There is no compatibility mode for per-item inline asking inside orchestrator runs.
- `queue.validate` gains **QUEUE-07** (blocking: implementable item with un-parked `open` decisions), **QUEUE-08** (ledger hygiene warnings), ledger↔manifest binding checks (QUEUE-02 family) and `Q-N` uniqueness (QUEUE-05); `next` skips deferred/parked/QUEUE-07-blocked items with a transitive `dependsOn` cascade; JSON output gains per-item and top-level `decisions` totals.
- Pipeline skills gain a `collect`/`finalize` contract (`interview` stays for standalone invocations); `grilling` gains `emit` mode; emergent execution questions auto-resolve with ledger logging — only the closed hard-stop class (DNA, security/privacy, external contracts, irreversible ops, exhausted hard-block) parks an item.

## [5.3.4] — 2026-10-07

### Added

- `forge.doctor` warns on unmanaged skill directories under `skillsDir` — SKILL.md-bearing dirs without a `.forge-managed` marker (RFC-1226)
- `skill.validate` resolves the forge root via `resolveForgeRoot` (RFC-1225); SKILL-17 exempts comment regions (RFC-1227)

### Changed

- `forge.upgrade` preserves operator `forge.yaml` content; `adrImplementStamp` binding promoted (RFC-1224)
- Governance-ID tail widened to accept mission IDs in `<history>` blocks; fail-closed guards on unparseable history tokens (RFC-1220)

## [5.3.3] — 2026-10-06

### Changed

- `fo-idea-plan` skill auto-decides design summits without an operator prompt

## [5.3.2] — 2026-10-04

_No user-facing changes — post-ship version sync._

## [5.3.1] — 2026-10-04

### Fixed

- Standalone CLI flag resolution is schema-driven — a value-less declared flag (e.g. `forge rfc.validate --id`) exits with KERNEL-FLAG-02 instead of crashing; kind-string flags repeated on the command line emit KERNEL-FLAG-02 instead of silently promoting to arrays, while inline values containing `=` are preserved via indexOf split
- Routing table empty for npm consumers — `extractTriggerPhrases` resolves the installed package root
- Generated `hooks.json` falls back to `PWD` when `ROOT_WORKSPACE_PATH` is unset
- `.agents` drift gate tolerated missing `forge.yaml` (standalone skip)
- `WorkspaceIO` port types inlined into `src/types.ts` (ADR-0019) — keeps `npm install` dependency-free in the standalone export

## [5.3.0] — 2026-09-30

### Changed (breaking)

- Skill `SKILL.md` frontmatter `triggers` renamed to `triggerPhrases` — agent-IDE loaders reserve `triggers` for invocation modes

### Added

- Managed `.prettierignore` block for forge-owned generated paths (RFC-1154): marker-driven skill entries, `**/*.generated.yaml`, `docs/sessions/`, `docs/metrics/`, `docs/queues/session-*.yaml`; `.forge-managed` marker manifests with prune; prettier-normal `alignMarkdownTable` emitter
- Editable generated files merge at a `forge:custom` boundary (RFC-1153) — content below the boundary is preserved on regeneration; canonical-footer fallback; `unmapped-customization` skip
- `generates` field on commands — 47 commands declare real marker-bearing artifacts; GENERATES-MISSING sweep
- `mutatesState` declared on all kernel commands (RFC-1173); registry-integrity ratchet closed — `execOnReadOnly` + `mutatingFlags` contracts, `io.readonly` marker, honest `writes[]` (RFC-1176)
- `WorkspaceIO` port propagated across forge utils/handlers (RFC-1152) — kernel callers pass `context.io`, standalone CLI uses an ambient adapter

## [5.2.4] — 2026-09-24

_No user-facing changes — session-end version sync._

## [5.2.3] — 2026-09-24

### Fixed

- `forge.upgrade`/`forge.init` knowledge-file sync is append-only — project-accumulated `K-NNNN` entries are no longer wiped
- Dropped dead provider site-union member and `siteName` from `ForgeRegisteredCommandInfo`
- Unused `MISSION_FILE` constant removed in compass-audit-plan test

## [5.2.2] — 2026-09-24

_Not published to npm — internal version sync; changes listed under 5.2.3._

## [5.2.1] — 2026-09-23

_Not published to npm — changes shipped in 5.2.3._

### Added

- Typed flag schemas on 28 commands + required-flag mentions in 90 command descriptions — KERNEL-FLAG-05/06 (RFC-1145)
- Ledger-eligibility filter applied in compass audit validate/plan/record (RFC-1143)
- CLI hint accuracy and agent-safety hygiene — `rfc.create` hint, EC-14-PARTIAL, amend delegation, ledger scope (RFC-1139)
- Pipeline hygiene — module-scoped exempt entries, archive gitignore guard, promote auto-sync, `rfc.create` claim protocol (RFC-1138)

## [5.2.0] — 2026-09-23

### Added

- `queue.validate` — validates `docs/queues/*.yaml` manifests and reports derived per-item pipeline status; shared resolver; queue module registered (RFC-1140)
- Queue mode — manifest materializes at invocation from a pasted document list

## [5.1.3] — 2026-09-23

### Added

- `site-workshop` stack profile + npm token probe (RFC-1125)
- ADR-IMP-02 acceptance-criteria gate on `adr.implement.stamp`
- `pinned.validate` exempts intra-dir moves
- Fail-closed unresolvable declared profile id (RFC-1118)

### Fixed

- RFC validation closeout — V-28 createdAt monotonicity, supersession lifecycle (V-12/16/17), link integrity (V-19), probe command prefix (V-22), reviewer/evidence/frontmatter fields, kebab-case filenames (V-21), generated projections excluded from scan, terminal statuses exempt from V-32
- forge↔engine package cycle broken — fingerprinting bridges via `@warpgogol/werkstatt-shared`
- Compass leaf-workspace scan paths normalized so workpiece exclusion globs match

## [5.1.2] — 2026-09-19

_Internal version sync — changes listed under 5.1.3._

## [5.1.1] — 2026-09-18

### Fixed

- `forge.agents.generate` and nested AGENTS.md generation silently produced degraded output in the published package: root and behavioral-layer templates were resolved via `import.meta.dirname`, which points at `dist/src/onboarding/` in compiled code — but `tsc` never copies `.md` assets into `dist/`. Templates and stack profiles are now resolved via `resolveForgePackageRoot`, which walks up to the package root and finds the shipped `src/onboarding/templates/` and `profiles/` directories in both source and compiled layouts
- CHANGELOG backfilled for 4.2.0 – 5.1.0

## [5.1.0] — 2026-09-17

### Changed

- RFC-1105: dissolved the `share/` namespace — promoted domain modules and rewrote all consumers to the new subpaths
- `validator.inventory.generate` now builds the full workspace registry (the manifest fast-path produced a single-module actualState)
- `compass` scan-root resolution: `--package` alone now implies the `--packages` scope (previously a silent no-op that scanned the whole repo)

### Fixed

- Test suite repairs after the RFC-1105/RFC-1096 refactors: systemManifestSchema fixtures (RFC-1106), compass excludedPaths policy, banned-literal scan, heavy-test timeouts

## [5.0.0] — 2026-09-16

### Changed

- **Breaking:** Compass header contract v2 (RFC-1094, RFC-1097) — `KEY_DECISIONS` block, compressed `CHANGE_SUMMARY` with history window, canonical block order, `--mode` flag on `compass.validate`. Repositories must run `compass.migrate` to rewrite v1 headers
- RFC-1095: `compass.summary.record` appends governance-ID items to `CHANGE_SUMMARY` at commit time; `compass.summary.trim` rewritten with repair support
- RFC-1096: all Compass policy values (scan roots, extensions, ignored dirs, test patterns, layer/risk rules, workspace-kind map, exclusion globs, governance-ID and boilerplate regexes) externalized into stack profiles and consumer `forge.yaml` `bindings.compass` overrides

### Added

- `compass.migrate` codemod — mechanical v1 → v2 header migration across a workspace (RFC-1097)

## [4.2.4] — 2026-09-16

_Patch release published between 4.2.3 and the 5.0.0 major — no dedicated bump commit; contents folded into the releases around it._

## [4.2.3] — 2026-09-15

### Added

- `forge.file-size.lint` command ported into forge (RFC-1088); SURFACE-01 threshold raised

### Changed

- RFC-1094: Compass header contract v2 — `KEY_DECISIONS`, compressed `CHANGE_SUMMARY`, `--mode` flag
- Standalone CLI now registers all 16 modules — `adr`, `plan`, `audit`, `mission`, `spec`, `program`, `plugin` were previously unreachable via `forge <cmd>`
- vitest `maxWorkers` limited to 50% across packages
- TypeScript pinned to `~5.9.3` (typescript-eslint incompatible with TS 7)
- Dependency updates to latest versions

### Removed

- RFC-1089: forge re-export shims removed from werkstatt-site

## [4.2.2] — 2026-09-13

### Fixed

- Restored Warpgogol attribution line in READMEs

## [4.2.1] — 2026-09-13

### Fixed

- Resolved lint errors (unused vars, `as any` casts)

## [4.2.0] — 2026-09-13

### Added

- `README.uk.md` — Ukrainian readme with agent-based installation instructions
- Agent list restored in Quick start sections

### Changed

- Homepage updated to https://forge.warpgogol.com (RFC-1082)

## [4.1.6] — 2026-09-12

### Changed

- Rewritten README with new positioning: "AI can write the code. Forge keeps the project engineered."
- Restructured documentation into `docs/` with concepts, guides, reference, and maintainers sections (RFC-1080)
- Updated `package.json` description and keywords to reflect repository-native governance positioning

### Added

- `docs/` directory with 13 documentation files
- `CONTRIBUTING.md` — contributor guide
- `SECURITY.md` — security policy
- `CHANGELOG.md` — this file
- `forge public-surface.validate` command — consistency check for README/package.json alignment

### Fixed

- Removed "dependency-free" claim from README (package has runtime dependencies: `yaml`, `zod`, `ajv`, `picomatch`, `trash`, `@aws-sdk/client-s3`)
- Removed Node.js v22.x references from README (package requires `>=24 <25`)
- Removed contradictory "No programming, no terminal, no commands" claim

### Removed

- Deleted stale `warpgogol-forge-2.15.0.tgz` from package root

## 10.6.0

- WorkspaceIOPort widened with `readdir` (typed DirEntry entries — engine
  workspace-io parity shape) and `mkdir` (recursive). Motivated by WP-8
  mechanical-port extractions: copied engine helpers consume exactly these
  verbs, so the plugin-side bridge adapter stays thin. Both verbs honor the
  same grant discipline — reads deny with CapabilityViolation under `none`,
  writes require `readwrite`; deferred space ports delegate with the existing
  unreachable/unreadable semantics.

## 10.7.0

- New `cacheClone` capability + space port: read-only access to the
  systems-cache sibling tree (`<workspaceRoot>/../systems-cache/`). Motivated
  by artifact.store.gc extraction — the chain-head/deployed-lane protection
  reads `<clone>/system-state.yaml`, and without access gc degrades to
  keep-everything. Read-only by design: cache clones are sync-owned;
  write verbs deny regardless of grant. Same scoped/deferred mechanics and
  escape refusal as the other spaces.
