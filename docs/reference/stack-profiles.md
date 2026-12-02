# Stack Profiles

Stack profiles are the v10 scaffolding surface: a profile declares the workspace
layout, initial files, and install commands for a new project. Profiles are
shipped by their owning plugin — stack knowledge is owned by its stack plugin
(DNA-16) — with exactly one exception: `forge-shell`, the core-resident minimal
shell.

## Reference syntax

`forge create --profile <ref>` accepts these forms:

| Form | Example | Resolution |
| --- | --- | --- |
| qualified | `forge-astro/astro-site` | the owning plugin's profile namespace; fetched from npm at create time when not installed locally |
| bare | `forge-shell` | unambiguous scan across core, installed plugins, and the fetch cache — ambiguity refuses with CREATE-PROFILE-02 |
| file | `./my-profile.yaml` | a local profile file — the authoring loop for plugin developers |
| pinned | `forge-astro/astro-site@1.2.3` | qualified form with an exact-version pin |

## The v10 profile surface

| Profile | Owner | Description |
| --- | --- | --- |
| `forge-shell` | core (`@warpgogol/forge`) | the one core-resident profile — a minimal forge-governed project shell with no stack |
| `forge-typescript/typescript` | `@warpgogol/forge-typescript` | TypeScript project with TS gates |
| `forge-system/system` | `@warpgogol/forge-system` | system-hub repository (products, edges, queue) |
| `forge-astro/astro-site` | `@warpgogol/forge-astro` | Astro content site: typed collections, sitemap+mdx, strict TS, plain-CSS tokens, CI + removable GitHub Pages deploy |

## Create-time resolution (fetch-on-bootstrap)

In an empty directory there is no installed plugin, so a qualified reference is
resolved by fetching the plugin tarball from npm at create time:

1. The packument is read once; the highest version whose `peerDependencies`
   range on `@warpgogol/forge` admits the running CLI version is selected.
2. When no compatible version exists, creation refuses with a typed error
   (CREATE-PROFILE-03) naming the required CLI upgrade — never scaffold a
   project born failing.
3. The exact resolved version is recorded into the scaffolded `package.json`
   and `forge.yaml`; the fetch is read-only (no lifecycle scripts execute).
4. Offline reuse: a previously fetched tarball is served from the fetch cache;
   `--offline` restricts resolution to the cache.

Post-create steady state resolves the profile from the project's own pinned
dependency — provenance stays in the consumer's lockfile.

## Removed v9 profiles

The v9-era core surface scaffolded projects wired to packages that no longer
exist. Per the forward-only triage (RFC-0026) they are removed, not parked.
Referencing one refuses with CREATE-PROFILE-01 naming the resurrection path:

| Removed id | Reason | Resurrection path |
| --- | --- | --- |
| `knowledge` | `@warpgogol/werkstatt-knowledge` has no v10 successor | a plugin claims the knowledge domain and ships its own profile |
| `godot-game` | no v10 plugin home exists for the Godot stack | a godot plugin ships `forge-godot/godot-game` |
| `phaser-game` | no v10 plugin home exists for the Phaser stack | a phaser plugin ships `forge-phaser/phaser-game` |
| `site-workshop` | werkstatt-studio private machinery — never belonged in the public CLI artifact | none |

## Shipping a profile from a plugin

1. Place `<id>.yaml` under `profiles/` in the plugin package.
2. Declare `registers.profiles: profiles/` in `forge.plugin.yaml`.
3. Include `profiles` in the package.json `files` field — otherwise the
   profile never reaches npm.
4. A relative `rootAgentsMdTemplate` travels with the profile: the namespace
   scan records the directory in a non-enumerable trust marker so template
   resolution stays inside plugin-owned directories (absolute paths in
   consumer-authored profiles remain rejected).
5. Follow the `forge-shell` v10 shape conventions — do not invent per-profile
   variations: `schema: forge/stack-profile@1`, `__PROJECT_NAME__` placeholder,
   install lines via `pnpm add -wD`, Node 24 engine floor.
