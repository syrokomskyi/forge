# The fixed branch model

Forge repositories adopt a fixed branch model: two long-lived branches and
short-lived session branches in sibling worktrees, all driven by `flow.*`
commands. Repositories created with `forge create` are born adopted;
existing repositories adopt when the operator runs `pnpm exec forge
flow.install`.

## Branches

- `develop` — integrated work. Sessions merge here through `flow.integrate`;
  it is never committed to directly.
- `main` — released work. It moves only through release operations
  (`flow.cut`, `flow.fix`, `flow.backmerge`).
- `auto/<kind>-<YYMMDD>-<NN>-<slug>` — session branches, created by
  `flow.open` and registered in `forge/registry.yaml`.

The committed guard (`hooks/flow-guard.sh`, installed by `flow.install`)
refuses commits on `develop` and `main`, so the only way work lands is the
flow commands. Inspect state with `pnpm exec forge flow.check` — help:
`pnpm exec forge flow.check --help`.

Guard authority boundaries (RFC-0045 item 9):

- **Hook execution is primary-anchored.** `flow.install` pins
  `core.hooksPath` to the absolute primary `hooks/` directory, so hook
  events in every linked session worktree execute the primary checkout's
  bytes — never the session's own committed `hooks/` copy.
- **A moved or renamed primary checkout silently disables hooks.** Git
  does not error when the pinned directory vanishes — it simply runs no
  hooks. After moving the primary, run `pnpm exec forge flow.check`
  (detects the stale pin) and repair with `pnpm exec forge flow.install`.
- **The guard is workflow protection, not a security boundary.** A
  same-user process can edit `.git/config` or pass
  `git -c core.hooksPath=…` and bypass any local hook. Within the session
  model, hook-byte provenance is enforced at the integration merge point:
  `flow.integrate` refuses branch-authored hook content outright
  (FLOW-INT-22), so bytes on `develop` trace to `flow.install` regeneration
  or direct operator action — never to session branches. Operator-scope
  drift outside the model is repairable by re-running `flow.install`, which
  regenerates the owned bytes; it is not byte-verified at integration time.
  The guard exists so that the normal workflow cannot bypass review
  discipline by accident or by branch-controlled byte substitution.
- **Generated-repository exemption is develop-anchored.** The
  `forge.generated.yaml` marker exempts a repository only as committed on
  `develop`; a session planting or committing the marker inside its own
  branch does not exempt anything. Marker validity is defined by one exact
  canonical text shape shared byte-for-byte by the hook, `flow.check` and
  `flow.integrate` — exactly three lines in fixed order, the scalar values
  double-quoted:

  ```
  schema: forge/generated@1
  generator: "<generator>"
  source: "<source>"
  ```

  yaml-parseable but non-canonical content (extra keys, unquoted values,
  reordered or extra lines) exempts nothing anywhere. The governed→exempt
  transition never enters `develop` through session integration:
  `flow.integrate` refuses any branch whose diff introduces or validates the
  marker where `develop` carries no already-valid exemption (FLOW-INT-23) —
  adopting generated status is an operator-scope decision. The same
  merge-point scan refuses branch-authored hook bytes (`hooks/flow-guard.sh`
  and the three hook entry points, FLOW-INT-22): hook content reaches
  `develop` only through `flow.install` regeneration.

## Session close lifecycle

Every session carries an authoritative close-lifecycle state (RFC-0054):
`active`, `frozen-for-close`, `ready-to-integrate`, `blocked`, `integrating`,
`integrated`, `parked`, `discarded`. The record lives in repo-local operational
data (`.git/forge/lifecycle/`) and is projected into `flow.status` — it is never
re-derived independently per command. Sessions opened before the lifecycle
existed classify as `active` without rewriting history.

Freezing a session for close captures a close manifest: branch head sha, status
fingerprint, dirty inventory hash, actor, and evidence requirements (including
the independent-review binding of every detected implementation RFC). Any
worktree mutation after freeze invalidates the manifest and lifecycle commands
report the deterministic `session-changed-after-freeze` diagnostic
(`SESSION-CLOSE-01`) before mutating integration steps. `integrated`, `parked`,
and `discarded` are terminal for lifecycle automation but retain evidence.

## Integration ownership

Use one coherent product workstream per session, with multiple atomic commits. Before closing it, stop or hand off every writer using that checkout. Do not edit the session or primary checkout while integration is running; keep backups outside those trees. A sibling session has its own checkout and can continue independently.

