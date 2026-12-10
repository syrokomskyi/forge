# Business export zones

RFC-0047 defines how a business control plane declares and validates the single publication-mirror zone used by governed `flow.push` publication.

## Zone declaration

A business that publishes package lines declares exactly one zone in its root `forge.yaml`:

```yaml
business:
  schema: forge/business@1
  role: business-control-plane
  mode: direct
  forgeVersion: 11.0.13
  productsDir: products
  roster: system/business-products.yaml
  exportsDir: exports
```

`exportsDir` is a literal contract, not a configurable path degree of freedom: the only accepted non-absent value is `exports`. Businesses without publication lines may omit it. A package-line publication inside proven business territory without the declaration refuses with `FLOW-PUSH-18` before refs are pushed and before `repo-extract` is spawned.

## Export-line registry

The registry lives at the fixed path `system/export-lines.yaml`:

```yaml
schema: forge/business-export-lines@1
lines:
  - id: forge
    packageName: "@warpgogol/forge"
    remote: git@github.com:syrokomskyi/forge.git
```

The fixed path is convention, not a second knob. Entries carry only `id`, `packageName`, and `remote`. They never carry stored lifecycle state. The schema is strict and closed. An `id` is one safe direct-child path segment matching `^[A-Za-z0-9][A-Za-z0-9._-]*$` (maximum 128 characters); separators, parent traversal, leading dots, and whitespace are invalid because the id becomes `<businessRoot>/exports/<id>`.

## Derived state vocabulary

Export-line state is always derived on read. The closed vocabulary is `live | frozen`; there is no third state and no persisted state file.

A line is `live` when exactly one eligible active managed-product source extraction config claims its `destName`. Zero eligible active claimants mean `frozen`. Two or more eligible claimants are a validation error, never an arbitrary winner.

Eligibility reads only durable source-side evidence in roster-active primary product checkouts:

- the claimant's `destName` equals the registry line id;
- the source package `name` equals registry `packageName`;
- the extraction config `git.remote` equals registry `remote`;
- the config does not declare business-invalid `destBase` or `lockDestination` pinning.

Session worktrees named `<product>@…` are never scanned. Extract configs copied into export mirrors are output bytes, never authority and never evidence of liveness.

## Mirrors are artifacts

Generated publication mirrors are artifacts, not authority. Agents must never edit files inside `exports/`, `packages/` mirror zones, or `products/packages/` mirror zones as a way to fix source behavior. Correct the source package, registry, or control-plane declaration instead.

Physical export-zone scanning is deliberately shallow: only direct children of the zone are classified. A valid materialized mirror is an independent git repository. Missing mirrors are reported as `absent`; because the zone is ignored/generated, absence alone is not a validation failure on a fresh control-plane checkout. A present zone that cannot be scanned is fail-closed evidence (`BIZ-EXPORTS-10`), not an empty zone.

## Closed-world validation

`business.validate` evaluates the declared zone as a read-only topology surface in addition to consumer-declared validation surfaces. It fails closed for divergence in either direction:

- an undeclared physical zone entry is `BIZ-EXPORTS-04`;
- an active source extraction config whose `destName` has no registry entry is `BIZ-EXPORTS-09`;
- duplicate claimants, invalid physical entries, malformed active configs, identity mismatches, unsafe `destName` segments, malformed workspace or `lockDestination` evidence, unscannable physical-zone, roster, or active-primary evidence, and legacy destination pinning are error-severity export diagnostics.

Consumer validation surfaces still execute when export diagnostics exist; export evaluation is additive evidence, not a short-circuit.

## Publication behavior

In business topology `flow.push` resolves every publishable destination before the atomic refs push. A resolution failure refuses with `FLOW-PUSH-18` before any ref is pushed and before any extractor spawn. During publication the extractor receives:

```text
--dest <businessRoot>/exports/<destName>
```

The publication row, verification environment, destination push, and journal entry all use that same resolved path.

Outside business topology the legacy standalone contract remains unchanged: no `--dest` is passed, `destBase` still applies, and the destination anchor remains `dirname(primary)`.

## Release and migration sequencing

The engine implementation does not physically migrate mirrors. The safe sequence is:

1. release the upgraded Forge engine;
2. upgrade the business control plane to that release;
3. declare `exportsDir` and `system/export-lines.yaml` in the control plane;
4. materialize or move publication mirrors into `exports/`;
5. update any external repository names/remotes as separate operator-controlled migration evidence;
6. retire legacy mirror locations only after the new zone validates cleanly.

Do not release the `forge-typescript` line during the migration window in which its destination is being renamed. Releasing it too early can publish to the wrong side of the rename. The GitHub repository rename itself is operator-controlled and is not performed by Forge implementation code.

Migration completeness is proven by operator-approved migration evidence. Forge validation reports the closed-world topology honestly; it does not treat ignored generated directories as tracked state.
