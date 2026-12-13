# Getting started

Forge vNext is a **business control plane**. One npm-released Forge runtime at the business root governs every managed product. Products do not install or execute their own Forge runtime.

## Prerequisites

- **Node.js** 24 or newer — [download from nodejs.org](https://nodejs.org)
- **pnpm** — enable with `corepack enable pnpm` after installing Node.js
- An AI-powered IDE that reads `AGENTS.md`

## Create a standalone project

Use standalone mode when you want one lightweight project without a business control plane:

```sh
mkdir my-project
cd my-project
pnpm dlx @warpgogol/forge@latest project.create --profile <profile>
```

The command creates the project **in place**; it never creates an outer directory. The standalone result hosts its own npm-installed Forge runtime and uses session mode.

## Create a business control plane

Create the intended business folder first, then run Forge inside it:

```sh
mkdir my-business
cd my-business
pnpm dlx @warpgogol/forge@latest business.create --first-product alpha --profile <profile>
```

This creates:

- the business control-plane repository at the folder root;
- the first managed product at `products/alpha`;
- the product roster at the default `system/products.yaml` path (override with `business.roster` when federation data needs that path <!-- pkg-health-12: forge.yaml config key, not a command -->);
- managed-product instructions that tell agents to stop and ask the operator to open the business folder.

The business root is **direct-mode only**: no Forge autosessions or session worktrees are opened for the control plane itself. Managed products remain session-mode repositories.

## Work on a managed product

Open the business root in your IDE and target the product explicitly:

```sh
forge validate --product alpha
forge flow.open --kind session --slug my-change --product alpha
```

Product build/test/validation commands are evidence-producing subprocesses. Product `forge.yaml` files are data inputs; product-local hooks, shell strings, plugin overrides, and Forge binaries are never governance authority.

## Lifecycle commands

```sh
forge business.project.create --id beta --profile <profile>
forge business.project.adopt --id gamma --from /path/to/standalone
forge business.project.extract --id gamma --to /path/to/standalone
```

Adoption physically moves a clean standalone repository into `products/`, strips product-local Forge authority, and registers it. Extraction is the inverse. Mutating lifecycle commands support `--dry-run` and write interruption journals under the repository's git state.

## Verify project health

From a business root:

```sh
forge validate --product <product>
```

From a standalone project:

```sh
pnpm exec forge doctor
```

## Next steps

- [Why Forge?](concepts/why-forge.md) — understand the philosophy
- [Project contract](concepts/project-contract.md) — learn about `forge.yaml`
- [RFC and ADR workflows](guides/rfc-adr.md) — start making decisions
- [CLI reference](reference/cli.md) — all commands
