/*
<MODULE_CONTRACT>
<purpose>RFC-0043 business control-plane command topology catalog — the reviewed dispatch classification for the first-party Forge command surface. The CLI enforces it fail-closed at the authority root; absent commands are unknown. RFC-0045 adds the dual-scope (optional-context) classification.</purpose>
<non-goals>
  <item>No operator approval policy — mutating commands can still require review in the control plane.</item>
  <item>No product-local permission model — this catalog only decides business-root dispatch.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>F-0064: classify flow.publication.retry with its flow.push/flow.publication.retire siblings (deny at the business root)</item>
  <item>RFC-0051: classify product-local telemetry migration as context-targeted</item>
  <item>RFC-0053: classify product-local telemetry validation/export as context-targeted surfaces</item>
  <item>RFC-0048: classify product-shaped mechanical review dispatch</item>
  <item>RFC-0045: dual-scope optional-context classification for forge.doctor</item>
  <item>RFC-0101/RFC-0105/RFC-0107: close the new-command topology catalog debt exposed by scoped verification</item>
</CHANGE_SUMMARY>
*/

import type { ForgeCommandTopology } from "../types.ts";

/*
 * Topology is not approval. `allow` means the command is meaningful at the
 * business authority root; `require-product` means either the implementation
 * resolves `--product <id>` itself (`command`) or the CLI re-enters inside the
 * product checkout (`context`); `deny` means the current implementation is
 * known-incorrect at the root even with a product flag; `unknown` fails closed
 * until reviewed.
 */

const ALLOW = [
  "adr.archive",
  "adr.create",
  "adr.implement.stamp",
  "adr.list",
  "adr.validate",
  "audit.archive",
  "business.decision.create",
  "business.decision.list",
  "business.decision.resolve",
  "business.project.adopt",
  "business.project.create",
  "business.project.extract",
  "business.validate",
  "checks.contribution.report",
  "checks.counters.export",
  "checks.counters.validate",
  "codebase.measure",
  "context.assemble",
  "context.index.build",
  "context.slate.eval",
  "docs.archive",
  "exploration.archive",
  "exploration.list",
  "exploration.show",
  "env.probe",
  "forge.command.registry.export",
  "forge.ci.validate",
  "forge.plugin.discover",
  "forge.plugin.validate",
  "forge.profile.validate",
  "forge.skill.list",
  "forge.skill.validate",
  "forge.upgrade",
  "friction.add",
  "friction.validate",
  "instructions.budget.validate",
  "knowledge.authz.probe",
  "memory.compact",
  "metrics.aggregate",
  "naming.convention.lint",
  "note.frontmatter.validate",
  "note.link.validate",
  "note.orphan.detect",
  "plan.archive",
  "rfc.acceptance.run",
  "rfc.archive",
  "rfc.check",
  "rfc.command-lifecycle.validate",
  "rfc.create",
  "rfc.decision-log.generate",
  "rfc.dna.trace.generate",
  "rfc.dna.trace.validate",
  "rfc.graph",
  "rfc.implement.stamp",
  "rfc.index.generate",
  "rfc.index.validate",
  "rfc.list",
  "rfc.next-id",
  "rfc.pipeline.status",
  "rfc.review.lint",
  "rfc.review.surface-hash",
  "rfc.work.complete",
  "rfc.work.verify",
  "rfc.supersede.propose",
  "rfc.validate",
  "rfc.verification.emit",
  "rfc.verification.refresh",
  "rfc.verify.workspace",
  "session.archive",
  "session.audit",
  "session.audit.report",
  "session.list",
  "session.save",
  "session.validate",
  "spec.live.list",
  "spec.live.merge",
  "spec.live.rebuild",
  "spec.live.show",
  "spec.live.validate",
  "spec.materialize",
  "spec.status",
  "spec.validate",
  "system.friction.scan",
  "system.map.validate",
  "system.outbox.scan",
  "system.product.register",
  "system.products.status",
  "system.task.collect",
  "system.task.create",
  "system.task.dispatch",
  "system.task.move",
  "system.task.status",
  "system.versionset.record",
  "telemetry.report",
  "trajectory.index",
  "trajectory.outcome.record",
  "trajectory.recall",
  "workflow.lint",
  "workflow.list",
  "remediation.briefing",
  "remediation.capture",
  "remediation.close",
  "remediation.select",
  "yaml.scalars.validate",
];

const REQUIRE_PRODUCT = [
  "flow.check",
  "flow.close",
  "flow.discard",
  "flow.open",
  "flow.peers",
  "flow.status",
  "flow.swept.gc",
  "flow.swept.list",
  "flow.version",
  "forge.assets.check",
  "telemetry.ingest",
  "forge.assets.list",
  "forge.build",
  "forge.dev",
  "forge.validate",
];

/*
 * Dual-scope commands (RFC-0045): meaningful at the root AND honestly
 * product-targeted. Without --product they execute root-scope unchanged;
 * with --product the CLI re-enters the product checkout instead of accepting
 * the token cosmetically — the 2026-12-09 Warpgogol proof showed root
 * diagnostics emitted for `forge.doctor --product lagebild` (CTP-10).
 */
