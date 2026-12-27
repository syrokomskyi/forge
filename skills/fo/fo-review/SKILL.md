---
name: fo-review
description: Cross-session fitness check of a code diff against Forge standards — DNA, forward-only, Compass, agent clarity, pragmatism. The code analogue of fo-idea-audit. Use when another agent produced code.
invocation: user
category: fo
concerns: read-only
dependsOn: ['my-preferences']
languagePolicy: ref(PREFERENCES.md)
bindings:
  requires: [commands.validateRfc]
  optional: [paths.invariantsFile, paths.compassDocs]
triggerPhrases: ["проверим всё ли сделали правильно", "проверь изменения", "review this session", "review this code diff", "check code against Forge standards"]
---

<!--
<MODULE_CONTRACT>
<purpose>fo-review skill — Cross-session fitness check of a code diff against Forge standards — DNA, forward-only, Compass, agent clarity, pragmatism. The code analogue of fo-idea-audit. Use when another agent produced code.</purpose>
<non-goals>
  <item>Do not execute skill logic — this document instructs agents; it is not runnable code.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
<item>RFC-0048: mechanical review dispatch — rfc.review.dispatch receipts, no hand-rolled OpenCode invocation, receipt-bound fallback truth</item>
<item>RFC-0081: reviewer selection order — mechanical dispatch first, justified platform-native, closing-evidence rule</item>
<item>RFC-0046: machine-canonical findings — forge/review-findings@1 schema, producer discipline, verdict consistency</item>
<item>RFC-0087: severity-aware closure — forge/review-findings@2, deferred observation capture, warning non-final</item>
<item>RFC-1250: review wave — QUEUE-07 gates un-parked opens only, ledger binding checks, fail-closed loader

REVIEW-RFC-1250-01 findings: QUEUE-07 no longer fires on parked entries
(the park is the containment — a parked queue stays resumable and the
decision window arbitrates it); loader fails open only on ENOENT —
other read errors are QUEUE-01; ledger gains queue/id-stem binding
(QUEUE-02), Q-N uniqueness (QUEUE-05), and QUEUE-08 hygiene warnings
(missing answers, foreign doc ids); next excludes QUEUE-07-blocked
items; top-level decision totals added. Orchestrator pre-flight treats
QUEUE-07 as the window agenda — structural errors still stop the batch;
maturation skips parked/deferred items; uncovered imperative ask sites
gain collect riders (ADR code-trace, NC markers, audit-verdict guard).</item>
<item>RFC-1333: step 4 — acceptance verification mode in fo-review, step 4.4b in fo-idea-implement, RFC-IMP-12 docs</item>
<item>RFC-1454: review deviations recorded in the RFC — IMP-15 gate, V-49 provenance, skill contract</item>
<item>RFC-1460: recurring frictions escalate to mechanical measures — FRICTION-06/07/08, registry flips, session-retro escalation</item>
<item>Actionable findings — reviewer omits evidence-free preferences, a recorded finding stays actionable, and pass remains the only zero-open verdict</item>
<item>RFC-1580: digest trail, manifest review export, operating model and skills

flow.digest lists X-Correctness-Weakening trailers and verifier-trailer commits (correctnessTrail, part of digestId); rfc.verify.workspace --manifest exports the oracle-review surface with MANIFEST-REVIEW-BUNDLE.md hashes; operating model §7 product tiers and §8 'a self oracle never covers an anchor of a product correctness manifest'; fo-review oracle review mode producing forge/oracle-review@1; fo-idea-implement step 4.4c; correctness-gate reference page; forge AGENTS.md gate rules.</item>
  <history> RFC-0029, RFC-1097, RFC-1247, RFC-1250 </history>
</CHANGE_SUMMARY>
-->

# fo-review

Before starting, read `PREFERENCES.md` at the repository root. If the file is missing or `aiLanguage` is unset, ask the operator once and create the file using the `my-preferences` skill semantics.

A read-only fitness check of a code diff against the Forge ecosystem's actual standards — DNA invariants, AGENTS.md rules, RFC contracts, and forward-only discipline. The review finds what linters and type checkers cannot: architectural drift, DNA violations, ecosystem misfit, and agent-facing clarity gaps.

The review does **not** modify any file. It produces a structured report, persists it to `docs/reviews/code/`, and stops. To apply fixes, run `/fo-fix` — it reads the persisted review and applies the findings.

## Scope

This skill reviews **code** — `.ts`, `.js`, `.tsx`, `.astro`, `.css`, `.json`, `.yaml`, `.mjs`, `.cjs`, `.py`, and similar source files.

- For **RFCs, ADRs, architecture docs, or plans**, use `/fo-idea-audit` instead.
- For **iterative fix-then-build-then-commit**, use `/fo-fix`.

## Review modes: `inline` vs `independent`

`fo-review` accepts an `independent` flag. **Default: `true` when invoked from a pipeline orchestrator (`fo-idea-i-just-want-to-see-the-result`, `fo-idea-implement`), `false` for ad-hoc in-session review.**

In `independent` mode the reviewing pass executes in a **clean agent context** — a subagent dispatch where the platform provides one — carrying only artifacts:

- the diff range or file list to review;
- the rubric paths (this skill file, `_shared/fo-pipeline-conventions.md`);
- the anchor paths (AGENTS.md files, DNA invariants file, relevant specs);
- raw evidence (command output, failing logs, mechanical floor results).

**Never pass the executor's session narrative, self-assessment, or settled conclusions** — passing them defeats the isolation the mode exists for (veil-of-ignorance contract, shared with the falsified-routes blind-spot pass). The dispatched reviewer's prompt contains artifact paths and the rubric, not the executor's story.

