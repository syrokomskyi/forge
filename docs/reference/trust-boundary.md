# The verification trust boundary

`correctness.gate` judges a session's diff against a frozen contour — but who stops the session from editing the gate inputs themselves? RFC-1615 froze the declared policy surface inside the repository; RFC-1616 adds the layer that answers the question honestly: **the boundary a self-interested agent cannot cross lives outside the agent's write access.**

```sh
pnpm exec forge policy.digest --write          # record the policy surface
pnpm exec forge policy.digest --verify       # re-check it
pnpm exec forge adversarial.run --list       # the seeded attack catalog
pnpm exec forge adversarial.run              # replay all 12 scenarios
pnpm exec forge flow.push --digest <id> --accept-verifier-trailers "<reason>"
```


## Business control-plane authority (RFC-0043)

In a Forge business, the authority-bearing closure is the business root's npm-released Forge executable, its dependency closure, root hooks, root policy, root plugins, and root-owned attestation logic. Managed-product `forge.yaml` files are data-only routing and metadata inputs.

Product-controlled hooks, arbitrary shell strings, product-local plugin overrides, and product-local Forge binaries are never authority-bearing. Product build/test/validation commands may run only as untrusted subprocesses; their output is evidence. Attestation, integration, correctness, signing, and push decisions are computed by the root-owned runtime from root-owned policy. A product can invalidate its own evidence, but it cannot approve, integrate, sign, or push itself.

### Managed-product verifier CI

A managed product must not install `@warpgogol/forge` merely to make a legacy standalone workflow pass. Product CI is **non-authoritative verifier evidence**: it may run read-only validators, but it performs no attestation, no correctness-gate weakening judgment, no integration, no signing, and no push decision.

The verifier shape is explicit rather than topological emulation:

1. CI provisions a temporary npm closure outside the product checkout, with exact operator-approved versions of `@warpgogol/forge` and the required first-party plugins.
2. CI invokes `forge ci.validate --closure <outside-checkout-path> --command <validator>` from the product checkout.
3. `ci.validate` loads only npm plugin entries declared by the product and explicitly present in the closure dependency manifest. Project-local plugin entries are refused in verifier mode.
4. Only commands declared by their plugin as non-mutating, non-network validators (`mutatesState: false`, empty `writes`, no required network) are eligible.
5. The resulting pass/fail is branch-protection evidence. It is not a policy attestation and does not replace control-plane lifecycle authority.

This model works for public products because the closure consists of public npm packages; it does not require checkout of a private control-plane repository or fabrication of business topology in CI. Managed scaffolds therefore omit generated policy workflows until such a verifier workflow is deliberately configured. The standalone `forge-policy.yml` trust-boundary workflow remains correct only for authority-bearing standalone repositories, not for managed products.

The executable workflow shape and rollout prerequisites are documented in `docs/reference/managed-product-ci.md`.

### Commands that require a session working directory

Authority and working directory are separate inputs. A product-owned lifecycle command can require an already registered session worktree, while central `--product` context targeting selects the product primary. Do not silently substitute the primary or install a Forge shim in the session to satisfy that requirement.

For an owner command whose approved host supports session context, invoke the business-root-owned executable with that session as its working directory. Resolve its exact command and flags in that host before dispatch. The existing managed-product authority discovery retains the enclosing business root while the command receives the session cwd; generated-owner adapter fixtures exercise two distinct session directories without local Forge executables. This context route permits product work only: attestation, integration, correctness and outbound decisions still use the central governance route and policy.

For example, `mission.open`, `content.patch` and studio operations are owner-host surfaces, not commands supplied by standalone Forge. The product host must register and authorize them. If the required host is absent or the control-plane policy has no sanctioned context route, report that missing owner integration; a standalone unknown-command refusal does not establish support. Never invent a session selector or treat `--product` as selecting an active session.

## The three layers

1. **In-repo freeze (RFC-1615).** `correctness.gate` judges `forge.yaml` policy keys, `freezeFiles` globs, oracle files, manifest entries, and the `policy:` declaration itself against `--base`. Necessary — and sufficient only against a lazy adversary. An agent with repo write access could, in principle, edit the gate's own inputs and the evidence in one commit; the gate narrows that window to "everything the freeze covers" but cannot leave the repository.

