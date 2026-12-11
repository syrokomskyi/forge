# High-tier RFC verification

A post-cutoff RFC with `verificationTier: high` needs independent probe origin and an independent acceptance report. `formal` also has these requirements and adds proof requirements. For a managed product invoke commands from its business control plane with the product target; the product checkout does not supply the authority runtime.

1. Bind acceptance probes to the WHEN/IF criteria. The stamp derives each probe's effective origin from committed history. A probe authored or changed during implementation is normally `self`; declaring another `expectationSource` does not make it independent. Each applicable criterion needs a bound probe with a non-self effective origin. An acceptance-time requirement or a check from the sanctioned independent verifier workflow can supply evidence, subject to the gate's origin rules.
2. Commit the candidate and export it with `rfc.verify.workspace --id RFC-XXXX --candidate <committed-sha>`. Give the export and its `VERIFY-BUNDLE.md` to a fresh clean-context acceptance verifier, without the implementation narrative or implementation tests excluded by the export. Follow acceptance verification mode in `fo-review` for its checks and report.
3. Persist and commit the verifier's report at `docs/reviews/acceptance/rfc-xxxx/acceptance-<YYYY-MM-DD>-r<round>.md`. It records the RFC id, `candidateSha`, round, actual isolation and model, verdict and counterexamples. A passing report must have `verdict: pass` and `isolation: subagent` and bind the current implementation candidate. Only documentation commits or verifier-trailer commits may follow that candidate without invalidating the binding.
4. Triage counterexamples and fix confirmed defects. Commit the verifier's minimized check and its probe binding in a separate commit carrying the actual verifier report path in the final Git trailer block:

   ```text
   X-Expectation-Origin: independent-verifier
   X-Verifier-Report: <report path>
   ```

   Do not invent independent authorship: the trailers identify the sanctioned verifier workflow, not proof of who wrote the check. A later implementer edit can make its origin self again. Re-run independent verification on the revised candidate; the earlier report cannot certify changed implementation code.
5. Run the verification and stamp commands required by the product workflow. A missing bound non-self probe produces RFC-IMP-11; a missing, stale or non-subagent acceptance report produces RFC-IMP-12. The latter has an operator-only waiver with a recorded reason. Do not waive on the agent's own authority.

The full workflow, counterexample triage and loop limit are in `fo-idea-implement` step 4.4b and `fo-review` acceptance verification mode. Product correctness-manifest oracle review is a separate contour; see [correctness gate](correctness-gate.md).