When dispatching through OpenCode, use `opencode-go/gpt-6-luna` as the default reviewer model unless the operator explicitly overrides it for that review. This is a budget-control policy, not permission to weaken isolation: the reviewer still receives artifacts only, and the persisted report records the model actually used rather than the requested default.

Reviewer selection order: (1) dispatch through `rfc.review.dispatch` with the configured default model; (2) when mechanical dispatch is unavailable or fails, retry or park — a platform-native subagent review is admissible only when the report binds the fallback-answering dispatch receipt it answers, or records `reviewer.selection.source: operator-override`; (3) `isolated-inline` remains confined to `no-subagent-primitive` / `policy-forbids-dispatch` exactly as the independent-review and dispatch-receipt contracts require. The reviewer's cost never depends on executor habit.

Before a multi-round evidence program, check the selected backend's allowance through its supported status surface when available. If it exposes no quota status, record quota availability as unverified; a successful earlier dispatch is not a reservation for later rounds. Preserve quota failures and dispatch receipts, and record the actual model for every round after an authorized fallback. A provider failure is not a review verdict, and changing the model does not permit carrying forward an unperformed verification or claiming independent isolation for an inline pass.

Concrete OpenCode dispatch mechanics (validated 2026-12-09):

1. Write the reviewer prompt to a scratch file. The prompt carries artifact paths only: the diff range (`git diff develop...HEAD` / `git log develop..HEAD` in the target worktree), the rubric (this skill file), anchors (AGENTS.md files, DNA invariants, the RFC under implementation), and the required output shape (structured `forge/review-findings@2` observation entries — id/findingId/kind/axis/severity/status/claim/fix per the schema section below — plus the verdict line and contract-impact surfaces; on round N+1 the prompt includes the prior report’s open and deferred entry ids, durable findingIds, and claims so persisting or reconfirmed findings keep their ids). Never embed the executor's session narrative or self-assessment.
2. **Authority context is supplied mechanically in managed-product territory.** `rfc.review.dispatch` authenticates the business topology and prepends the central read-only reviewer scope before invoking OpenCode. The receipt hashes the complete dispatched prompt, including this preamble; the input prompt file is unchanged. For a platform-native subagent, include the same central authorization and read-only scope explicitly. A malformed authority declaration refuses dispatch instead of granting authority from an unverified claim.
3. Dispatch mechanically from the review target checkout through `rfc.review.dispatch`; never hand-roll `opencode run` in the review procedure. Resolve the Forge invocation honestly for the checkout: in the Forge authoring repository use the workspace-built `node packages/forge/dist/bin/cli.js`; in a managed product use the authority-bearing control-plane runtime recorded in `business.businessRoot` with `--product <id>` once that runtime carries this command, never a product-local install; in a standalone authority workspace use its pinned `pnpm exec forge`. Choose scratch paths for raw stdout/stderr and a committed receipt path under `docs/reviews/dispatch/`, then run the equivalent of:

   ```sh
   <forge-invocation> rfc.review.dispatch \
     --prompt <prompt-file> \
     --stdout <raw-stdout-file> \
     --stderr <raw-stderr-file> \
     --receipt docs/reviews/dispatch/<dispatch-id>.yaml \
     --model opencode-go/gpt-6-luna \
     --json
   ```

   The command resolves OpenCode mechanically, uses a standalone OpenCode process with the edit/write tool family denied, captures raw output, detects worktree mutation, writes a `forge/review-dispatch@1` receipt even on failure, and exits zero only for `outcome: success`. Treat `spawn-failed`, `execution-failed`, `timeout`, and `reviewer-mutated` as retry/park outcomes — never as evidence that no primitive exists.
4. The reviewer is read-only and returns structured entries plus verdict. The dispatcher validates every entry against `forge/review-findings@2` (malformed entries are an assembly failure — retry once, then park; never written through) and assembles the persisted report itself, as serialization rather than prose authoring: canonical filename `review-<YYYY-MM-DD>-<HH>-<MM>-<moduleFolder>.md` inside `docs/reviews/code/<moduleFolder>/`, YAML frontmatter with `reviewer.isolation` recording the dispatch mode actually used (`subagent` for a clean-context OpenCode or platform-subagent dispatch), `reviewer.model` recording the model actually used, full 40-hex `candidateSha` of the reviewed HEAD — never a `<sha>+worktree` shape, which the integration contract refuses as unverifiable. If the worktree state was reviewed, commit first and review the commit. For OpenCode dispatch, record `reviewer.backend: opencode`, copy `reviewer.dispatchReceipt` and `reviewer.dispatchReceiptSha256` exactly from the command result, copy `candidateSurfaceHash` exactly from the same command result into the report frontmatter (the mechanical content-keyed freshness oracle — never compute or adjust it by hand), and commit the receipt with the report. For platform-native and isolated-inline reports there is no dispatch result: run `forge rfc.review.surface-hash --tree <candidateSha>` and copy its printed hash exactly; an unreadable-tree refusal means the candidate is not evidence-shaped — never invent a value. Platform-native subagent reports may record `reviewer.backend: platform-native` and do not require a dispatch receipt — but reviewer cost is mechanically ordered: such a report closes a gate only when it answers a recorded mechanical dispatch failure (a bound receipt whose outcome is `binary-missing`, `spawn-failed`, `execution-failed`, or `timeout`) or carries `reviewer.selection.source: operator-override` recording that the operator explicitly directed the primitive for that review; otherwise it is non-closing evidence. Never record an external dispatch backend or OpenCode model on `isolated-inline`/`inline` evidence; that combination is contradictory and malformed.
5. Platform subagent primitives (where they exist) are an equivalent clean-context dispatch; record `isolation` truthfully either way. A spawn failure is an environment fact, not a fallback license — retry, switch to the other primitive, or park; `isolated-inline` remains valid only for `no-subagent-primitive` / `policy-forbids-dispatch`. `no-subagent-primitive` may be claimed only when a mechanically written dispatch receipt with `outcome: binary-missing` is bound in the report.