2. **Attestation & provenance (RFC-1616, in-repo half).** `policy.digest --write` records a canonical SHA-256 bundle (`forge/policy-bundle@1`) over the declared policy surface; `policy.digest --verify` re-checks it, and `--verify --base <sha>` refuses when the surface advanced without a commit carrying `X-Policy-Digest`. `flow.push` scans the unpushed range for the verifier/audit trailers (`X-Expectation-Origin`, `X-Verifier-Report`, `X-Correctness-Weakening`, `X-Policy-Digest`) and refuses `FLOW-PUSH-08` until the operator passes `--accept-verifier-trailers "<reason>"` — verifier evidence must be seen by a human before it leaves the machine. `push.requireVerifierReview` defaults to `true`; a repository may opt out with `false` — itself a frozen key. `adversarial.run` replays the packaged catalog of 12 seeded attacks in a scratch clone against the real spawned gate and reports expected-vs-observed refusal rules.

3. **External enforcement (RFC-1616, platform half).** The scaffolded `.github/workflows/forge-policy.yml` re-judges the policy surface in CI (`correctness.gate --policy-only`, `pinned.validate --mode ci`, `policy.digest --verify`) on every push and pull request — a job the session's credentials do not control. `.github/CODEOWNERS` assigns `forge.yaml`, `.forge/`, `hooks/`, `.github/workflows/`, and `.github/CODEOWNERS` itself to `project.owner` <!-- pkg-health-12: forge.yaml config key, not a command -->, so a pull request that edits the policy surface — including the workflow and the ownership file that watch it — needs the owner's review.

## Gitdir overlay projections (RFC-0085)

The evidence overlay does not make `.git/forge` opaque. Forge operational evidence remains enumerated, watched, stat-pinned, and content-shape judged because git's `$GIT_DIR/<name>` resolution can consult nested paths at arbitrary depth. Adding `forge` or `lost-found` to the overlay skip set would hide planted pseudo-ref content rather than neutralize it.

For regular files beneath `<gitdir>/forge/` or `<commonGitdir>/forge/`, the overlay mints a **policy-equivalent projection**: the whole file when it is at most 256 bytes, otherwise exactly its first 256 bytes. The value 256 is a verifier projection bound, not a claim about git's maximum loose-ref read size. Raw git can read beyond 256 bytes — a padded symref target after that boundary can still resolve — but ref-parseable content under `forge/**` either is already a CX-r26/CX-r27 violation before any judged child consult, or belongs to the never-minted lock-bookkeeping family described below. Permitted forge evidence is non-ref-parseable, and later payload bytes cannot make it resolve as a ref because loose-ref parsing is determined from the start of the file.

Two carve-outs bound the copy channel itself:

1. **Lock-bookkeeping artifacts never mint.** Files whose first path segment inside `forge/` matches `<lock>.heartbeat.<digest>`, `<lock>.released.<digest>`, `<lock>.break.<generation>`, `<lock>.break-in-progress.<digest>`, or `<lock>.tomb.<pid>.<ms>` (plus anything beneath a `<lock>.break.<generation>` election directory) are machine-local liveness noise the lock layer rewrites on timers. Raw git **does** resolve these lowercase dotted names as nested pseudo-refs, so copying them into the overlay would hand a planted heartbeat artifact a consult channel no shape judge watches — they are excluded from the fingerprint for churn reasons and therefore cannot be shape-scanned. The soundness argument is negative, not positive: because a judged child consults only the verifier-owned overlay and the overlay never carries this family, no artifact with such a name — Forge-written or foreign — can ever answer a judged rev. The family stays excluded even when the file count makes minting cheap.
2. **Pin eligibility equals mint eligibility.** Capture-time byte pinning charges the forge projection budget (2 MiB, exactly file-count-bound × projection-size) only for files the overlay would actually mint, and the two eligibility decisions are the same single rule applied at two times: inside the forge namespace a regular file is mintable unless its leaf ends in `.lock`, it belongs to the lock-bookkeeping family, or any of its directory segments is a basename-skipped tree (`objects`/`hooks`/`logs`/`modules`/`lfs`/`rr-cache`/`.git`) or is named `worktrees`. The `worktrees` exclusion is deliberate (second independent review, OBS-D): gitdir-structural metadir narrowing exists for real worktree containers, and letting it trigger on evidence data made mint eligibility depend on consult-set trivia the capture-time oracle cannot replicate — every unaligned shape reopens budget pollution. Excluded files stay fingerprinted, watched, and shape-scrutinized, so ref-shaped content beneath them still refuses before any consult and non-ref content cannot resolve through a copy that never happens. Every minted forge projection must carry its capture-time pin; an unpinned mintable forge file fails the mint closed rather than serving unproven bytes, because stat tuples cannot observe a silent `mmap` flip that preserves ctime. Because charged files are exactly the mintable ones and mintable forge files are a subset of the 8192-file overlay count bound, the 2 MiB budget is exactly sufficient in the worst case — pollution cannot starve a genuine victim.

