# Managed-product verifier CI

Managed products do not host Forge authority. Their GitHub workflows must therefore not invoke a product-local `pnpm exec forge`, install `@warpgogol/forge` into the product dependency tree, or emulate the private business control-plane checkout. Managed-product CI is external verifier evidence only.

## Workflow shape

Provision a temporary closure outside the checkout, install exact operator-approved npm versions there, and invoke `ci.validate` from that closure:

```yaml
name: Verifier

on:
  pull_request:
  push:
    branches: [main, develop]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  verifier:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - name: Checkout
        uses: actions/checkout@v5
        with:
          persist-credentials: false

      - name: Enable Corepack
        run: corepack enable

      - name: Setup Node.js
        uses: actions/setup-node@v5
        with:
          node-version: "24"
          cache: "pnpm"

      - name: Install product dependencies
        run: pnpm install --frozen-lockfile

      - name: Provision Forge verifier closure
        shell: bash
        run: |
          set -euo pipefail
          closure="$RUNNER_TEMP/forge-verifier-closure"
          mkdir -p "$closure"
          cat > "$closure/package.json" <<'JSON'
          {
            "name": "forge-verifier-closure",
            "private": true,
            "type": "module",
            "dependencies": {
              "@warpgogol/forge": "<exact-forge-version>",
              "@warpgogol/forge-typescript": "<exact-plugin-version>",
              "@warpgogol/forge-astro": "<exact-plugin-version>"
            }
          }
          JSON
          npm install --prefix "$closure" --ignore-scripts --no-audit --no-fund

      - name: Run read-only Forge validators
        shell: bash
        run: |
          set -euo pipefail
          closure="$RUNNER_TEMP/forge-verifier-closure"
          "$closure/node_modules/.bin/forge" ci.validate \
            --closure "$closure" \
            --command astro.config.validate \
            --command astro.content-collections.validate \
            --command ts.tsconfig.validate \
            --command ts.strict.mode.validate \
            --json
```

Adjust the plugin set and command list to the product profile. The versions are part of the reviewed workflow diff; do not read them from product-controlled files.

## Rules

- The closure directory must be outside the product checkout. `ci.validate` refuses a closure inside it.
- Product `plugins:` entries activate validators, but verifier mode loads only npm entries explicitly declared in the closure's own dependency manifest. Project-local plugin entries are refused.
- Only plugin commands declared as non-mutating offline validators are eligible. Lifecycle, policy, integration, signing, and push commands are outside this runner's contract.
- The workflow is evidence for branch protection. It does not replace control-plane sessions, correctness judgment, attestation, or release authority.
- Public products can use this shape because it needs only public npm packages; it does not expose or require the private control-plane repository.

## Rollout prerequisites

`ci.validate` and the read-only metadata on first-party validators must be present in the published closure versions. Do not point a product workflow at versions published before those changes; it will fail closed, by design.