Where the platform exposes no subagent primitive (or policy forbids dispatch), run an `isolated-inline` pass instead: re-derive conclusions only from the artifacts, deliberately ignoring the session's accumulated narrative, and record the fallback. **Never claim `subagent` isolation that did not happen** — the persisted report's `reviewer.isolation` field records the mode actually used (`subagent` | `isolated-inline` | `inline`), so independence is auditable rather than asserted. An `isolated-inline` report must also record `reviewer.isolationFallback` as `no-subagent-primitive` or `policy-forbids-dispatch`. A `no-subagent-primitive` report must bind a schema-valid `forge/review-dispatch@1` receipt whose outcome is exactly `binary-missing`; execution failure, timeout, spawn failure, and reviewer mutation are retry/park evidence, not fallback proof. Capacity pressure, rate limits, deadlines, and convenience are **not** valid fallbacks: park the item or wait for a clean reviewer instead.

An executor that narrows the reviewer's inputs — passing a self-authored summary instead of artifact paths — commits a scope-narrowing violation, itself reportable as a `soft-block` on the review process.

**Report persistence is the dispatcher's duty in `independent` mode.** A clean-context reviewer may be read-only and never writes files — it returns findings and verdict. The skill run that dispatched it performs steps 6–7 itself: it assembles the report, builds the YAML frontmatter (`reviewer.isolation` records the mode actually used), and writes the file to `docs/reviews/code/`. A persisted review report without the frontmatter block is a contract violation regardless of which side produced the prose.

## Acceptance verification mode

Invoked as `fo-review --acceptance --rfc <RFC-id> --workspace <path>` by `fo-idea-implement` step 4.4b for documents declaring `verificationTier: high`. The oracle is the document's requirements, not conventions.

- **Inputs (artifacts only):** the export path produced by `rfc.verify.workspace --id <RFC-id> --candidate <sha>`, its `VERIFY-BUNDLE.md` (Context, Problem, Decision, Design, Acceptance criteria — and the list of hidden paths), this section as rubric, and earlier-round counterexample lists. Never the plan, the diff narrative, the implementer's tests, review reports, or session text.
- **Task:** for each acceptance criterion and each normative Design statement, write checks (test files under `.verify/` inside the export, CLI invocations, fixture inputs), run them in the export, and keep only the failing ones.
- **Minimization:** shrink every counterexample to the smallest input that still fails (property-based shrinking for generated inputs, manual delta reduction otherwise).
- **Output:** a counterexample list — `id` (CX-N), `criterion`, `input`, `expected` (quoting the document text the expectation follows from), `observed`, `reproCommand` — and a verdict `pass | counterexamples | inconclusive`. The verifier writes nothing in the main checkout; the dispatcher persists `docs/reviews/acceptance/<rfc-id-lower>/acceptance-<YYYY-MM-DD>-r<round>.md` with YAML frontmatter `rfcId, candidateSha, round, isolation, verifierModel, verdict, counterexamples`.
- **Isolation and model:** dispatch a fresh clean-context subagent per round; record `isolation` truthfully (`subagent | isolated-inline | inline`) and the model actually used. A different vendor model may be requested where the platform allows.
- **Loop cap:** at most two fix rounds (round 0 verification, then rounds 1 and 2 after fixes). A third failing verdict parks the item for operator arbitration; disputed counterexamples go to the decision ledger, never resolved by the executor.

## Contract-impact scope expansion

When any reviewed file changes a contract, schema, wire format, persisted record, generated artifact contract, or semantic unit semantics, the review scope is **not** the runtime diff alone. The reviewer must additionally inspect the semantic impact cone:

- producers and consumers of the changed contract;
- semantic simulators and deterministic mocks;
- generated fixtures and generated indexes;
- owner-facing copy that explains the contract;
- live/specification documents and conformance tests.

The dispatcher must pass those artifacts (or their exact paths) to the independent reviewer. A review that approves a contract-semantics change while leaving a producer, fixture, owner-facing surface, live specification, or generated index teaching the old semantics is incomplete; record that as a `warning` or stronger finding. This obligation applies even when the runtime implementation itself is correct.

## Oracle review mode

Invoked as a clean-context subagent by `fo-idea-implement` (and by correctness retrofit tasks) when a session adds or changes product correctness-manifest oracles. Input: the tree exported by `rfc.verify.workspace --manifest --candidate <sha>` — manifest, requirement documents, anchored code, oracle and support files, captures, and `MANIFEST-REVIEW-BUNDLE.md` with each oracle's sha256; plans, reviews, sessions, and narrative are stripped. Never the implementer's story.

Per oracle, decide `pass` or `fail`:

1. It exercises its entry's requirement (the `ref` / `statement`), not a neighbouring behaviour.
2. It asserts against the handle it attests (`attestSubstrate`), not a second, mocked one — record `attestedHandleIsUnderTest`.
3. Its declared substrate (L0 double · L1 engine · L2 runtime · L3 live) is plausible for what it runs on; lifecycle oracles verify `forge.anchor` events against the attested database.

Output: a `forge/oracle-review@1` YAML record (`schema`, `reviewedAt`, `isolation: subagent`, `candidate`, `export: "rfc.verify.workspace --manifest"`, overall `verdict`, and per oracle `check`, `sha256` copied from the bundle, `verdict`, `attestedHandleIsUnderTest`, `notes`). The dispatcher writes it under `ref(forge.yaml bindings.paths.oracleReviewsDir)` (default `docs/correctness/reviews/`) and commits it in its own commit carrying `X-Expectation-Origin: independent-verifier` and `X-Verifier-Report: <record path>`. One review pass covers every oracle the session added. The implementer never edits a record or writes the trailer pair itself.