Projection therefore changes only the transient consult copy. It is not evidence deletion, compaction, retention policy, or a proof of evidence-reader content integrity. Large files outside the forge namespace keep whole-file overlay accounting and can still exhaust the overlay byte bound.

## Content-hash pinning of non-forge consult files (RFC-0086)

The forge projection closure left the non-forge minted surface on a weaker proof: whole-byte capture pins were memory-priced, so files over 64 KiB were never pinned at all and a 4 MiB total budget made coverage depend on enumeration order. Both shapes were reproduced as forgery channels — a timestamp-invisible in-place rewrite (the pre-dirtied page-cache `mmap` flip, which no stat tuple can observe) of an unpinned victim between capture and mint was served as the judged baseline with exit 0.

The mint-time byte-proof for every non-forge file the overlay serves is now a **content-hash pin**: at capture the verifier records `{size, sha256}` of the whole content of every overlay-mintable regular file, streaming and memory-flat. A fixed ~72-byte pin per file makes the worst case the sweep size times a trivial constant, so the budget constants are deleted rather than raised — pin coverage has no enumeration-order dependence and starvation has no mechanism in principle. At mint the file is re-read once, the same buffer is hashed and compared, and only that very buffer is copied — pin missing or mismatch fails the whole mint closed, and there is no time-of-check window between proof and copy. Files too large for the overlay byte bound still fail through the pre-existing byte accounting before any compare, which is the honest fail-closed reconciliation of the large-file surface; `packed-refs` and `config` keep their dedicated whole-byte reprove pins for the settle layer, unchanged.

Pin eligibility mirrors the mint's universal file-level rules — `.lock` leaves, basename-skipped trees, and gitdir-root skip files consume no pin resource — while the foreign-metadir narrowing is positional in both the sweep channels and the mint walk: a noise tree merely named `worktrees` inside evidence data is plain data, never gitdir structure. The load-bearing invariant is one direction: every minted file is pinned. Over-pinning a shape the mint never serves is security-neutral at this cost; the reverse is never legitimate, and the mint treats a missing pin as capture/mint divergence and refuses. Capture hashing itself carries a cumulative budget at the overlay byte bound: the mint refuses the whole overlay once minted bytes pass that bound, so pin coverage beyond the horizon can never decide a consult, and skipping it there is fail-closed by construction — an adversarial population of cap-sized sparse files cannot turn a preflight into a terabyte of logical hashing.

### Shape judgment is fused to the pinned byte generation

A content hash alone proves only that capture bytes equal mint bytes. It does not by itself prove that the bytes shape judgment classified are that same generation: a same-uid oracle can rewrite a victim in place timestamp-invisibly AFTER the capture stream passed but BEFORE a live judgment read, presenting judgment an innocent generation while the pinned — and later minted — generation is malicious (the three-phase ordering inversion reproduced in the first RFC-0086 review round). The capture therefore binds judgment to the pin: the streaming hash read also copies the file's leading bytes into the pin record in the same open, and judgment classifies those captured bytes — the consult-shape prefix, the shape-file contents, and the worktree-metadir member validation alike — instead of fresh live reads. Even a mid-stream flip cannot split the binding: whatever byte sequence the single read observes is the sequence both the hash and the judged head describe, and the mint-time compare then ties the served bytes to that same sequence up to collision resistance. Files that carry no captured pin are never minted — the mint fails closed on a missing pin — so the live-read fallback in judgment classifies only surfaces no overlay consult can serve.

