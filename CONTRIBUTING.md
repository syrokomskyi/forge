# Contributing to @warpgogol/forge

Forge's canonical source lives in a private monorepo; this repository is the published standalone form, regenerated on every release. Contributions still flow through here:

- **Issues** — open them here. Bug reports, docs inconsistencies, and feature requests are all welcome.
- **Pull requests** — open them here. A maintainer reviews the patch, ports it into the upstream monorepo, and it ships back to this repo in the next release — you're credited in the commit message and release notes.
- **Direct edits to this repo** — small, self-contained fixes (typos, docs, examples) may be merged here directly if they don't conflict with the generated tree; the upstream port happens on the next export regardless.

## What a good patch looks like

- Keep changes small and typed (`pnpm run typecheck`, `pnpm run lint`, `pnpm test` must pass).
- `src/` is portable — no `@warpgogol/*` imports; helpers accept `io?: WorkspaceIO` as an optional type-only parameter.
- Skills live in `skills/` (canonical source) — never edit `.agents/skills/` twins.
- New commands are registered in `src/command-modules.ts` `loadForgeCommandModules()` — a module not listed there is unreachable via `forge <cmd>`.

## Development setup

```sh
git clone https://github.com/syrokomskyi/forge.git
cd forge
pnpm install
pnpm run build
pnpm test
```

Requires Node.js 24 or newer and the pnpm version pinned by the source workspace.

## Authoring workspace bootstrap

In the Forge source workspace, prepare a fresh session before running broad suites:

```sh
pnpm install --frozen-lockfile
pnpm -r run build
```

First-party plugin and conformance-consumer tests resolve sibling package `dist` exports, so an install alone is insufficient. Run package-owned suites from their package root; some subprocess fixtures deliberately resolve their entrypoint relative to that root.

The tracked `.forge-selfhost` directory is a test harness for the published npm artifact, separate from governance authority. Its dependencies must be available before `test/self-host.test.ts`; provision that harness with `pnpm --dir .forge-selfhost install --frozen-lockfile` when absent. Never use its executable to govern a managed product. Managed governance commands remain routed through the enclosing business-root runtime and its product target.

After bootstrap, the previously sensitive suites are `packages/forge/test/first-party-plugin-e2e.test.ts`, `packages/forge/test/self-host.test.ts`, and `packages/forge/os/conformance/handlers/tests/conformance-package-consumer.test.ts`. A failure before bootstrap is not evidence that the source change broke those contracts; rerun against the prepared candidate and report any remaining failure.

## Security

See [SECURITY.md](SECURITY.md) — report vulnerabilities privately, not in public issues.