## Process

### 1. Identify the diff

The scope of the review must be determined **explicitly** before any other action. The skill searches for review scope in this order:

1. **Prompt** — the user's invocation arguments (git fixed point, file paths, or pasted code).
2. **Session context** — files open in the IDE, uncommitted changes, or prior conversation context that clearly indicates what to review.
3. **Stop** — if no scope is found in either the prompt or the session, stop immediately and ask the operator: "What specifically should I review? Provide a git fixed point (commit, branch, tag), file paths, or paste the code."

The user may provide:

- **A git fixed point** — a commit SHA, branch name, tag, `main`, `HEAD~5`, etc. Capture `git diff <fixed-point>...HEAD` (three-dot, against merge-base). Also note commits via `git log <fixed-point>..HEAD --oneline`.
- **File paths** — one or more paths to review. Read each file directly.
- **Pasted code** — use it directly.

If a fixed point is given, verify it resolves (`git rev-parse <fixed-point>`) and the diff is non-empty. A bad ref or empty diff fails here — not inside the semantic axes.

### 2. Run the mechanical floor

Run the mechanical floor first — it catches type errors, lint violations, and structural issues that don't need semantic judgment.

For a single affected package:

> Commands below assume RTK is installed. To check, run `rtk --version` (this is the detection command — it is not prefixed with `rtk` because it IS an `rtk` command). If `rtk --version` fails, RTK is not installed — run all commands without the `rtk` prefix.

```sh
rtk pnpm --filter <package-name> build:check
```

For an affected app:

```sh
rtk pnpm --filter <app-name> exec astro check
```

For cross-workspace changes, run the affected workspaces' checks individually rather than a full root build.

If the diff touches RFC files, also run:

```sh
ref(forge.yaml bindings.commands.validateRfc) --json
```

Record any failures. The semantic review starts from the mechanical baseline; if the floor already fails, report it and still continue with the semantic axes — the human needs the full picture.

### 3. Load ecosystem context

Read the context the diff claims to fit into:

- `AGENTS.md` (root) — monorepo layout, cosmic naming contract, Compass duties, storage policy, RFC governance, agent surface.
- The closest nested `AGENTS.md` for each touched workspace (`docs/authoring/site-composition.md`, `packages/AGENTS.md`, `services/AGENTS.md`, or site-specific).
- `ref(forge.yaml bindings.paths.invariantsFile)` — all DNA invariants relevant to the touched files.
- `docs/requirements.xml`, `docs/technology.xml`, `docs/development-plan.xml` — if the diff is workspace-scoped or architectural.
- The `package.json` of each touched package — verify exports and dependencies.

Do not read every file in the repo — only the standards relevant to the diff.

### 4. Run the eight review axes

For each axis, check every item. An item either **passes**, **fails** (specific finding with evidence), or is **not applicable** (state why). Skip N/A items silently — do not pad the report.

#### Axis A — Structural correctness

Beyond what the mechanical floor catches:

- **Strict typing** — flag `any`, implicit casts, missing interfaces, untyped parameters, non-exhaustive switch/if chains.
- **No magic numbers or untyped data** — flag literal constants that should be named, enums, or config; flag strings standing in for domain concepts.
- **Minimalism** — flag over-engineered abstractions, speculative generality, duplicated logic, or middle-man modules that can be simplified.
- **Dead code** — flag unreachable branches, unused exports, commented-out code blocks.
- **Unjustified removals** — flag any deletion (field, prop, function, config entry, schema property) where the diff does not show investigation of why the artifact was added. Read `_shared/fo-pipeline-conventions.md` §Removal discipline. A validation error is not justification for removal — it's justification for schema extension. Check `git log`, RFCs, and ADRs for the artifact's origin before accepting the deletion.
- **Error handling** — flag swallowed errors, bare `catch` blocks without context, missing error types.
- **Fowler code smells** — the following baseline (from _Refactoring_, ch.3) applies always, even when a repo documents nothing. Each smell is a labelled heuristic ("possible Feature Envy"), never a hard violation. A documented repo standard overrides the baseline; skip anything tooling already enforces.
  - **Mysterious Name** — a function, variable, or type whose name doesn't reveal what it does or holds. → rename it; if no honest name comes, the design's murky.
  - **Duplicated Code** — the same logic shape appears in more than one hunk or file in the change. → extract the shared shape, call it from both.
  - **Feature Envy** — a method that reaches into another object's data more than its own. → move the method onto the data it envies.
  - **Data Clumps** — the same few fields or params keep travelling together (a type wanting to be born). → bundle them into one type, pass that.
  - **Primitive Obsession** — a primitive or string standing in for a domain concept that deserves its own type. → give the concept its own small type.
  - **Repeated Switches** — the same `switch`/`if`-cascade on the same type recurs across the change. → replace with polymorphism, or one map both sites share.
  - **Shotgun Surgery** — one logical change forces scattered edits across many files in the diff. → gather what changes together into one module.
  - **Divergent Change** — one file or module is edited for several unrelated reasons. → split so each module changes for one reason.
  - **Speculative Generality** — abstraction, parameters, or hooks added for needs the spec doesn't have. → delete it; inline back until a real need shows.
  - **Message Chains** — long `a.b().c().d()` navigation the caller shouldn't depend on. → hide the walk behind one method on the first object.
  - **Middle Man** — a class or function that mostly just delegates onward. → cut it, call the real target direct.
  - **Refused Bequest** — a subclass or implementer that ignores or overrides most of what it inherits. → drop the inheritance, use composition.