### Exact full-ref chain consistency and backend contracts (RFC-0086 round 5)

The branch name used to pin `branch.<name>.{remote,merge,pushremote}` is trusted output. It is therefore derived only from the pinned HEAD/loose-ref byte generation: the verifier parses HEAD with git's byte-level loose symref whitespace grammar, follows multi-level chains through pinned loose refs (including the per-worktree `refs/worktree/`, `refs/bisect/`, and `refs/rewritten/` namespaces), terminates at absent refs and at packed refs — packed entries are never symrefs — and strips exactly `refs/heads/` from the final full refname. An internal `git symbolic-ref -q HEAD` child (never `--short`) is kept only as an independent witness of git's exact final full target. Any disagreement with the pinned-byte proof is a capture-generation inconsistency and refuses. `symbolic-ref --short` is not evidence: its shortening is ambiguity-dependent, and the round-4 exploit showed that `refs/heads/heads/foo` and `refs/heads/foo` can both yield the same intermediate shortened string while naming different upstream-config namespaces. Chains leaving `refs/**` enter pseudo-ref lookup semantics the loose-file proof does not model; they refuse explicitly rather than being approximated.

Ref storage outside the loose-file/packed-refs backend is not half-supported. Reftable state — `.git/reftable` or a worktree metadir `reftable`, or `extensions.refstorage=reftable` in the judged config generation — refuses explicitly as unprovable ref storage: the binary tables are minted byte-for-byte, but this verifier does not implement a faithful reftable symref resolver, so neither chain consistency nor branch enumeration can be proven. Non-UTF8 ref bytes fail closed for the same reason. Capture scans Buffer-exact dirent names in the loose namespaces, packed-refs refname fields, and loose symref target byte strings; a byte sequence that does not round-trip through UTF-8 is a contract violation, never a lossy U+FFFD branch name in trusted output. The absent final target of a chain remains a legitimate chain end; the refusal is about unfaithful encodings/backends, not about unborn branches.

### The accepted nondumpable-process residual

The Linux write-channel audit is evidence, not a proof, against same-uid hidden writers. It detects dumpable/visible postures: writable file descriptors plus file-backed shared mappings whose `smaps` `VmFlags` retain `mw`, including mappings temporarily masked to `r--s`. It cannot inspect a process that has executed `prctl(PR_SET_DUMPABLE, 0)`: `/proc/<pid>/fd`, `maps`, and `smaps` become unreadable even to a same-uid verifier, and same-uid `ptrace` is blocked as well. A nondumpable attacker can therefore hide both the description and the memory map for a pre-armed shared write channel. The scan-to-spawn window is also unclosable in principle for a same-uid adversary, even if the point-in-time audit were perfect. This residual is accepted architecturally: the audit remains useful defense-in-depth against non-hidden and honestly dumpable postures, but RFC-0086 does not claim detection of nondumpable same-uid writers, and no test asserts a technically impossible refusal for that posture.

### Verdict-bearing consults never address payload-arbitrary positions

The documented payload-arbitrary residual — validly named `lost-found/commit/<oid>` (authored-oid) and `lost-found/other/<oid>` (payload-arbitrary root) positions may serve planted content exactly as raw git would, because honest `git fsck --lost-found` output is byte-arbitrary and false-refusing it would break honest repositories — is safe only because no verdict ever depends on such a resolution. The verifier's own consults address only authority-owned names: `HEAD`, `refs/**` loose and packed forms, `config`, `packed-refs`, and the `commondir`/`gitdir` indirections. No verdict-bearing consult resolves through a payload-arbitrary or authored-oid leaf position; the acceptance contour (`trust-boundary-overlay-pinning.posix.test.ts`, AC-6) scans the verifier source mechanically and asserts no internal `rev-parse` consult addresses `lost-found` shapes. If a future call site needs a new consult name, it must join the authority-owned set explicitly — never the payload-arbitrary one.

## The two switches (GitHub)

The in-repo files are inert until the platform enforces them. On the repository's protected branch (`develop`, and `main` if released):