Integration binds review and gate results to the candidate commit and content snapshot, merges the checked SHA, and rechecks the snapshot and branch before cleanup. `FLOW-INT-28` requires inspecting the changed session and repeating the affected checks; do not use automatic cleanup to erase the evidence. These comparisons detect observed drift but do not prevent arbitrary external writes or prove the absence of a transient edit restored between snapshots.

Unknown ignored evidence is retained during removal. Untracked release output is retained for an explicit decision. Ignored paths are classified by one taxonomy rather than command-specific cache rules: `durable-evidence` is preserved or relocated; `machine-local` is operator/machine state that requires holder inspection before removal; `regenerable` output may be removed because a command can rebuild it; and every unknown path remains protected fail-closed. Built-in regenerable roots include `node_modules` at any depth, `.turbo`, `dist`, `coverage`, and `.astro`; consumers may extend the regenerable and durable-evidence classes through `bindings.paths.regenerableCaches` and `bindings.paths.durableEvidence` in `forge.yaml`. Tracked files inside these directories remain part of the content snapshot. A directory such as `.mission/dist` is evidence, not an automatic cache exception. Install artifacts under `node_modules` are cleaned automatically during integrate and reported under `cleaned`; other cleanup remains explicit. A partial result distinguishes merge/release completion from cleanup completion and names the retained state.

For managed products, invoke lifecycle operations through the business-root authority and its supported targeting. A direct business control plane does not open a session for its own edits.

## Sessions

Every piece of work — a feature, a fix, an experiment — happens inside a
session worktree, never in the primary checkout:

```sh
pnpm exec forge flow.open --kind session --slug my-feature
```

`flow.open` registers the session, creates the `auto/…` branch, and returns
the worktree path — work and commit only there. `hooks/worktree-setup.sh`
(from your stack profile) runs inside the new worktree, e.g. copying `.env`
files and installing dependencies. Help:
`pnpm exec forge flow.open --help`.

## Integration

Review evidence is a close-time requirement, not an integration-time surprise (RFC-0081):
a session may transition to `ready-to-integrate` only when every implemented RFC in its delta carries
closable independent review evidence. `flow.integrate --dry-run` surfaces missing evidence as a
predictive `FLOW-INT-21` refusal before any mutating step, naming the close-time review workflow —
fo-review dispatches through `rfc.review.dispatch` with the configured default model — and the
post-rebase gate re-evaluates the same detection over the frozen candidate before the merge may land.

When a session is ready, the operator integrates it into `develop`:

```sh
pnpm exec forge flow.integrate --branch auto/session-260101-01-my-feature
```

`flow.integrate` rebases the session onto `develop`, runs the profile's
`hooks/integration-gate.sh` inside the worktree (typecheck, lint, tests — a
non-zero exit refuses), and fast-forwards `develop`. To abandon a session
instead, `pnpm exec forge flow.discard --branch <name>` removes the
worktree and its registry entry. Help: `pnpm exec forge flow.integrate
--help`, `pnpm exec forge flow.discard --help`.

The JSON envelope and the durable gate-run record carry `phaseTimings` for
the integration phases that were reached. Each entry names the phase,
duration, outcome, and whether the phase executed or reused a prior pass
verdict. Verdict reuse is narrow evidence reuse, not a heuristic cache: only
`review-evidence-gate`, `repository-gate`, and `correctness-gate` are
eligible, only a passing verdict is persisted, and the key is the exact
frozen input tuple (worktree freeze fingerprint, branch tip, rebase base,
and gate-script identity). Reused entries report `reused: true`, the frozen
input fingerprint, the original recording time, and the reused report path
when one exists. Rebase, regeneration, freeze, merge, and teardown always
execute. When a verdict is suspect, rerun with `flow.integrate
--no-phase-reuse`; the flag ignores the machine-local records and replaces
them with fresh passing evidence.

## Predictive integration preflight

`flow.integrate --dry-run` is the predictive close plan (RFC-0056): every gate
that can be evaluated before mutation — registration consistency, dirty-tree
classes, implementation approval, independent-review binding — produces a
structured `pass`/`refuse`/`warn`/`notEvaluated` verdict with stable rule ids in
the envelope's `preflight` surface. Checks that inherently depend on the rebase
or on gate execution report `notEvaluated` honestly instead of being silently
absent. Real integration reuses the same evaluation object rather than a
divergent ad-hoc sequence, and when the frozen post-rebase candidate's evidence
inputs differ from the preflight generation the refusal names the changed input
generation explicitly.

## Releases

