# Platform support

Schema: `forge/platform-support@1`

This document is the durable native-Windows support contract for the standalone Forge CLI and for authoring this repository. It is a support contract, not a claim that every refusal path is already implemented: a row marked `refuses` means the family is not certified on native Windows and any POSIX-only surface reached inside it must fail through the named `WIN32-*` diagnostic. If current behavior instead crashes, emits `ENOENT`, or fabricates success, that is a defect against this contract.

## Tiers

| Tier | Meaning on native Windows |
| --- | --- |
| `Tier-U` | Consumer usage of the published standalone CLI. Supported rows are release-blocking product behavior. |
| `Tier-G` | Governed flow and verifier-backed evidence. Shell-level surfaces may run through Git-for-Windows `sh`; verdict-bearing evidence is certified by RFC-0079 on the single-volume local fixed NTFS contour and refuses outside it. |
| `Tier-D` | Development of the Forge monorepo itself. Portable authoring commands and tests are supported; the explicitly marked posix-only test inventory is excluded only through RFC-0074's taxonomy. |

## Degradation contract

Marker: `POSIX-only-surfaces-must-refuse`

1. Every platform refusal is blocking and exits non-zero.
2. The diagnostic id carries the `WIN32-` prefix.
3. The diagnostic names the surface, the POSIX-bound reason, and the remediation.
4. `--json` output carries the same facts in this minimal envelope:

```json
{
  "error": {
    "id": "WIN32-EXAMPLE",
    "surface": "<command-or-surface>",
    "reason": "<posix-bound capability>",
    "remediation": "<operator action>",
    "blocking": true
  }
}
```

5. No command may silently skip, warn, fabricate success, or invent ad-hoc platform behavior outside this contract.

Standard remediation text: install Git for Windows and the required toolchain for supported Tier-U surfaces; use WSL or a POSIX machine for legacy surfaces marked `WIN32-VERIFIER-POSIX-ONLY`; verifier filesystem roots outside the RFC-0079 contour refuse through `WIN32-VERIFIER-FS-UNSUPPORTED`. Follow the owning RFC certification row before treating any other surface as supported.

## Diagnostic vocabulary

| Diagnostic id | Meaning |
| --- | --- |
| `WIN32-CERTIFICATION-PENDING` | The family is not yet certified for native Windows. This is the conservative initial Tier-U posture; the owning child RFC must implement in-contract behavior before certification. |
| `WIN32-VERIFIER-POSIX-ONLY` | Legacy pre-RFC-0079 diagnostic for the retired hard refusal. Current verifier-backed surfaces are certified on the RFC-0079 filesystem contour or refuse through `WIN32-VERIFIER-FS-UNSUPPORTED`. |
| `WIN32-SH-UNRESOLVED` | No usable Git-for-Windows `sh` could be resolved for a shell-level surface. |
| `WIN32-SYMLINK-UNAVAILABLE` | The requested symlink semantics are unavailable and no approved copy/junction fallback exists. |
| `WIN32-VERIFIER-FS-UNSUPPORTED` | The verifier was invoked on a filesystem root outside the certified Windows trust-boundary policy. |

## Ownership and certification rules

- RFC-0073 owns Tier-U rows.
- RFC-0074 owns Tier-D authoring certification.
- RFC-0075 owns verifier research; RFC-0079 owns verifier implementation certification.
- A family with mixed semantics must be split into explicit non-overlapping `commands` rows before certification. Parallel work must never edit the same row.
- `certified-by` rows require concrete Windows evidence in the row's `evidence` object. Unit tests alone never certify a row.
- `refuses` rows are conservative support status. They do not certify that the diagnostic is already implemented everywhere; they define the required failure behavior and make deviations defects.

## Mixed-platform repositories

Committed repository bytes and hook/config assets must remain platform-neutral: LF line endings, no machine-specific absolute paths, and no dependence on case-sensitive or case-insensitive filesystem behavior unless that behavior is the explicit test subject. Machine-specific setup remains local or in documented machine config. A repository initialized on Windows must be openable on POSIX, and vice versa, without renormalizing the tree or regenerating hooks merely because the platform changed.

## Certification

