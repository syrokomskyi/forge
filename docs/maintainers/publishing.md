# Publishing @warpgogol/forge

## How it works

1. The source lives in the Forge product repository under `packages/forge/`; its sibling packages are built in the same source workspace.
2. [`@warpgogol/repo-extract`](https://github.com/syrokomskyi/repo-extract) extracts the package into the standalone [syrokomskyi/forge](https://github.com/syrokomskyi/forge) repository, flattening to repo root and stripping workspace dependencies.
3. The generated GitHub Actions CI workflow (`.github/workflows/ci.yml`) runs on every push to `main`: lint → typecheck → build → test → `npm publish --provenance --access public`.
4. The `NPM_TOKEN` secret must be set in the [repository settings](https://github.com/syrokomskyi/forge/settings/secrets/actions).

## Triggering a new release

Release, outbound publication and the subsequent business runtime pin update follow their operator authorization paths (RFC-1499). For a managed Forge product, use the business-root-owned runtime in the approved Forge product context. A control-plane wrapper may allow integration targeting but deny `flow.cut`, `flow.digest` and `flow.push` at the business root; `--product forge` does not override that denial. Use a central wrapper only when its policy sanctions that exact command and target. The product-context invocation shape below requires the operator's release authorization; set the executable to the actual business authority, not a local worktree install:

```sh
forge_authority=/absolute/path/to/business/node_modules/.bin/forge
"$forge_authority" flow.cut --lines forge --dry-run --json
"$forge_authority" flow.cut --lines forge --json
"$forge_authority" flow.digest --json
"$forge_authority" flow.push --digest <digestId> --json
```

`flow.cut` + `flow.push` (RFC-1490/1491/1499) is the **only** supported export path — the retired `scripts/publish-forge.mjs`/`bump-forge.mjs` were removed by the fixed-branch switch-over. The pipeline:

1. `flow.cut --lines forge` bumps `packages/forge/package.json` + `forge.yaml` `syncedVersion` via verified JSON-equal replacements (FLOW-CUT-11), lands `chore(release): forge@X.Y.Z` into `develop` under the integration lock + gate, fast-forwards `main`, and writes the `forge/release-tag@1` annotated tag. A `major` level requires `ALLOW_MAJOR_BUMP=1` (FLOW-CUT-05). Reruns resume from the tip's `chore(release):` subject — no version is ever skipped.
2. `flow.push --digest <id>` pushes `develop` + `main` + new tags atomically, then extracts the package **at the tag** via `repo-extract` — only committed tag content is exported. Transport-class git push failures (`No route to host`, DNS/connectivity resets and similar stderr-classified transients) retry with bounded backoff — four attempts total, 1/3/8-second delays — while refusal-class failures (non-fast-forward, auth, hooks, permissions, unknowns) never retry. Inside business topology the destination is `<businessRoot>/exports/<destName>` after pre-push resolution and closed-world validation (RFC-0047); the legacy `../packages/forge` destination applies only outside business topology. Before any extract runs, the `preflight-extract-gates` step (RFC-1517) refuses two source-derivable defect classes in milliseconds: a `CHANGELOG.md` at the ref without the `[<version>]` section being published (`FLOW-PUB-01` — write the section before publishing per the packages/AGENTS.md publish-order rule) and a shipped file's `../` path literal resolving outside the package root (`PKG-HEALTH-10`, reported at file:line — the same durable rule `forge.package.health` runs on routine checks). Both refusals leave `repo-extract` unspawned; the post-extract changelog gate below stays as defense in depth. Escapes for justified non-path literals: a same-line `// pkg-health-10: <reason>` comment (source files), or a `pkgHealth10Suppressions:` path list in `extract.config.yaml` for files that cannot carry comments (JSON) or whose literal sits inside a fixture string. Doc files (`.md`) and binaries are exempt — prose links are never resolved, and `tsconfig.json`/`package.json` literals rewritten or tolerated by repo-extract belong on the config list.
3. `hooks/extract-verify.sh` verifies the extract with `scripts/verify-extract.mjs` — the check surface is parsed from the extract's own `.github/workflows/ci.yml` in document order (true CI parity: never narrower, never wider than the publish gate), plus a changelog gate that requires a `[<version>]` section in `CHANGELOG.md`. The forge extract CI declares no test step because monorepo-context tests reference sibling packages absent in the extract layout — extraction test fidelity is a separate tracked problem; the typescript extract CI does declare test and verify runs it there.
4. On a non-fast-forward rejection the push reconciles once with `merge -s ours` (the local tree stays the authoritative export) — never force-push. A tag whose extract fails after the refs landed stays pushed-but-unpublished: journal records are suppressor-only (they hide the tag from `digest.tags` but never mint a retry), so recovery is an explicit `repo-extract` republish or `flow.publication.retire`, never an automatic retry.
5. CI on GitHub picks up the push and publishes to npm automatically. For extract lines declaring `ci.publish`, `publishTag`/`flow.push` does not report the publication complete until the exact npm version-document endpoint returns 200; the bounded poll (30 minutes, 15-second interval) carries attempts and elapsed processing latency in `publications[].npmVisibility`. A timeout fails the publication row after the export push and recovery remains `flow.publication.retry` — the row is deliberately not certified installable early.

**Do NOT invoke `repo-extract` directly for releases** — it bypasses verification and the clean-source contract.

After CI completes, the exact-version registry evidence should already be present in the `flow.push`/`flow.publication.retry` publication row. If the bounded poll timed out, verify the exact version document (`https://registry.npmjs.org/<pkg>/<ver>`, with the scoped slash percent-encoded) before any dependent cut or pin upgrade; never use the dist-tag alone as proof.

Upgrade the business authority pin deliberately after publication, then replay each affected original case through that installed runtime. A local tarball with the old nominal version is candidate evidence only. Keep the actual published version, package integrity and consumer observation with the closure record.

## Version

The version in `packages/forge/package.json` is the source of truth. Do NOT set `versionBump` in `extract.config.yaml` — `repo-extract` applies it on top of the monorepo version, causing auto-increment on every extract.

## publishConfig

`publishConfig` in `package.json` overrides local exports with `dist/` paths during `npm publish`. The `dist/` directory is built by CI before publishing.

## CI

The CI workflow is generated by `repo-extract` from `generateCiWorkflow` in `packages/repo-extract/src/fs/transform.ts`. Changes to the embedded `.github/workflows/ci.yml` are overwritten on the next extraction — edit the generator, not the embedded file.

## Operational lessons (2026-12 release cycle)

Hard-won facts from the 10.13.x–10.15.0 release series — read before cutting:

- **Coupled lines are sequential, never parallel** — cut the dependency first and let `flow.push` reach a visible `npmVisibility` row for it, then cut the dependent. If the bounded poll times out, use the exact npm version-document endpoint as the manual fallback (`curl https://registry.npmjs.org/<pkg>/<ver>` → 200; the dist-tag lags minutes). The repo line needs a pending commit in every cut — an intervening `flow.integrate` of any session supplies it.
- **Run `flow.cut --dry-run --lines <id> --json` first** — one pass names every blocker (missing changelog sections, dirty tree, wrong branch) before the real cut burns minutes in preflight.
- **Resolve governance authority before invocation.** Managed products use the enclosing business runtime and product target, including integration; a missing worktree-local Forge binary is expected. Standalone source development can use its own built CLI.
- **Prepare the gate dependencies in a fresh source worktree.** Run the source install and workspace build described in CONTRIBUTING.md. These dependencies support the tests and hooks; they do not supply a managed product's governance authority. A missing setup hook reports skipped rather than claiming the install ran.
- **Consumer-testing a release must not nest the scaffold inside a harness-dirtied ancestor.** A harness that installs the CLI in `/tmp/x` and scaffolds the test project in `/tmp/x/site` lets Node resolution walk upward into the harness `node_modules` and pick wrong dependency copies (observed: CJS `cookie@0.7.2` shadowing astro's ESM `cookie@2.0.2`, breaking `astro build` with a phantom `parseCookie` export error). Keep harness modules and the scaffold in sibling trees.
- **`hooks/**` is frozen by CORR-GATE-02** — changes to hook files are refused in ordinary sessions. The legal path is an isolated session integrated with `flow.integrate --accept-weakening "<reason>"` (the flag requires a value), on an explicit operator-delegated decision.
- **Verify file existence with `python3 -c "import os; os.path.exists(...)"` or `git status`, never `rtk ls`** — the rtk wrapper drops and truncates entries in crowded directories (F-0026/F-0115) and produced phantom listings twice during the 10.14.x consumer verification.
- **pgrep self-match**: checking for a running process with `pgrep -f <pattern>` matches the probing shell's own command line when the pattern appears in it — exclude self (`pgrep -f <pat> | grep -v $$` context) or use the lockfile's recorded pid, before concluding a process is alive.
- **GitHub Actions outages lose push events retroactively** — a push made during an Actions major outage may never trigger CI even after recovery. Detect by comparing the extract repo's `main` sha against `gh run list`; the recovery is an empty commit to the extract clone's `main` (never a force-push), which re-fires the publish workflow with provenance intact.