Releases are derived from tags, never hand-written:

```sh
pnpm exec forge flow.cut                    # repository line
pnpm exec forge flow.cut --lines forge     # package lines
```

`flow.cut` computes the next version from the last reachable annotated
release tag, bumps version files, commits on `develop`, merges to `main`,
and tags the release. `flow.fix` opens a fix session against `main` for
urgent patches; `flow.backmerge` pulls `main` back into `develop`. Help:
`pnpm exec forge flow.cut --help`, `pnpm exec forge flow.fix --help`,
`pnpm exec forge flow.backmerge --help`.

For a centrally managed Forge release, coordinate the cut with in-flight
integrations from the business control plane. Inspect the active sessions and
wait for their integrations to finish, or have them rebase and re-run review
and verification against the advanced `develop` before integrating. A cut can
move `develop`; earlier candidate evidence does not authorize a different
revision. After publication, follow the control-plane pin upgrade procedure as
part of the release: verify the released package and the consumer's installed
version, then refresh generated guidance and rerun validation using that
pinned authority. A source change or tag alone does not update the consumer.

## Outbound

Nothing leaves the machine except through a reviewed digest:

```sh
pnpm exec forge flow.digest            # inspect what a push would publish
pnpm exec forge flow.push --digest <id> # the only outbound path
```

`flow.digest` assembles a risk digest — branches, tags, secrets scan,
workflow tag triggers — and the operator reads it before pushing.
`flow.push` refuses without a matching digest. `flow.hold` / `flow.unhold`
gate risky items. Help: `pnpm exec forge flow.digest --help`,
`pnpm exec forge flow.push --help`, `pnpm exec forge flow.hold --help`.

## State files

`forge/registry.yaml` (sessions), `forge/journal.jsonl` (operation journal)
and `forge/*.lock` live in the git directory of the primary checkout and are
managed exclusively by flow commands — never edit them by hand.

## Adoption

- `forge create` (RFC-1500) scaffolds, commits, and runs `flow.install`
  automatically; `--no-flow` opts out.
- `pnpm exec forge upgrade` reports `flow.state` (`adopted`, `not-adopted`, <!-- pkg-health-12: flow state name, not a command -->
  `exempt`, `guard-drift`) without changing the repository.
- `pnpm exec forge flow.install --dry-run` previews adoption for a
  repository created earlier; `pnpm exec forge flow.install` performs it
  and is safe to re-run (it also repairs guard drift).

Explicit implementation claims (`implement: RFC-NNNN`, scoped `implement`,
`rfc: implement`, or an `Implements:` Git trailer) are checked before integration.
FLOW-INT-26 refuses code for a local RFC/ADR whose committed candidate record is
not accepted or implemented. Documentation-only commits and references without a
local record do not require local approval. Preview performs the same check.

### Recovering an unregistered session branch

When work was committed on an unregistered branch that follows the fixed
`auto/<kind>-<YYMMDD>-<NN>-<slug>` grammar, register it in place instead of
replaying it by hand:

```sh
pnpm exec forge flow.open --adopt auto/session-260316-01-completed-work
```

`--adopt` is mutually exclusive with `--kind` and `--slug`; the adopted branch
is registered as a session. If a worktree is already checked out on that
branch, Forge registers that worktree in place. If none exists, Forge creates
the conventional session worktree without altering the branch tip. Adoption
does not create commits, sweep primary dirt, run the setup hook, rewrite
history, or judge the branch content. `flow.integrate` remains the judge of
the resulting candidate; re-run checks and obtain review bound to that
candidate before integration.

Adoption refuses with `FLOW-OPEN-13` when the branch is outside the `auto/`
grammar or is already registered. If part of the orphan already landed,
establish the exact remaining changes first: Git merge-base alone does not
prove the original session base. For a non-conforming branch, preserve it and
use the normal review/replay operator workflow rather than renaming history
silently.

### Integration lock wait

Use `forge flow.integrate --wait-lock <seconds>` to choose the live-holder wait budget. A value of `0` refuses immediately; values must be finite and nonnegative. On FLOW-INT-08, inspect `forge flow.peers` and `forge flow.status`, then retry after the named holder finishes. A timeout does not authorize breaking a live lock. `flow.cut --wait-lock` uses the same seconds convention.

### Durable mission state at teardown