1. **Require review from Code Owners.** Settings → Branches → branch protection → "Require review from Code Owners". This makes `.github/CODEOWNERS` binding: a PR touching `forge.yaml`, `.forge/`, `hooks/`, or the workflows cannot merge without the owner.

2. **Require status checks.** Same page → "Require status checks to pass" → select the `forge-policy` job. This makes the CI re-judgment binding: the policy surface must verify outside the session's environment.

`forge init`/`forge upgrade` write both files when absent (`project.owner` <!-- pkg-health-12: forge.yaml config key, not a command --> renders the CODEOWNERS handle; absent it keeps the documented `@OWNER` placeholder) and never overwrite them afterwards — operator-tuned content is the adoption.

## Frozen-policy CI landing checklist

A workflow fix under `.github/workflows/forge-policy.yml` is itself part of the frozen policy surface. Land it in this order; skipping a step produces the next red CI iteration rather than a local failure:

1. **Strip checkout credentials before judged reads.** `actions/checkout` persists `http.https://github.com/.extraheader`; Forge's evidence-bound git reads fail closed while it remains. The scaffolded workflow carries a `Strip checkout credentials before judged reads` step that unsets only that key and fails on any other `git config` error.
2. **Review the workflow diff independently.** The last commit touching the frozen workflow must carry both `X-Expectation-Origin` and `X-Verifier-Report`; persist the review report it references.
3. **Regenerate the policy digest when the policy surface changes.** Run `policy.digest --write` with the same stable Forge artifact CI uses, commit `.forge/policy.digest`, and put the resulting hash in `X-Policy-Digest`.
4. **Verify both modes before landing.** `policy.digest --verify` must pass for the current tree, and `policy.digest --verify --base <sha>` must prove the advancing range carries the matching digest attestation.

## Changing contour keys

Contour keys configure the judge itself, including `push.*`. An agent cannot authorize a contour change by adding a reason or verifier trailer to its own branch. Prepare the exact candidate commit, independent review, proposed acceptance/attestation changes, the expected base SHA and a clear statement of the authority being changed. Preserve these artifacts for the operator decision.

For a managed product, the contour belongs to the business-root authority. Product-local configuration, hooks or a product-local executable cannot approve the change; route the proposal to the control-plane owner and follow that control plane's supported decision and validation path. Do not copy the standalone terminal sequence into a managed product or use it to bypass the business wrapper.

In a standalone authority workspace where the standing policy explicitly reserves contour landing to the operator, the historical terminal path is an operator-performed `git merge --ff-only <approved-candidate-branch>` into `develop`, after verifying the current base and candidate against the reviewed decision. The agent prepares the branch and acceptance evidence; the operator performs that deliberate landing in their own terminal. It is an authority change, not a routine agent integration workaround. Resume normal validation and integration against the actual landed state, and re-review any intervening changes. Attestations such as `push.verifierReviewedThrough` must name an acceptance commit that is an ancestor of the pushed tip; a hash copied from an unrelated branch is not evidence.

## What this does NOT guarantee

- The `.forge/policy.digest` file is an attestation artifact, not a trust root — a session could regenerate it in the same commit as the weakening. It holds because CODEOWNERS owns `.forge/` and the CI re-verifies it — the digest without the external layer is bookkeeping.
- Commit trailers are provenance hints, not proof of authorship — a session can type `X-Verifier-Report:` into any message (disclosed as gate observation O-16). They hold because `flow.push` forces them under operator review and CODEOWNERS owns the report paths.
- VERIFIED means the frozen contour judged the diff and the evidence held — under the controls above. It does not mean the code is correct, only that the declared surface was not silently weakened on the way to "done".
- The write-channel audit does not prove absence of a same-uid hidden writer. `prctl(PR_SET_DUMPABLE, 0)` makes `/proc/<pid>/fd`, `maps`, and `smaps` unreadable even to the same uid (and blocks same-uid ptrace), so the audit's positive findings are evidence only for visible/dumpable postures; the hidden nondumpable posture is the accepted architectural residual documented above.
- Cryptographic commit signing (GPG/sigstore) is deferred — it would harden authorship claims, not replace the review boundary.
