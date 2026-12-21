---
name: fo-fix
description: Iterative fix workflow for AI-generated work. Calls fo-review if needed, applies findings, runs scoped typecheck, commits, and delegates doc updates to fo-doc-audit.
invocation: user
category: fo
concerns: code-mutation
dependsOn: ['my-preferences']
languagePolicy: ref(PREFERENCES.md)
bindings:
  requires: [commands.typecheck]
  optional: [commands.test, paths.invariantsFile]
triggerPhrases: ["исправим", "примени findings", "fix all", "fix issues from review", "apply review findings and fix"]
---

<!--
<MODULE_CONTRACT>
<purpose>fo-fix skill — Iterative fix workflow for AI-generated work. Calls fo-review if needed, applies findings, runs scoped typecheck, commits, and delegates doc updates to fo-doc-audit.</purpose>
<non-goals>
  <item>Do not execute skill logic — this document instructs agents; it is not runnable code.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
<item>RFC-0046: machine-canonical findings consumption — block-first enumeration, malformed-entry error checkpoint, no prose fallback</item>
  <item>RFC-0087: severity-aware default worklist — critical + warning synchronous, observations deferred, explicit fix-all mode</item>
  <item>RFC-1332: step 4 — reason-gated tests in fo-idea-implement, fo-add-tests, fo-fix</item>
  <item>Actionable findings — every recorded open finding is a work item; Fix never removes, demotes, or waives one by calling it cosmetic</item>
<item>RFC-1440: fo-reproduce skill + pipeline wiring

New fo-reproduce skill (bounded 5-attempt reproduction loop, no-source-
modification boundary, verifier exit, honest inconclusive attempt log);
wired into fo-idea-implement defect path, fo-fix reproduce-first, fo-triage
verify step, fo-add-tests defect branch; AGENTS.md reproduction-first rule;
compass inventory regenerated.</item>
  <item>RFC-1440: apply RFC-1440 review findings — frontmatter budgets, SKILL-17 ids, honest-exit routing</item>
  <item>RFC-1454: review deviations recorded in the RFC — IMP-15 gate, V-49 provenance, skill contract</item>
  <item>RFC-1460: recurring frictions escalate to mechanical measures — FRICTION-06/07/08, registry flips, session-retro escalation</item>
  <history>RFC-1097, RFC-1247, RFC-1250</history>
</CHANGE_SUMMARY>
-->

# fo-fix

Before starting, read `PREFERENCES.md` at the repository root. If the file is missing or `aiLanguage` is unset, ask the operator once and create the file using the `my-preferences` skill semantics.

Turn a review into corrected code and a green build, then commit. Run in the session where the AI-generated work already lives.

This skill also handles two related fix scenarios:

- **Bug diagnosis** — when the operator reports a bug, regression, or performance issue that requires systematic diagnosis before fixing. See `bug-diagnosis.md` for the 6-phase diagnosis loop (build feedback loop → reproduce → hypothesise → instrument → fix + regression test → cleanup + post-mortem).
- **Merge conflict resolution** — when an in-progress git merge or rebase has conflicts. See "Merge conflict resolution" below.

## Preconditions

- The artifact (code, docs, etc.) must be present in the current session or workspace.
- There must be enough context to apply fixes without guessing.
- For bug diagnosis: the operator has reported a specific symptom (broken, throwing, failing, slow).

## Process

### 0. Pre-flight: git status check

Before starting the fix workflow, check the working tree for foreign uncommitted changes:

1. Run `git status --short` in the werkstatt root.
2. If `systems/registry.yaml` has a `currentMission`, also run `git status --short` in each active mission workpiece directory (`missions/<missionId>/workpiece/`).
3. If either repository has changes, report them to the operator before proceeding.
4. Treat all pre-existing changes as foreign — never modify, stage, or discard them.
5. When committing, stage only files you created or modified in this session by explicit path. Never use `git add -A` or `git add .`.
6. Before every commit, verify `git diff --cached --name-only` excludes foreign files.

### 1. Check for an existing review

Scan the current session for evidence of a review:

- A persisted review report in `docs/reviews/code/**/*.md` (written by `/fo-review`).
- A previous `/fo-review` invocation or its output in the current session — look for axis sections like `### Axis A — Structural correctness`, `### Axis B — DNA alignment`, etc.
- Markdown sections like `[Critical errors]`, `[Warnings / architectural notes]`, or `[Concrete refactor]` (legacy format, still supported).
- A user statement such as "fix the issues from the review".

If no review is found, run `/fo-review` (or execute its process inline) on the artifact, wait for the review output, and use that as the fix list.

### 1a. Machine-canonical findings consumption (`forge/review-findings@2`)

When the persisted review report declares `findingsSchema: forge/review-findings@2` in its frontmatter:

- Consumption is tri-state and fail-closed: absent marker means permanent pre-contract archaeology (heading parsing); exact `forge/review-findings@2` means structured consumption; any other `findingsSchema` value is an error checkpoint — the runtime cannot validate what it does not know.
- fo-fix enumerates findings exclusively from the structured entries in the frontmatter `observations[]` array — never from heading scanning or body prose. The **default worklist** is exactly `kind: finding` with `status: open` whose severity is `critical` or `warning`; entries with `kind: note` carry no fix obligation; resolved/waived/disputed entries and `deferred` observation entries are not default work items; deferred observations are already captured remediation backlog truth.
- An explicit operator invocation of `fix all` expands the worklist to every recorded `open` or `deferred` finding. Notes remain outside the worklist in both modes.
- "No discretionary skipping" is checkable inside the selected mode: every default-mode serious open finding must end the fix loop either `resolved` (verified in a follow-up round) or reclassified `disputed`/`waived` with attribution recorded. The reviewer's severity calibration decides what became serious; Fix never re-filters or demotes a warning to an observation to avoid work.
- A preference omitted by the reviewer has no entry at all, so a preferences-only diff arrives as `blockLevel: pass` with `observations: []` and produces zero edits. A note that argues for an edit is still a note, not a work item.
- A malformed structured entry (missing required field, out-of-enum value, duplicate id, `fix` missing on a finding or present on a note) is an error checkpoint: stop and report — never fall back to prose parsing of that report, since silent fallback would void the canonicalness the contract creates.
- Reports without the marker (pre-contract artifacts) are consumed by the existing heading-based parsing unchanged — persisted reports are immutable evidence and heading parsing for them is permanent.

### 2. Apply fixes

Use the review findings as the fix list. The verdict is **not** a stop signal — even an `Approved` review (legacy or lax criteria) may contain findings that must be fixed. For reports declaring `findingsSchema: forge/review-findings@2`, the default fix list is the structured serious open findings (per §1a); `fix all` adds deferred observation findings — axis-section prose is non-operative elaboration, read it only when an entry’s `fix` instruction needs context. For pre-contract reports, read every axis section and process every finding, regardless of what the verdict line says.

**Before removing anything, read `_shared/fo-pipeline-conventions.md` §Removal discipline.** A fix that removes a field, prop, function, or config entry without investigating its origin is a contract violation. Validation errors often mean the schema hasn't caught up with the intended model — the fix is to extend the schema, not to strip the content.

Process findings by axis severity:

1. **Verdict Rejected** — the change has a fundamental flaw (DNA violation, backward compatibility layer, storage policy bypass). Fix all failures before anything else.
2. **Axis B / D / E failures** — DNA alignment, forward-only compliance, and agent-facing clarity are hard failures. Fix these next. Do not skip without explicit user approval.
3. **Axis A / C / F / G findings** — structural correctness, ecosystem fit, pragmatism, and blind spots. Fix every recorded finding in the selected worklist. Once inside that worklist, a finding is not re-litigated: Fix cannot remove, demote, or waive it merely by calling it cosmetic, minor, or a preference. Address it even when the patch is one character, and verify the remedy on the reviewed candidate. Deferred observations outside `fix all` remain captured backlog, not skipped work.
4. **Spec compliance gaps** — missing or partial requirements from the original spec. Fix in order of importance.