Mission directories are gitignored durable evidence, not cache output. Every shared worktree-removal path inspects direct `missions/<id>/` children before deletion. A mission whose manifest is missing, unreadable, or whose `state` is anything other than `closed` refuses removal with `WT-GATE-01`; unreadable directory scans fail closed as well. A closed mission is moved byte-for-byte to the same relative path in the primary checkout before the worktree is removed. If that target already exists, removal refuses and leaves both directories unchanged for an operator merge decision.

The explicit override is `--allow-durable-state-removal` on `flow.integrate` and `flow.discard`. It converts the guard refusal into a warning, allows deletion, and appends a `durable-state-override` journal event naming the mission ids. Agents must not pass it without an operator decision. Closed-mission relocation is reported in the envelope under `teardown.durableStateRelocated` and journaled as `durable-state-relocated`.

### Teardown as a reported contract phase

When the fast-forward merge lands, `flow.integrate` journals the `integrate` event with `teardown: "pending"` before any teardown step runs, so a teardown failure never again makes a landed branch read as refused. After teardown, an `integrate-teardown` journal event records the outcome (`teardown: "completed"` or `"failed"`). `flow.status` surfaces this phase per branch.

The teardown sequence, shared by `flow.integrate` and `flow.discard`:

1. Resident processes whose working directory is inside the doomed worktree are stopped — SIGTERM, a 5000 ms grace, then SIGKILL — and recorded by pid and command. The directory is about to be deleted, so such a process cannot continue meaningfully; a process that ignores SIGKILL is recorded with `stopped: false` and removal proceeds. A FLOW-INT-31 warning lists the stopped processes. An invocation and its ancestors are excluded so a session shell can invoke its own cleanup.
2. Files under `.agents/memory/daily/` that have no counterpart at the same relative path in the primary checkout are copied there (never overwriting); files whose counterpart exists leave the primary bytes unchanged.
3. A worktree `docs/.index/checks/counters.jsonl` is merged into the primary file at the same relative path, appending only lines not already present.
4. The consumer `worktree-teardown` hook and `git worktree remove` run as before.
5. If the worktree directory still exists afterwards while no worktree is registered at that path, Forge removes the leftover shell and warns FLOW-INT-30 naming the path.

The JSON envelope reports the phase under `teardown`: `teardown.hook` (the consumer hook result), `teardown.residentProcesses` (pid, command, stopped per process), `teardown.memorySwept` (repo-relative paths copied into the primary), `teardown.countersJournalMerged`, `teardown.directoryRemoved`, plus the RFC-0082 `teardown.removed.machineLocal`/`teardown.removed.regenerable` inventories and RFC-0035 `teardown.durableStateRelocated`. The boolean `cleanedUp` equals `teardown.directoryRemoved`. Re-running `flow.integrate` for an already integrated branch verifies the disk: a surviving worktree directory resumes this sequence instead of reporting `cleanedUp: true`.

The JSON `processScan` records `observed`, `incomplete` or `unsupported`, the observed residents, inaccessible-entry count and excluded ancestry. `completeCensus` is always false: hidden PID namespaces, other users, opaque cwd entries and concurrent processes are outside this observation. On platforms without `/proc` the step records an empty list and emits no warning. Stronger process ownership needs a separately governed supervisor or host isolation boundary; this guard does not establish one.
## Integration phase timings (RFC-0097)

Every `flow.integrate` invocation accounts its wall time into named phases on the gate-run record, the journal `integrate`/`integrate-refusal` events, and the pretty `timings:` line.

- **Coverage phases**: `startup` (process boot), `resolve` (registry, worktree, freeze, and approval consults), `dirty-consult` (dirty-tree classification and remediation), plus the long-standing measured phases (`preflight`, `duplicate-id-scan`, `rebase`, `regeneration`, `review-evidence-gate`, `repository-gate`, `correctness-gate`, `finalization`, `teardown`, `recording`).
- **Wait phases** carry `waitedFor` (what the wait observed), `budgetMs` (the budget it ran under), and `endedBy` (`cleared` | `budget` | `refused`): `lock-wait` for the integration lock and `foreign-wait` for foreign in-flight operations on the primary. `flux-retry` records evidence-flux ride-out sleeps.
- **Sub-phases** carry a `parent` field (for example `preflight:ecosystem.manifest.validate` with parent `preflight`) and are excluded from the coverage sum because the parent span already covers their time.
- **`unattributedMs`** states the wall time no phase accounts for — wall minus the sum of non-sub-phase durations, clamped at zero. The coverage contract is at least 95% of wall accounted.
- An integration error that propagates still carries the accumulated timings onto the gate-run record, so coverage survives exactly the failures where it matters most.