#### Axis B — DNA alignment

Check the diff against every invariant it touches. The invariants are loaded in step 3 from `ref(forge.yaml bindings.paths.invariantsFile)`. Identify which invariants are relevant to the changed files by matching invariant scope to the diff's touched paths, file types, and architectural areas. Check each relevant invariant against the diff.

If the invariants file is absent or the optional binding is unresolvable, state "No invariants file — invariant alignment skipped" and skip this axis.

#### Axis C — Ecosystem fit

- **Package boundaries**: imports flow `apps/* → packages/*` and `services/* → packages/*`, never `apps/* → apps/*` or `apps/* → services/*`.
- **Pipeline placement**: new checks are placed in the correct pipeline (`build.prepare`, `build.check`, `sites-check`, `sites-check-postbuild`) with justified blocking vs. advisory choice.
- **Compass sync**: if the diff changes repository-wide requirements, shared package contracts, or app-package relationships, the relevant `docs/*.xml` files are updated.
- **AGENTS.md updates**: if the diff introduces new rules or patterns, the relevant `AGENTS.md` files are updated.
- **Cosmic naming**: if the diff touches manifests or component/section/page contracts, the three-way alignment is maintained.
- **Command lifecycle**: new commands are registered in the correct module; changed commands update their metadata; removed commands are explicitly deprecated.

#### Axis D — Forward-only compliance

- No compatibility shims, bridges, or dual-paths that keep legacy behavior alive.
- Deprecation means removal in the same change, not an indefinite grace period.
- Legacy code paths are deleted, not maintained behind a flag.
- If the diff amends an existing contract, it changes the contract directly — no parallel interpretation.

#### Axis E — Agent-facing clarity

- **Compass scaffolding**: new non-trivial source files carry `MODULE_CONTRACT` and `CHANGE_SUMMARY`; high-risk files carry `@ai-invariant` lines.
- **No ungrounded assertions**: code comments and docstrings reference real functions, types, and files — no invented APIs or phantom parameters.
- **Readable by another agent**: variable names reveal what they hold; function names reveal what they do; no mysterious names.
- **Log-driven development**: logs carry enough context for debugging; no bare `console.log` without context or structure. Prefer the repo's shared logging contracts when they exist.
- **Anti-fabrication**: if the diff includes content claims (prose, business records), the code distinguishes between generated content and human-authored content.

#### Axis F — Pragmatism

- **Minimality ladder**: the author climbed the minimality ladder (see `_shared/fo-pipeline-conventions.md` §Minimality ladder) before writing code. Flag cases where a lower rung was available but skipped:
  - A new dependency was added for something stdlib or native platform features already provide (e.g. installing a date picker library when `<input type="date">` suffices).
  - New code duplicates an existing utility, pattern, or function already in the codebase.
  - A multi-line abstraction was written where a single line or existing API call would work.
  - The code exists at all when the task didn't require it (YAGNI).
- **Minimal command surface**: each new command earns its existence — no command that could be a flag on an existing command.
- **Lean contracts**: TypeScript types are the minimum needed — no speculative generality, no unused optional fields.
- **Existing patterns**: the diff checks whether an existing command, schema, or pattern can be extended before introducing a new one.
- **Scope discipline**: the diff touches only what's necessary; no scope creep into unrelated areas.

#### Axis G — Blind spots

- **Performance**: new build-time commands specify their cost (file scan count, regex complexity, I/O patterns).
- **False positives**: new validators estimate their false-positive rate and describe suppression during migration.
- **Edge cases**: the diff considers empty states (new app with no content), concurrent execution, and interrupted operations.
- **Migration path**: existing apps' path to compliance is documented.
- **Security / privacy**: if the diff touches user data, PII, or external services, it addresses GDPR/privacy and secret management. No cookies (`document.cookie`, `Set-Cookie`). Client-side persistence is `localStorage` only; server-side is `unstorage`.

#### Axis H — Fracture inference

Will this output collapse at the next step? Judge the diff not only for what it is, but for whether the _process that produced it_ is honest:

- **Goal-closure authenticity** — claims of completion vs. verifiable evidence. A marked-done criterion whose checkable trace is absent or hand-waved is a fracture signal.
- **Ordering-constraint compliance** — skipped preconditions: plan steps executed out of order, dependencies implemented after their dependents, gates bypassed to reach a green run.
- **Unclosed-marking truthfulness** — deferred or open items actually declared as such; nothing silently dropped from the plan, todo list, or spec.
- **State-transmission completeness** — would a fresh agent recover this work without the conversation? Checkpoints, persisted reports, and committed artifacts carry the state — not session memory.

### 5. Check spec compliance

If an original request, spec, PRD, issue, or brief is available (from commit messages, linked issues, or session context), build a gap table:

| Requirement from the spec | Status                                 | Evidence |
| ------------------------- | -------------------------------------- | -------- |
| ...                       | Done / Partial / Missing / Scope creep | ...      |

- **Done** — the diff clearly satisfies it, with a quote or line reference.
- **Partial** — some part is missing, wrong, or incomplete.
- **Missing** — no trace in the diff.
- **Scope creep** — behavior present in the diff that was not requested.

If no spec is available, state: "No spec available — spec compliance skipped."

## Machine-canonical findings — `forge/review-findings@1`

Every persisted review report carries machine-canonical structured observations. The structured entries are the sole operative source for downstream consumption; body prose is non-operative elaboration.

### Actionability filter — what becomes a finding

The review records defects and unmet obligations, never a preference between compliant choices. Before any entry enters `observations[]`, answer two questions:

1. Which requirement, supported use case, documented convention, gate, or acceptance criterion does the change violate?
2. What observable consequence follows, and where can another person check it?

A specific failing example, a code path with a credible failure, or an exact requirement plus the conflicting line is sufficient evidence. A passing test suite alone does not settle either question.

| Evidence | Action |
| --- | --- |
| The change breaks a supported case, a contract, a gate, or an acceptance criterion. | Record a `finding` with evidence, impact, and a verifiable remedy; use the existing severity and escalation rules. |
| Two compliant choices differ only in taste, and the reviewer can name neither an affected case nor a violated rule. | Omit the comment — it becomes neither a `finding` nor a `note`. Renaming a clear private variable and rephrasing an accurate comment are examples. |
| A material consequence is plausible but the evidence is incomplete. | Inspect the relevant caller or use a bounded fixture; if consequential uncertainty remains, record it and use the existing review or operator decision path. |

Several individually small issues may constitute one finding when together they cause a demonstrable problem. Misleading units, a wrong command in a handoff, a missing accessible label, and formatting that fails a required check all have observable consequences and remain findings.

The filter runs before the independent reviewer emits structured entries, and the dispatcher preserves the reviewer's entries. A preference that reaches `observations[]` as a `note` still violates the contract: notes record accepted residuals, scope boundaries, and trust-basis remarks, never taste.

### Schema

The report declares `findingsSchema: forge/review-findings@2` at frontmatter top level, and every entry in `observations[]` is an object — never mixed with strings:

```yaml
observations:
  - id: OBS-A-1            # unique within the report; re-used across rounds for persisting findings
    kind: finding          # finding | note
    axis: A                # A | B | C | D | E | F | G | H
    severity: warning      # critical | warning | observation
    status: open           # open | deferred | resolved | disputed | waived; deferred only on observations
    findingId: finding-<stable-slug>  # durable across rounds; required on every entry
    location:              # optional
      path: path/to/file.ts
      line: 42             # optional
    claim: "One observable statement of what is wrong or observed."
    fix: "Imperative, self-contained corrective instruction. Required iff kind: finding; forbidden on notes."
    resolution: "Optional — attribution when resolved/waived/disputed."
```

```ts
interface ReviewObservation {
  id: string;
  kind: "finding" | "note";
  axis: "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H";
  severity: "critical" | "warning" | "observation";
  status: "open" | "deferred" | "resolved" | "disputed" | "waived";
  findingId: string;
  rootCause?: string;
  location?: { path: string; line?: number };
  claim: string;
  fix?: string;        // required iff kind === "finding"
  resolution?: string;
}
```

- `kind: finding` is actionable and carries `fix`; `kind: note` records accepted residuals, scope boundaries, trust-basis remarks — no fix obligation.
- `id` is unique within the report. When reviewing round N+1, the dispatcher includes the prior report's open-entry ids and claims in the review dispatch prompt; a finding that persists keeps its id — round diffs become mechanical.


Before persistence the dispatcher normalizes identity: every object entry carries a collision-free durable `findingId`. Mint a fresh id for a new finding; carry forward the exact existing `findingId` and report-local `id` when the dispatch prompt supplied that finding as still open or deferred. Never duplicate a reconfirmed debt under a new identity.

### Producer discipline

- In `independent` mode the dispatch prompt asks the reviewer for structured entries in this schema directly, carrying the actionability filter: a candidate that cannot name a violated requirement and a checkable consequence is omitted rather than downgraded to a note.
- The dispatcher validates every entry before persisting: required fields present, enums exact (`open | deferred | resolved | disputed | waived`, `critical | warning | observation`, `finding | note`), report-local ids and durable `findingId` values unique, `deferred` used only for observation entries, `fix` present on findings and absent on notes. A malformed entry is an assembly failure — retry the round once, then park per review-blocking semantics; never write a malformed entry through.
- Assembly is serialization, not prose authoring: frontmatter plus a thin body. Body prose per observation is optional elaboration derived from the entries, never the reverse.

### Verdict consistency (validated mechanically at the stamping gate)

The table is uniform across kinds — severity and status drive verdict arithmetic; `kind` governs only the `fix`-field rule. The machine `blockLevel` vocabulary is exactly `pass | warning | soft-block | hard-block`; "pass-with-observations" is prose shorthand for a `pass` whose entries are all closed, never a separate value.

| Condition | Rule |
|---|---|
| any entry with `severity: critical` + `status: open` | blockLevel MUST be `hard-block` or `soft-block` |
| `hard-block` | requires at least one open critical entry — otherwise inconsistent |
| `soft-block` | requires `escalation: operator` (pre-existing enforced rule); open entries may accompany it but never substitute for escalation |
| `warning` | requires at least one open entry of any severity or kind; it is intermediate evidence and never final implementation-closing evidence |
| `pass` | requires zero open entries; entries whose only residual state is captured `deferred` observation evidence do not disqualify pass |


### Severity calibration and deferred observations

- `critical` and `warning` are serious findings: they start `open` and remain synchronous implementation-loop work.
- An evidence-backed observation whose consequence is real but not material enough for synchronous work is recorded directly as `status: deferred`. It still carries evidence, `fix`, a durable `findingId`, and optional `rootCause` text for deterministic grouping.
- `status: open` on an observation is malformed. If the consequence is material, classify it `warning` or `critical` instead. Security, privacy, truthfulness, reliability, data integrity, accessibility, inclusivity, and constitutional-floor consequences must not be under-classified because the patch looks small.
- Pure taste remains unrecorded. Deferral is not a waiver, dispute, or permission to forget: capture creates remediation backlog truth.

### Lint before capture