**No discretionary skipping.** Every selected serious open finding must end the fix loop either `resolved` (verified in a follow-up round) or with an attributable disposition the contract allows — `disputed` or `waived` with the reason recorded and operator approval where the contract requires it. Reclassifying a recorded finding as cosmetic is not a disposition. If a finding is truly a false positive, the agent MUST explain why in the session output and get explicit user approval before disputing it — but the default is to fix, not to skip.

If the review used the legacy format (`[Critical errors]`, `[Warnings]`, `[Concrete refactor]`), map: Critical → priority 1, Warnings → priority 2, Refactor → priority 3.

For each finding:

- If it includes a concrete line range or code snippet, apply the change directly.
- If it is ambiguous, ask the user before changing — **except under an orchestrated queue run**: never call `ask_user_question` there. Auto-resolve the ambiguity with the recommended option and append a ledger entry `status: auto-resolved`; if the ambiguity falls in the hard-stop class (§Auto-resolve and log), append `status: open` + `parked: true` and park the item instead.
- Do not delete or weaken existing tests without explicit direction.
- Prefer minimal upstream fixes over downstream workarounds.

**Design deviations** — when the review report's frontmatter carries `designDeviations`, handle them by `resolution`: a `fix` deviation is an ordinary finding — the code returns to the RFC. An `amend` deviation edits the RFC in the same change: add the entry to the RFC's `## Deviations` section (`- <id> (review <reviewId>): <what changed>`) and update the affected criterion text and its probe alongside — an `amend` absent from `## Deviations` blocks the stamp (RFC-IMP-15), and a dangling `(review <reviewId>)` fails `rfc.validate` (V-49). Under an orchestrated queue run, an `amend` deviation whose rationale is unclear auto-resolves to `fix` (code returns to the RFC) — the conservative direction — with a ledger entry.

**Falsified-routes ledger** — before choosing a fix approach for a finding, read the plan's `## Falsified routes` section when the work item carries a plan file: a `Forbidden retry: yes` row rejects the approach unless you can state a new fact that invalidates its root cause. When a fix approach is abandoned after a real attempt, append a row (route, root cause, falsified-at evidence) before moving on — when no plan file exists, record the falsified route in the session output instead. See `_shared/fo-pipeline-conventions.md` §Falsified-routes ledger.

**Blind-spot pass after two failures on one approach** — after two failed attempts on the same fix approach, and before the next retry or pivot, run the clean-context blind-spot pass defined in `_shared/fo-pipeline-conventions.md` §Blind-spot pass.

Reproduction-first: when a finding is a reproducible defect, invoke `fo-reproduce` **before** applying the fix — the verified red test is the fix's acceptance oracle ("make this verified test green without weakening the suite"). An `inconclusive` reproduction attaches its attempt log and the fix proceeds best-effort; the commit then carries no `Repro-Verified:`. Add a test under `regression <risk>` only when the finding names a concrete regression risk (that reason does not route through `fo-reproduce`); otherwise rely on the existing suite. Run the relevant package tests before the full build when that saves time.

### 3. Run scoped typecheck verification

**MUST NOT run root `root build` or `turbo run build`.** These commands build every workspace in the monorepo and are prohibitively expensive for iterative fix workflows. See root AGENTS.md §Build verification discipline.

Before running verification, classify the changes made in step 2:

- **Code changes** — any modification to executable source: `.ts`, `.tsx`, `.js`, `.mjs`, `.cjs`, `.astro`, `.json`, `.jsonc`, `.yaml`, `.yml`, `.css`, `.scss`, `.html`, `.vue`, `.svelte`, `.py`, `.go`, `.rs`, or any file that is imported/resolved at build time.
- **Comment-only changes** — changes inside `// ...`, `/* ... */`, `<!-- ... -->`, or `# ...` without any change to the surrounding executable code.
- **Documentation-only changes** — changes confined to `.md` files (including `AGENTS.md`, `README.md`, RFC files, ADR files, `docs/**`) that are not imported as code or rendered by the build.

If **all** changes are comment-only or documentation-only (no code changes whatsoever), **skip verification** and note in the session output:

> "Сборка пропущена: изменения затрагивают только комментарии или документацию, исполняемый код не изменён."

Otherwise, determine which workspaces were touched by the fixes in step 2 and run scoped typecheck verification for each:

- **For each touched `apps/*` workspace:**

  > Commands below assume RTK is installed. To check, run `rtk --version` (this is the detection command — it is not prefixed with `rtk` because it IS an `rtk` command). If `rtk --version` fails, RTK is not installed — run all commands without the `rtk` prefix.

```sh
  pnpm --filter <app-name> exec astro check
```

- **For each touched `packages/*` workspace:**

  ```sh
  pnpm --filter <package-name> run build:check
  ```

  (For packages, `build:check` is `tsc --noEmit` — a lightweight typecheck, not a full build.)

If a workspace cannot be determined from the diff, ask the operator which workspace to verify.

All scoped checks must pass. If any fails:

- Read the error output and identify the root cause.
- Fix the cause, not the symptom.
- Re-run the failing check.
- Repeat until all scoped checks pass.

### 4. Commit the fixes

Stage and commit the changes with a descriptive message.

```text
rtk git add ...
rtk git commit -m "fix(scope): ..."
```

Do not commit secrets, API keys, or unrelated changes.

### 5. Compass header update (fo-compass-annotate)

If the fix touched any source files (`.ts`, `.astro`, `.js`, `.mjs`, `.css`), invoke the `fo-compass-annotate` skill via the `skill` tool with `--changed` flag to update Compass headers (MODULE_CONTRACT, CHANGE_SUMMARY) on changed files. Wait for it to complete.

If no source files were touched, skip this step.

### 6. Documentation audit (fo-doc-audit)

This step is **always** performed — it is not optional and must not be skipped.

Invoke `fo-doc-audit` via the `skill` tool. It analyzes the session's changes, checks all documentation surfaces (AGENTS.md, README, Compass XML, `ref(forge.yaml bindings.paths.invariantsFile)`, templates, generated artifacts, generated command docs (COMMANDS.md, ecosystem.generated.yaml)), applies needed updates, and commits them separately. Wait for it to complete.

If `fo-doc-audit` reports that no updates are needed, state this explicitly and move on — the check itself is the mandatory part, not the outcome.

## Merge conflict resolution

When invoked to resolve an in-progress git merge or rebase conflict:

1. **See the current state** of the merge/rebase. Check git history and the conflicting files.
2. **Find the primary sources** for each conflict. Understand why each change was made and what the original intent was. Read commit messages, check PRs, check original issues/tickets.
3. **Resolve each hunk.** Preserve both intents where possible. Where incompatible, pick the one matching the merge's stated goal and note the trade-off. Do **not** invent new behaviour. Always resolve; never `--abort`.
4. **Documentation audit.** Invoke `fo-doc-audit` via the `skill` tool. It analyzes the merge changes, checks all documentation surfaces, applies needed updates, and commits them. If no updates are needed, it states this explicitly.
5. **Run automated checks.** Discover the project's automated checks and run them — typically typecheck, then tests, then format. Fix anything the merge broke. Follow the scoped verification rules in step 3 above.
6. **Finish the merge/rebase.** Stage everything and commit. If rebasing, continue the rebase process until all commits are rebased.

## Completion criteria

- Every finding in the selected worklist (`critical + warning` by default; every open/deferred finding under explicit `fix all`) was addressed with code changes or an attributable allowed disposition. No selected finding was skipped without explicit user approval for each individual skip.
- Root `root build` / `turbo run build` was **not** run.
- Scoped typecheck verification (`astro check` for touched apps, `tsc --noEmit` for touched packages) passes for every touched workspace, **or** verification was skipped because all changes were comment-only or documentation-only.
- At least one fix commit exists on the branch.
- `fo-doc-audit` was invoked and documentation surfaces were checked; any doc changes are committed separately.
- For bug diagnosis: the 6-phase loop in `bug-diagnosis.md` was followed, or phases skipped were explicitly justified.
- For merge conflicts: all hunks resolved, automated checks pass, merge/rebase completed.
