# What Happens After an Integration Refusal? — research note

**Bibliographic identity:** Andrii Syrokomskyi, “What Happens After an Integration Refusal? Repeated Attempts and Fix Verification in a Single Forge Deployment.” Zenodo preprint, version 0.9, published 2026-12-20. DOI: [10.5281/zenodo.25458043](https://doi.org/10.5281/zenodo.25458043). Concept DOI: [10.5281/zenodo.25458042](https://doi.org/10.5281/zenodo.25458042). License: CC-BY-4.0.

- Human-readable edition: [forge.warpgogol.com/research/integration-refusals](https://forge.warpgogol.com/research/integration-refusals/)
- Zenodo record: [zenodo.org/records/25458043](https://zenodo.org/records/25458043)
- Historical package reference: [`@warpgogol/forge` 9.6.3](https://www.npmjs.com/package/@warpgogol/forge/v/9.6.3)

## Scope before the results

This is a retrospective descriptive single-case study of one internal Forge deployment during 2–17 November 2026. The author created Forge and participated in interpreting the data. The source ledgers and repositories are closed, and there was no independent external verification or control deployment.

The public-interface checks in the artifact target `@warpgogol/forge` **9.6.3**. The current package line is newer. Do not read the paper as a measurement of the current release, and do not read current mechanisms as validated by this paper.

## What the study found

The operations ledger contained 399 integration attempts: 237 integrations and 162 refusals. All refusals belonged to 72 branch names. After the first recorded refusal, 34 branches were integrated on the very next attempt and another 35 after repeated refusals; two branches were explicitly abandoned and one outcome remained unknown.

The paper then examines one blocking-check diagnostic in detail. Twenty refusals carrying its code were followed by:

| Next attempt | Count |
| --- | ---: |
| Integration | 9 |
| Refusal without that diagnostic code | 8 |
| Refusal repeating the same code | 3 |

Treating “the same error did not reappear” as success would count 17 cases. Treating actual integration as the stricter observable outcome counts 9. The difference is eight cases in which an early handoff could have declared success without evidence that the original requirement had been rechecked.

The central engineering conclusion is not “more green statuses”. It is that verifiable acceptance needs a durable linkage between the attempt, the applicable rule, the verified project state, and the admission decision.

## Relationship to the current Forge line

The study window ended before the current 11.x release series. It must be read as a baseline and a design pressure, not as a validation result for the current implementation.

The current source line already carries partial mechanisms in the same problem space: integration-refusal journal events can preserve the diagnostic rule id and integration journal events can link to the attempt's gate report in [`os/flow/registry.ts`](../../os/flow/registry.ts), `flow.status` exposes the newest refusal through [`os/flow/handlers/flow-status.ts`](../../os/flow/handlers/flow-status.ts), and correctness gate bundles are persisted per run as described in [the correctness-gate reference](../reference/correctness-gate.md). These mechanisms make parts of the required evidence chain more explicit. The preprint does not measure whether they solve the problem; that is exactly the kind of question a follow-up study can ask.

## How to use the artifact

Use the paper when discussing the difference between a disappeared diagnostic and a verified fix. Use the accompanying aggregate tables and scripts to recompute the published arithmetic. Use the acceptance checklist when reviewing whether a refused change was actually rechecked against the original requirement.

The artifact is intentionally aggregate-only: it does not publish source repositories, personal data, client information, or raw operational ledgers.

## Citation

```bibtex
@misc{syrokomskyi2026integrationrefusals,
  author = {Syrokomskyi, Andrii},
  title = {What Happens After an Integration Refusal? Repeated Attempts and Fix Verification in a Single Forge Deployment},
  year = {2026},
  howpublished = {Zenodo preprint},
  doi = {10.5281/zenodo.25458043},
  url = {https://doi.org/10.5281/zenodo.25458043},
  note = {Version 0.9}
}
```

When citing the software rather than the study, cite the specific `@warpgogol/forge` version being used and consult the repository `CITATION.cff`.
