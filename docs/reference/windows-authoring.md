# Windows authoring reference

This document is the durable native-Windows authoring reference for the Forge monorepo. It complements `docs/onboarding/windows-parallel-development.md`, which is the operator-facing onboarding path.

## Supported shape

Native Windows authoring uses:

- Windows 10/11 with Git for Windows;
- Node.js 24 or newer;
- pnpm through Corepack;
- a local fixed NTFS path short enough for `node_modules` depth;
- `git config --global core.longpaths true` before cloning;
- LF-pinned checkout bytes from the repository root `.gitattributes`.

The ordinary authoring loop is native-first:

```powershell
git clone git@github.com:syrokomskyi/forge-workshop.git
cd forge-workshop
git checkout develop
corepack enable
pnpm install --frozen-lockfile
pnpm run build
pnpm run lint
pnpm run typecheck
node scripts/verify-scoped.mjs
```

Do not use WSL for ordinary authoring unless a specific task is explicitly in the posix-only remainder below. Do not clone into `/mnt/c` when WSL is used for such a task.

## Test taxonomy

Test files ending in `*.posix.test.ts` are POSIX by subject. On win32, `packages/forge/vitest.config.ts` excludes exactly the `**/*.posix.test.ts` glob. POSIX platforms run the full suite unchanged.

A test is POSIX-classified only when its subject is POSIX-bound behavior, for example:

- verifier evidence construction or evidence-consult judgment;
- governed correctness-gate or governed-flow verdict behavior depending on that evidence;
- fd/inode pinning, `/dev/fd`, or POSIX `/dev/null` semantics as the subject;
- executable-bit/chmod semantics asserted as behavior.

Writing a shell hook fixture is not sufficient for classification: Git for Windows provides `sh`, and shell-level hook behavior can be portable. If a test is portable by subject but uses a POSIX-only helper, fix the test or helper — do not reclassify for convenience.

When a new POSIX-by-subject test is necessary, name it `*.posix.test.ts` and state the reason in its module header. When a test touches verifier/evidence vocabulary but is deliberately portable, include a `portability-justification:` line explaining why. `packages/forge/src/tests/test-taxonomy-audit.test.ts` audits both rules and prints the current portable/posix-only counts.

## Scoped verification

`node scripts/verify-scoped.mjs` remains the direct-mode compensating control before commits under `packages/forge/{src,os,skills,test}`. On win32 it reports selected posix-only files explicitly as excluded, for example:

```text
Platform win32: <portable-count> portable test file(s), <posix-count> posix-only excluded (*.posix.test.ts)
```

An exclusion report is evidence, not a failure. A watched source change with no portable selected test still requires operator judgment: choose a relevant portable test explicitly or document why the change is only verifiable in the POSIX contour.

## posix-only remainder

Until RFC-0075/RFC-0079 redesign the evidence verifier trust boundary, these remain POSIX-only in authoring:

- judged verifier evidence and evidence-consult behavior;
- governed correctness-gate execution;
- governed flow operations whose verdict path consumes judged evidence;
- the `*.posix.test.ts` suite.

Typed refusal is intentional. Do not bypass it with WSL path translation, accidental shell fallback, or deletion of evidence.

## CI evidence

`.github/workflows/ci.yml` contains the `windows-authoring` job on `windows-2022`: long-path configuration before checkout, install, build, lint, typecheck, and the portable vitest subset with failure diagnostics. `.github/workflows/deep-verify.yml` carries the on-demand full portable Windows suite. Certification rows in `platform-support.md` may be updated only from a concrete green run recorded in `docs/rfcs/verification/rfc-0074-windows-authoring.yaml`.