const ALLOW_OPTIONAL_CONTEXT: Array<[string, string]> = [
  ["forge.doctor", "dual-scope diagnostic: root scope without flags, product re-entry with --product"],
  ["friction.jot", "dual-scope repository-local journal writer: root scope without flags, product re-entry with --product"],
  ["friction.harvest.receipt", "dual-scope repository-local receipt writer: root scope without flags, product re-entry with --product"],
  ["friction.harvest.status", "dual-scope repository-local coverage projection: root scope without flags, product re-entry with --product"],
];

const REQUIRE_PRODUCT_CONTEXT = [
  "astro.config.validate",
  "astro.content-collections.validate",
  "compass.audit.plan",
  "compass.audit.validate",
  "compass.docs.validate",
  "compass.validate",
  "flow.integrate",
  "forge.conformance.run",
  "forge.conformance.validate",
  "forge.package.health",
  "forge.port.validate",
  "forge.public-surface.validate",
  "motion.status",
  "repo.extract.plan.validate",
  "repo.extract.provenance.validate",
  "rfc.review.dispatch",
  "telemetry.export",
  "telemetry.migrate",
  "telemetry.rotate",
  "telemetry.validate",
  "ts.barrel.validate",
  "ts.import.boundaries.validate",
  "ts.package.exports.validate",
  "ts.phantom.deps.validate",
  "ts.strict.mode.validate",
  "ts.tsconfig.validate",
];

const DENY = [
  "agent.delegate",
  "business.create",
  "compass.audit.baseline",
  "compass.audit.record",
  "compass.docs.scaffold",
  "compass.header.scaffold",
  "compass.invariants.generate",
  "compass.inventory",
  "compass.migrate",
  "compass.summary.record",
  "compass.summary.trim",
  "correctness.value.report",
  "flow.backmerge",
  "flow.cost.report",
  "flow.cut",
  "flow.digest",
  "flow.fix",
  "flow.hold",
  "flow.install",
  "flow.publication.retire",
  "flow.publication.retry",
  "flow.push",
  "flow.unhold",
  "env.setup",
  "forge.agents.generate",
  "forge.init",
  "forge.batch.run",
  "forge.determinism.check",
  "forge.port.scaffold",
  "forge.release.prepare",
  "forge.release.publish",
  "forge.scaffold",
  "forge.skill.doc-sync",
  "forge.skill.knowledge.compact",
  "friction.migrate",
  "gate.probe",
  "knowledge.conflicts.resolve",
  "knowledge.rebuild",
  "pinned.init",
  "project.create",
  "rfc.evidence.sync",
  "scar.migrate",
];

const UNKNOWN = [
  "adversarial.run",
  "agent.delegate.tiers.validate",
  "authority.delegate",
  "authority.delegate.revoke",
  "authority.delegation.list",
  "authority.delegation.validate",
  "command.tools.generate",
  "correctness.audit",
  "correctness.gate",
  "correctness.manifest.validate",
  "file.size.lint",
  "gate.probe.catalog",
  "gate.run.status",
  "pinned.validate",
  "policy.digest",
  "program.packet.complete",
  "program.packet.lease",
  "program.packet.seal",
  "program.packet.validate",
  "proof.check",
  "queue.decision",
  "queue.validate",
  "resolver.doors.audit",
];

function topology(controlPlane: ForgeCommandTopology["controlPlane"], reason?: string): ForgeCommandTopology {
  return reason === undefined ? { controlPlane } : { controlPlane, reason };
}

const entries: Array<[string[], ForgeCommandTopology]> = [
  [ALLOW, topology("allow")],
  [
    REQUIRE_PRODUCT,
    {
      ...topology("require-product", "product-scoped command: pass --product <id> at the business control plane"),
      productTargeting: "command",
    },
  ],
  [
    REQUIRE_PRODUCT_CONTEXT,
    {
      ...topology("require-product", "product-shaped command: pass --product <id> at the business control plane"),
      productTargeting: "context",
    },
  ],
  ...ALLOW_OPTIONAL_CONTEXT.map(([name, reason]): [string[], ForgeCommandTopology] => [
    [name],
    { ...topology("allow", reason), productTargeting: "optional-context" },
  ]),
  [DENY, topology("deny", "known-incorrect or layout-unsafe at the business control-plane root")],
  [UNKNOWN, topology("unknown", "business control-plane topology has not been reviewed")],
];

export const CONTROL_PLANE_COMMAND_TOPOLOGY: Readonly<Record<string, ForgeCommandTopology>> = Object.freeze(
  Object.fromEntries(entries.flatMap(([names, value]) => names.map((name) => [name, value]))),
);

export const UNKNOWN_COMMAND_TOPOLOGY: ForgeCommandTopology = Object.freeze(
  topology("unknown", "command has no business control-plane topology declaration"),
);

/** Catalog lookup for a raw CLI spelling, accepting the optional `forge.` qualification. */
export function catalogTopologyForInvocation(name: string): ForgeCommandTopology | undefined {
  return CONTROL_PLANE_COMMAND_TOPOLOGY[name] ?? CONTROL_PLANE_COMMAND_TOPOLOGY[`forge.${name}`];
}

/** Resolve the effective topology declaration. A command-local declaration wins; the reviewed first-party catalog is the fallback. */
export function resolveCommandTopology(
  name: string,
  declared?: ForgeCommandTopology,
): ForgeCommandTopology {
  return declared ?? CONTROL_PLANE_COMMAND_TOPOLOGY[name] ?? UNKNOWN_COMMAND_TOPOLOGY;
}
