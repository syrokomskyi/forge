# Optional system federation

Forge vNext core owns exactly one generic business topology: a direct-mode business control plane plus managed session-mode products under `products/`. Core commands create, adopt, extract, target, validate, and open sessions for those products.

Advanced multi-business federation is **optional plugin functionality** supplied by `@warpgogol/forge-system`; it is not required infrastructure and is not part of the default core command surface.

## Core topology

- the business root carries `forge/business@1` metadata and the authoritative npm-released Forge runtime;
- `business.roster` names the core business roster <!-- pkg-health-12: forge.yaml config key, not a command --> (`forge/business-roster@1`); it defaults to `system/products.yaml` for a simple business;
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


## Closing ready work completed elsewhere

`system.task.move --task T-NNNN --to done --reason "completed outside this queue" --completed-elsewhere RFC-0123:abcdef1` records external completion without dispatching redundant work. A ready task can also move to `cancelled` with a reason. The completion reference accepts an RFC/ADR id with an optional 7–40 digit hexadecimal commit, a commit alone, or a task id. It is recorded as operator-supplied provenance; move does not clone a product or prove the referenced work. Review the reference before closing. Status reports `completion: elsewhere`, while dispatch, report and integratedCommit remain unchanged.

External completion writes `forge/system-task@2`; upgrade every consumer of the queue before the first such transition. The new reader also accepts @1. Reopened tasks retain previous attempt data, and status exposes a previous branch separately from the active branch.
