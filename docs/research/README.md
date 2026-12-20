# Forge research

This directory indexes public research artifacts about Forge and explains how they relate to the software distributed from this repository.

The archival scholarly object is always the versioned Zenodo record. This directory is not a second archive: it is the software-side map from a research artifact to the Forge version, evidence scope, and engineering surfaces it concerns.

| Date | Work | Type | Artifact version | Software scope |
| --- | --- | --- | --- | --- |
| 2026-12-20 | [What Happens After an Integration Refusal?](2026-integration-refusals.md) | Preprint | 0.9 | Historical internal deployment; public interface checks against `@warpgogol/forge` 9.6.3 |

## Inclusion rules

- Cite the versioned DOI and, where useful, the concept DOI. Do not paste mutable bibliographic claims without a source.
- Keep the observation window, studied software version, and current package version separate. A study of an old deployment is not evidence about a later release unless the artifact says so.
- State author involvement, lack of independent replication, and other limitations next to the result they constrain.
- Link archival PDFs and data bundles to Zenodo; do not vendor them into the npm package. Small citation and orientation documents may ship because they help consumers interpret the software.
- When research motivates later engineering, describe the relationship honestly: motivation, partial mechanism, evaluated mechanism, or unevaluated hypothesis.