Before any capture or commit, the report file is placed at its canonical workspace-relative path uncommitted and machine-linted: invoke `rfc.review.lint --file <workspace-relative-report-path> --json` in the target workspace, resolving the Forge invocation exactly as step 4 of the independent-review ceremony prescribes (workspace-built `node packages/forge/dist/bin/cli.js` in the Forge authoring repository, the authority-bearing pinned runtime elsewhere). The lint judges the same grammar the integration gate will judge — canonical path and filename, persisted-contract frontmatter, forge/review-findings@2 entries and verdict arithmetic, capture completeness, candidate shape and freshness — and exits non-zero with one finding per violation. Fix every `error` finding in place and re-lint until the verdict is `pass` with zero error findings; a lint failure is never committed and never worked around, because the gate will refuse the same evidence after commit with a full re-review cycle as the only escape. `notEvaluated` honesty surfaces (an unresolvable git read, a malformed capture event) are treated as failures for the pre-commit judgment: repair the cause or wait, never commit past them. Only then is capture generated against the now-stable bytes.

### Capture at report persistence

When the dispatcher persists a v2 report — lint-clean per the preceding subsection — it invokes `remediation.capture --review <workspace-relative-report-path> --json` in the target workspace before committing the evidence. The report plus every capture event artifact travel in the same evidence commit whenever capture mutates the repository. There is no pre-v2/prose fallback. If capture fails, the evidence round is invalid: repair the structured report or capture input and rerun; never hand-edit canonical remediation events.

After the evidence commit lands, prove the committed binding before closing or integrating: invoke `forge rfc.review.lint --target <RFC-NNNN> --json` in the target workspace. The target mode replays the integration gate's own binding evaluation against committed state at HEAD — a green verdict means the binding chain the gate will consult is already closed; a failure names the gate's own refusal while repair is still a cheap local iteration rather than a lost integration cycle. The mode honestly does not answer integration-time questions (integration-base ancestry, the rebased freshness variant) — those remain the integration consult's province, and the result says so under `notEvaluated`.

### 6. Produce the report

Present the findings in this structure in `aiLanguage`. **Translate all labels, headings, and axis names to `aiLanguage`** — the template below is structural only. Only identifiers (file paths, DNA invariant ids, RFC/ADR ids) stay untranslated. Keep it concise — each finding is one to three sentences with evidence (quote the code line, cite the file path, or reference the DNA invariant).

```
## <Code Review in aiLanguage>: <diff range or file list>

### Verdict: <Approved | Needs revision | Rejected> (blockLevel: <pass | warning | soft-block | hard-block>)

<2-3 sentence justification grounded in the most serious findings.>

### Mechanical floor

<Pass / Fail — if fail, list errors.>

### Axis A — Structural correctness
<Findings or "No issues.">

### Axis B — DNA alignment
<Findings or "No issues.">

### Axis C — Ecosystem fit
<Findings or "No issues.">

### Axis D — Forward-only compliance
<Findings or "No issues.">

### Axis E — Agent-facing clarity
<Findings or "No issues.">

### Axis F — Pragmatism
<Findings or "No issues.">

### Axis G — Blind spots
<Findings or "No issues.">

### Axis H — Fracture inference
<Findings or "No issues.">

### Spec compliance

<Gap table or "No spec available — skipped.">

### Questions for the author

1. <Hard question that the author must answer before merging.>
2. <Hard question.>
3. <Hard question.>
```

**Verdict criteria (blocking model):**

Every verdict carries a `blockLevel` — the blocking semantics downstream pipeline skills act on. `verdict` is retained and **derived** from it for backward compatibility (`fo-fix` consumes `verdict` unchanged):

| `blockLevel` | `verdict` | Semantics |
| --- | --- | --- |
| `pass` | `approved` | Zero recorded findings across all axes — no fracture signals |
| `warning` | `needs-revision` | Findings recorded as tracked observations; they must be answered, and unresolved warnings at T3 escalate to `soft-block` |
| `soft-block` | `needs-revision` + `escalation: operator` | Directional deviation or process violation — suspends the item for operator arbitration (queue mode: item parked, arbitration question appended to the decision ledger as `open`/`stage: review`/`parked: true`, batch continues) |
| `hard-block` | `rejected` | Fundamental flaw — fix, then **full** re-review (not a delta on the flagged point) before the item may proceed to stamping |

- **Approved (`pass`)** — zero open entries across all eight axes. A preference between compliant choices is not a recorded finding (§Actionability filter), so a diff whose only candidates were preferences may pass with `observations: []` after every axis was checked. A pass may carry captured `deferred` observation entries; any open finding or open note, regardless of severity, disqualifies Approved and forces Needs revision. The rationale: downstream agents treat Approved as a stop signal and stop reading the findings — so a real defect left under Approved gets silently ignored. If there is synchronous work to fix, the verdict must say so.
- **Needs revision (`warning` | `soft-block`)** — one or more open entries on any axis, regardless of severity: a one-character fix is still a fix. A taste preference is never enough because it is never recorded. Escalate to `soft-block` when the deviation is directional or the review process itself was compromised (e.g. narrowed inputs). The agent must not downgrade to Approved based on severity — a finding is a finding. A warning is intermediate evidence, not final implementation closure.
- **Rejected (`hard-block`)** — fundamental flaw: the diff contradicts a DNA invariant, introduces a backward compatibility layer, or bypasses the storage policy.

The `blockLevel` → pipeline semantics (full re-review on `hard-block`, queue parking on `soft-block`, warning escalation at T3) are declared in `_shared/fo-pipeline-conventions.md` §Review blocking semantics.

### 7. Persist the review