The canonical inventory is the following YAML block. `family` is the first dot-separated namespace emitted by the standalone command registry. `commands: []` means the row covers the whole family; explicit command arrays are used only when a family is split. Every family exported by the core `@warpgogol/forge` standalone command modules must be covered exactly once. Plugin-provided families are outside this core inventory and must be certified by their owning plugin package or split into explicit rows by a future RFC; absence from this document means uncertified, never implied support.

```yaml
schema: forge/platform-support@1
families:
  - family: adr
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: adversarial
    commands: []
    tier: Tier-G
    status: certified
    certified-by: RFC-0079
    evidence:
      kind: windows-verifier-certification
      workflow: .github/workflows/windows-verifier-certification.yml
      run-id: "49498542886"
      commit: 29da1ec79c8afb46f7f8c089b99f522700aad1ca
      artifact: docs/rfcs/verification/rfc-0079-windows-verifier.yaml
    remediation: null
  - family: agent
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: audit
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: authority
    commands: []
    tier: Tier-G
    status: certified
    certified-by: RFC-0079
    evidence:
      kind: windows-verifier-certification
      workflow: .github/workflows/windows-verifier-certification.yml
      run-id: "49498542886"
      commit: 29da1ec79c8afb46f7f8c089b99f522700aad1ca
      artifact: docs/rfcs/verification/rfc-0079-windows-verifier.yaml
    remediation: null
  - family: business
    commands: []
    tier: Tier-G
    status: certified
    certified-by: RFC-0079
    evidence:
      kind: windows-verifier-certification
      workflow: .github/workflows/windows-verifier-certification.yml
      run-id: "49498542886"
      commit: 29da1ec79c8afb46f7f8c089b99f522700aad1ca
      artifact: docs/rfcs/verification/rfc-0079-windows-verifier.yaml
    remediation: null
  - family: checks
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: codebase
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: command
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: compass
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: context
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: correctness
    commands: []
    tier: Tier-G
    status: certified
    certified-by: RFC-0079
    evidence:
      kind: windows-verifier-certification
      workflow: .github/workflows/windows-verifier-certification.yml
      run-id: "49498542886"
      commit: 29da1ec79c8afb46f7f8c089b99f522700aad1ca
      artifact: docs/rfcs/verification/rfc-0079-windows-verifier.yaml
    remediation: null
  - family: docs
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: env
    commands:
      - env.probe
    tier: Tier-U
    status: certified
    certified-by: RFC-0073
    evidence:
      kind: windows-smoke
      workflow: .github/workflows/windows-smoke.yml
      run-id: "49364413135"
      commit: 6dd948750ab64eb878ab80f64c961692b2ec88f0
    remediation: null
  - family: env
    commands:
      - env.setup
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: exploration
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: file
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: flow
    commands: []
    tier: Tier-G
    status: certified
    certified-by: RFC-0079
    evidence:
      kind: windows-verifier-certification
      workflow: .github/workflows/windows-verifier-certification.yml
      run-id: "49498542886"
      commit: 29da1ec79c8afb46f7f8c089b99f522700aad1ca
      artifact: docs/rfcs/verification/rfc-0079-windows-verifier.yaml
    remediation: null
  - family: forge
    commands:
      - forge.doctor
      - forge.validate
      - forge.upgrade
    tier: Tier-U
    status: certified
    certified-by: RFC-0073
    evidence:
      kind: windows-smoke
      workflow: .github/workflows/windows-smoke.yml
      run-id: "49364413135"
      commit: 6dd948750ab64eb878ab80f64c961692b2ec88f0
    remediation: null
  - family: forge
    commands:
      - forge.build
    tier: Tier-D
    status: certified
    certified-by: RFC-0074
    evidence:
      kind: windows-authoring
      workflow: .github/workflows/ci.yml
      run-id: "49364412830"
      commit: 6dd948750ab64eb878ab80f64c961692b2ec88f0
    remediation: null
  - family: forge
    commands:
      - forge.agents.generate
      - forge.assets.check
      - forge.assets.list
      - forge.batch.run
      - forge.ci.validate
      - forge.command.registry.export
      - forge.conformance.run
      - forge.conformance.validate
      - forge.determinism.check
      - forge.dev
      - forge.init
      - forge.package.health
      - forge.plugin.discover
      - forge.plugin.validate
      - forge.port.scaffold
      - forge.port.validate
      - forge.profile.validate
      - forge.public-surface.validate
      - forge.release.prepare
      - forge.release.publish
      - forge.scaffold
      - forge.skill.doc-sync
      - forge.skill.knowledge.compact
      - forge.skill.list
      - forge.skill.validate
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: friction
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: gate
    commands: []
    tier: Tier-G
    status: certified
    certified-by: RFC-0079
    evidence:
      kind: windows-verifier-certification
      workflow: .github/workflows/windows-verifier-certification.yml
      run-id: "49498542886"
      commit: 29da1ec79c8afb46f7f8c089b99f522700aad1ca
      artifact: docs/rfcs/verification/rfc-0079-windows-verifier.yaml
    remediation: null
  - family: instructions
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: knowledge
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: memory
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: metrics
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: naming
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: note
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: pinned
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: plan
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: policy
    commands: []
    tier: Tier-G
    status: certified
    certified-by: RFC-0079
    evidence:
      kind: windows-verifier-certification
      workflow: .github/workflows/windows-verifier-certification.yml
      run-id: "49498542886"
      commit: 29da1ec79c8afb46f7f8c089b99f522700aad1ca
      artifact: docs/rfcs/verification/rfc-0079-windows-verifier.yaml
    remediation: null
  - family: program
    commands: []
    tier: Tier-G
    status: certified
    certified-by: RFC-0079
    evidence:
      kind: windows-verifier-certification
      workflow: .github/workflows/windows-verifier-certification.yml
      run-id: "49498542886"
      commit: 29da1ec79c8afb46f7f8c089b99f522700aad1ca
      artifact: docs/rfcs/verification/rfc-0079-windows-verifier.yaml
    remediation: null
  - family: project
    commands:
      - project.create
    tier: Tier-U
    status: certified
    certified-by: RFC-0073
    evidence:
      kind: windows-smoke
      workflow: .github/workflows/windows-smoke.yml
      run-id: "49364413135"
      commit: 6dd948750ab64eb878ab80f64c961692b2ec88f0
    remediation: null
  - family: proof
    commands: []
    tier: Tier-G
    status: certified
    certified-by: RFC-0079
    evidence:
      kind: windows-verifier-certification
      workflow: .github/workflows/windows-verifier-certification.yml
      run-id: "49498542886"
      commit: 29da1ec79c8afb46f7f8c089b99f522700aad1ca
      artifact: docs/rfcs/verification/rfc-0079-windows-verifier.yaml
    remediation: null
  - family: queue
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: resolver
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: rfc
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: scar
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: session
    commands: []
    tier: Tier-G
    status: certified
    certified-by: RFC-0079
    evidence:
      kind: windows-verifier-certification
      workflow: .github/workflows/windows-verifier-certification.yml
      run-id: "49498542886"
      commit: 29da1ec79c8afb46f7f8c089b99f522700aad1ca
      artifact: docs/rfcs/verification/rfc-0079-windows-verifier.yaml
    remediation: null
  - family: spec
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: telemetry
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: trajectory
    commands: []
    tier: Tier-G
    status: certified
    certified-by: RFC-0079
    evidence:
      kind: windows-verifier-certification
      workflow: .github/workflows/windows-verifier-certification.yml
      run-id: "49498542886"
      commit: 29da1ec79c8afb46f7f8c089b99f522700aad1ca
      artifact: docs/rfcs/verification/rfc-0079-windows-verifier.yaml
    remediation: null
  - family: workflow
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
  - family: yaml
    commands: []
    tier: Tier-U
    status: refuses
    refuses: WIN32-CERTIFICATION-PENDING
    certified-by: null
    evidence: null
    remediation: "Use WSL or a POSIX machine, or wait for the owning child RFC certification."
```

## Current program boundary

The initial inventory is deliberately conservative. RFC-0079 certifies verdict-bearing governed integration and verifier-backed evidence on the single-volume local fixed NTFS contour attested by the windows-2022 certification run; roots outside that contour refuse rather than degrade. Ordinary consumer rows are not yet certified; RFC-0073 flips them only with real windows-2022 smoke evidence. Authoring rows are certified only through RFC-0074 evidence.
