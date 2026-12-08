# Optional system federation

Forge vNext core owns exactly one generic business topology: a direct-mode business control plane plus managed session-mode products under `products/`. Core commands create, adopt, extract, target, validate, and open sessions for those products.

Advanced multi-business federation is **optional plugin functionality** supplied by `@warpgogol/forge-system`; it is not required infrastructure and is not part of the default core command surface.

## Core topology

- the business root carries `forge/business@1` metadata and the authoritative npm-released Forge runtime;
- `business.roster` names the core business roster (`forge/business-roster@1`); it defaults to `system/products.yaml` for a simple business;
- managed products live below `products/` and carry `forge/managed-product@1` metadata;
- standalone projects carry `forge/standalone-project@1` metadata and host their own runtime.

## Optional federation plugin

When `forge-system` is explicitly installed and declared in `plugins`, it owns the advanced federation commands:

```sh
forge system.map.validate
forge system.products.status
forge system.product.register
forge system.task.create
forge system.task.move
forge system.task.dispatch
forge system.task.collect
forge system.task.status
forge system.friction.scan
forge system.outbox.scan
forge system.versionset.record
```

These commands are for fleet/federation coordination across businesses or external product estates. They are not needed to create or operate a normal Forge business. A business root never becomes a session-mode superfolder hub merely by installing the plugin.

## Roster-path coexistence

The default simple-business roster path is `system/products.yaml`. When the optional federation plugin is used in the same root, reserve that path for federation data (`forge/system-products@1`) and set the business manifest explicitly:

```yaml
business:
  schema: forge/business@1
  roster: system/business-products.yaml
```

Roster IO and lifecycle commands honor that configured path. The value must stay relative to the business root; absolute and escaping paths are rejected.

## Boundary rule

Do not implement stack-specific or Warpgogol-specific migration behavior in Forge core. Core owns generic lifecycle mechanics only. Federation policy, external product estates, version-set coordination, and cross-business task routing belong to the optional plugin layer.