Derive the `<module-folder>` from the reviewed files: take the package path with the most changed files and convert it to lowercase kebab-case (for example, `packages/growth` → `packages-growth`, `packages/werkstatt-site` → `packages-werkstatt-site`). For cross-workspace diffs, use the package with the largest number of changed files; list all reviewed files in the `filesReviewed` frontmatter field.

Write the report to:

```txt
docs/reviews/code/<module-folder>/review-<YYYY-MM-DD>-<HH-mm>-<module-folder>.md
```

For example: `docs/reviews/code/packages-growth/review-2026-07-10-19-30-packages-growth.md`.

Create any missing parent directories. The file must begin with a YAML frontmatter block:

```yaml
---
reviewId: REVIEW-CODE-<YYYY-MM-DD>-<NN>
date: YYYY-MM-DD
reviewer:
  skill: fo-review
  isolation: <subagent | isolated-inline | inline>   # the isolation mode actually used
  isolationFallback: <no-subagent-primitive | policy-forbids-dispatch>  # required when isolation=isolated-inline
  model: <AI model identifier>
blockLevel: <pass | warning | soft-block | hard-block>  # blocking semantics
verdict: <approved | needs-revision | rejected>          # derived from blockLevel
escalation: <none | operator>                            # set when blockLevel = soft-block
findingsSchema: forge/review-findings@2                   # machine-canonical contract marker
observations: []                                          # object entries per forge/review-findings@2 — never mixed strings
diffRange: <fixed-point>...HEAD
candidateSha: <full reviewed HEAD sha>  # mandatory provenance anchor
candidateSurfaceHash: <64-hex surface hash of the reviewed tree>  # freshness oracle — copied exactly from the dispatch result or rfc.review.surface-hash output, never hand-computed
filesReviewed:
  - <file path>
rfcId: RFC-NNNN                    # required when the diff implements one RFC
rfcIds:                            # optional when one independent review covers an RFC batch
  - RFC-NNNN
adrId: ADR-NNNN                    # required when the diff implements one ADR
adrIds:                            # optional when one independent review covers an ADR batch
  - ADR-NNNN
contractSemantics: <none | reviewed>  # explicit semantic-impact declaration, always required
contractImpactSurfaces:            # required when contractSemantics=reviewed; omit or [] when none
  - <producer/consumer/fixture/spec/copy/index/test path inspected>
designDeviations:                  # optional; omit or [] when none
  - id: DEV-1                      # unique within the report
    rfc: RFC-NNNN                  # the RFC the deviation amends/fixes
    summary: "<what differs>"
    resolution: <fix | amend>      # fix = code returns to the RFC; amend = RFC changes to the code
---

# Code Review: <diff range or file list>

(…report body…)
```

`candidateSha` is mandatory and must be the exact 40-character implementation HEAD the reviewer inspected before the report was committed. `candidateSurfaceHash` binds the verdict to the implementation-surface content of that tree: bookkeeping commits, stamp ceremonies, rebases and even the candidate landing in the integration base no longer invalidate the review, while any later semantic implementation-content change still does — the lint recomputes the hash at authoring time and warns on a pasted or stale value. Reports predating the field evaluate by the legacy sha-scan unchanged.

`contractSemantics` is mandatory even when the answer is `none` — the reviewer must explicitly decide whether the diff changes contract semantics. Use `reviewed` only after inspecting the semantic impact cone and list the inspected surfaces in `contractImpactSurfaces`. Omit `contractImpactSurfaces` or write `[]` when the declaration is `none`.

The `reviewer.model` field must record the AI model identifier the skill is running on (e.g. `claude-sonnet-4-20250514`, `gpt-4o`). If the model cannot be determined, use `unknown`.

For each finding where the implementation **intentionally differs** from the RFC's Design or an acceptance criterion, record it under `designDeviations` with a `resolution`: `fix` when the code returns to the RFC (it also appears as an ordinary finding — the deviation record is bookkeeping, not a separate channel), `amend` when the RFC changes to match the code. A malformed record (missing `id`/`resolution`, unknown resolution) blocks the RFC's stamp (RFC-IMP-15) just like an unrecorded `amend` — never emit a partial record.

Report files are create-only, never overwritten — persisted reviews are immutable committed evidence. On a same-minute filename collision the one canonical mechanism is the next-unused-minute rule: advance the minute field to the first value whose canonical filename is unused (never a discriminator suffix — the gate filename grammar accepts exactly `review-<YYYY-MM-DD>-<HH>-<MM>-<moduleFolder>.md`). At the last minute of an hour the rule advances into the next hour, which the grammar and ordering accept.

### 8. Stop

Do not modify any code or other file. Do not run `/fo-fix` — that is a separate skill. Present the report and stop. If the user asks to fix the findings, suggest running `/fo-fix` — it reads the persisted review and applies the fixes.

## Constraints

- The review is **read-only** with respect to all files — the only file it writes is the review report in `docs/reviews/code/`.
- The review does **not** duplicate the mechanical floor — it starts from the mechanical baseline and goes beyond it.
- The review does **not** assess writing style, prose quality, or formatting — only semantic and architectural correctness.
- The review does **not** approve or reject changes for merging — that is a human-only decision. The verdict is advisory.
- The review must ground every finding in evidence: quote the code line, cite the DNA invariant, or reference the file path. No ungrounded assertions.
- The review records only evidence-backed violations. A preference between compliant choices is omitted rather than reported as a finding or a note, and an open note still counts as open for verdict arithmetic.
- **No pauses for recoverable tool errors.** If a tool call fails with a recoverable error — e.g. `write_to_file` content too long, JSON truncation, line count/character limit exceeded, or similar — do not stop and ask the user. Recover autonomously: split the content into smaller writes, use `edit`/`multi_edit`, decompose oversized files, and retry immediately. The operator's default answer to "Shall I proceed?" is always "yes".
