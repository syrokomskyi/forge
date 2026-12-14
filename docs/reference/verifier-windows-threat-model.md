# Windows evidence-verifier threat model

Schema: `forge/verifier-windows-threat-model@1` — exactly one machine-readable matrix block lives in this document (see [Matrix](#matrix)); this prose is its normative context.

Status: **research in progress** — RFC-0075 implementation. Rows whose evidence is not yet committed are marked `UNRESOLVED-EVIDENCE`; the document is final only when no such markers remain outside declared residuals. Line references are against the commit under research and are navigational, not normative.

Owner RFC: RFC-0075. Implementation continuation: RFC-0079. Review gate: `docs/rfcs/verification/rfc-0075-threat-model-review.yaml` (forge/operator-design-review@1) must exist before any verifier implementation code changes.

## Method

1. Every POSIX primitive and verifier seam the current implementation depends on is inventoried from source (below) — not from a simplified pin/verify abstraction.
2. Every claim this document makes about NTFS/Windows behavior cites committed probe evidence (`packages/forge/src/utils/tests/win32-ntfs-probes/evidence/`) gathered on the `windows-2022` CI baseline, with POSIX reference records from `ubuntu-latest` for contrast. Unprobed platform claims are inadmissible.
3. Each inventory row ends in exactly one of: an NTFS binding selected on probe evidence, or a `residual` object naming the exact unprevented attack, the reason the platform cannot bind it, and its verdict impact. Nothing is silently dropped.
4. POSIX behavior is the reference semantics and stays byte-identical; this document never proposes changing it. Verdict logic, rules, and contracts are out of scope — only the trust-boundary internals are ported.
5. Pure Node/libuv only — no native (node-gyp) or compiled dependency. Fallback order when a primitive is unavailable: redesign around it → declare residual → escalate to the operator.

## Seam inventory

Source-verified against `packages/forge/src/utils/verifier-git.ts` (8965 lines), `packages/forge/os/flow/git.ts`, and `packages/forge/os/flow/evidence-lock.ts` at the RFC-0075 research baseline. Attack classes use the verifier's own CX-counterexample vocabulary; each names a substitution/forgery attack the trust-boundary tests actually attempt.

### S1. Evidence consultation — `gitEvidence` (`os/flow/git.ts:175`)

The verdict-grade read channel. Per consult: preflight capture → fingerprint re-proof loop → worktree-arm resolution → armed spawn-window watch → pinned spawn → settle drain → flux ride-out with consult budget. Depends on every lower seam; its Windows shape is the sum of theirs.

- POSIX primitives: all of S2–S9.
- Attack classes: CX-46..CX-52 (object substitution), CX-70/71 (argv/env smuggling), CX-72..CX-89 (config/metadata levers), CX-104/113/114 (object-store forgery), CX-121..CX-135 (index/claims forgery, judgment-window races), CX-r22/r24..r29 (mid-window plant+unlink, staged-set coverage), CX-r33..r43 (overlay/index/watch counterexamples).
- Windows question: which constituent guarantees survive per-seam, and what is the per-consult cost of the surviving construction (feeds the performance budget).

### S2. Trusted git spawn — `verifierGit` / `verifierGitSpawn` (`verifier-git.ts:8817`, shared spawn `:7828`; argv tables `:2016`/`:2066`)

Runner/policy-path trusted git: preflight → argv allowlist judgment → pinned spawn with scrubbed env (`verifierGitEnv` `:175`), resolution anchors pinned through `GIT_DIR`/`GIT_COMMON_DIR`/`GIT_WORK_TREE` env (`resolutionEnv` `:3905`), spawn-argv honesty transforms (`evidenceSpawnArgs` `:8527`).

- POSIX primitives: env allowlisting (LD_PRELOAD/DYLD_*/BASH_ENV lever classes are POSIX-named), well-known-binary resolution (`resolveGitBin` `:125` — already carries Windows candidate dirs), `/proc/self/fd/N` pin rewriting in children (S6).
- Attack classes: CX-52 (PATH shim), CX-71 (LD_PRELOAD .so answering evidence reads), CX-108/109 (argv smuggling past scan), CX-141/142/148 (config-lever arming).
- Windows question: the Windows preload/hijack lever surface differs (DLL search-order hijacking, `PATH` resolution order, `PATHEXT`/`.cmd` shim resolution — `resolveSpawnPlan` already keeps PATHEXT handling) — the env scrub must be re-derived for Windows lever classes, not copied.

### S3. Scratch mutation — `verifierScratchGit` (`verifier-git.ts:8855`; `isScratchGitQuery` `:2377`) and anchored mutation (`evidenceAnchoredGit` `:8934`)

Bounded mutation ops on adversarial-scratch or freshly-judged repos: same trusted binary/env, narrowed argv tables. The anchored channel re-proves the caller's preflight before spawning (CX-169) and runs the staged-set coverage proof (`:7206`).

- POSIX primitives: same as S2 plus the write-barrier treatment of anchored `add` (S9) and window-watch event filtering (`anchoredMutationIgnorable` `:5265`).
- Windows question: whether anchored mutation can certify at all depends on the watch (S5) and barrier (S9) answers.

### S4. Evidence preflight + surface capture/judgment — `evidenceRepoPreflight` (`:6687`), `captureEvidenceSurface` (`:4485`), `judgeEvidenceRepoSurface` (`:3495`)

The fused `.git`-surface capture: `rev-parse` resolution anchors, indirection bytes before resolves, the fingerprint — inode+ctime identity of `.git`/gitDir (`:846`/`:869`), byte-pinned shape files, member-set inventories of objects/refs/worktrees/modules trees, pseudo-ref dirent sweeps, symlink-target pinning, non-regular-node kinds (FIFO/socket/device — CX-r26), topology classification (`classifyTopology` `:1035`), loose-object/pack re-hash scans (`scanLooseObjects` `:2438`, `scanPackObjects` `:2524`) keyed by `(ino, ctimeMs, size)` memos, worktree baseline capture (`captureWorktreeSurface` `:732` — lstat+ctime per tracked file, directory member sets).

- POSIX primitives: `lstat` inode + kernel-owned **ctime** as the unforgeable drift tuple (CX-114 — `utimes` cannot replay ctime); POSIX dirent/readdir semantics; symlink semantics; FIFO/socket/device node types; `O_NONBLOCK` reads so a planted FIFO deadlocks nothing (CX-144).
- Attack classes: CX-89/96/104/113/114/121/134/135/143/144/145/156/162/167/171/179, CX-r25/r26/r27 (pseudo-ref/dwim surface), R13-A/B/D.
- Windows questions: does libuv `st_ino` carry the NTFS 64-bit file index and is it rename-stable (probe Q2); which timestamp best approximates ctime drift detection and what drift classes it cannot see (probe Q3 — Windows has no POSIX change-time); do Windows node types even admit the FIFO-feeder attack class; symlink/junction privilege semantics (probe Q6).

### S5. Parent-dirent / watch machinery — `armEvidenceWindowWatch` (`:5783`; window dirs `:5156`, window files `:5230`)

Kernel-queued event capture over the whole judged surface for one child's lifetime: every dir under gitDir/commonDir recursively, repoRoot + worktree top, the claims-index inode watched through `/proc/self/fd/N`, name-filtered worktree dir watches, overlay mint dirs. The defense property is POSIX-inotify-specific: **events are queued by the kernel at the filesystem operation**, so a plant+unlink inside the window still leaves its event record; draining after child close turns any mid-window touch into deterministic refusal.

- POSIX primitives: inotify via `fs.watch` (Linux), event-queue ordering guarantees, `/proc/self/fd/N` path resolution for inode watches.
- Attack classes: CX-r22-A/B/D/F (mid-window plant+unlink keyed on `/proc/<ppid>/task/…/children`).
- Windows questions: `fs.watch` on Windows is ReadDirectoryChangesW — different semantics (no inode watch, different event fidelity, recursive-watch support per-handle, buffer overflow loss modes). Whether the plant+unlink-always-leaves-a-record property holds at all is a core probe question (Q4/Q5 family); whether directory rename locking structurally prevents part of the attack class instead (probe Q4).

### S6. Spawn-window fd inheritance — `spawnCaptured` (`:7092`), `bindEnvPathFds` (`:7020`), per-root held fds (`:5087`)

The deepest POSIX construction: arm-opened dir fds handed to the child at stdio slots 3+ with path-valued env pins rewritten to `/proc/self/fd/<slot>` — the child resolves `GIT_WORK_TREE`/`GIT_DIR`/`GIT_OBJECT_DIRECTORY`/`GIT_INDEX_FILE` through its own fd table, so a rename-exchange of a root directory cannot redirect resolution onto a foreign tree (CX-r38-W2). `GIT_INDEX_FILE=/dev/fd/3` makes the child operate on the verifier-owned claims index inode directly (CX-129).

- POSIX primitives: `/dev/fd` + `/proc/self/fd` filesystem namespaces, fd inheritance across spawn at arbitrary stdio slots, open()-through-proc-fd-symlink re-opening the inode under the child's access bits.
- Attack classes: CX-129 (session rewrite of the addressable index path), CX-r38-W2 (root rename-exchange redirecting resolution).
- Windows questions: there is no `/dev/fd`. Can a spawned child be made to operate on verifier-pinned state — handle inheritance (Node exposes only limited stdio fd passing; whether libuv/Windows handle inheritance is reachable from pure Node is unknown), memory-mapped handoff, or a redesigned channel? Prior art inside the implementation: the no-`/dev/fd` path-form fallback (`EvidenceIndex.path` + per-spawn byte re-verification, `:1167`–`:1176`, `:3107`–`:3137`) — adopt/harden/reject analysis owed. Probe Q5.

### S7. Overlay / claims rebuilds — `mintEvidenceGitdirOverlay` (`:2719`), `prepareEvidenceIndex` (`:3150`), `createHeldFile`/`heldEvidenceFile` (`:3051`/`:3137`), `overlayHeldProven` (`:2918`)

Verifier-owned shadow of the consultable `.git` namespace (refs/HEAD/config/pseudo-refs copied at arm instant into a private overlay the child is pinned to — CX-r35-A) and the self-serialized zero-stat DIRC claims index (CX-121). Mint machinery: O_TMPFILE nameless inodes (Linux flag `0o20200000` — `fs.constants` omits it), verifier-private 0700 tmpdir, `O_EXCL` mode-000 create + `fchmod 0400` so the inode is foreign-openable for zero instants, byte re-proof through `/proc/<pid>/fd`, ctimeNs pins detecting chmodat-based flips.

- POSIX primitives: O_TMPFILE, `/proc` re-proof, chmod mode-bit semantics, ctime kernel-ownership, tmpfs mmap behavior analysis, mkdtemp private roots.
- Attack classes: CX-121/124/129, CX-r33-D, CX-r34-E, CX-r35, CX-r35-A, CX-r36-E.
- Windows questions: no O_TMPFILE equivalent in libuv — but Windows default sharing modes may make the *attack* partly impossible (a file open without FILE_SHARE_DELETE/FILE_SHARE_RENAME cannot be deleted/renamed — probe Q1: what sharing modes does Node actually open with, and can the verifier control them); is mode-000/0400 meaningful — Windows ACLs vs the POSIX mode emulation libuv exposes; can a file be created foreign-openable-for-zero-instants.

### S8. Evidence-consult lock — `os/flow/evidence-lock.ts` (`withFlowLock` in `locks.ts`)

Per-commonGitDir serialization of judged consults on `.git/forge/evidence-consult.lock`: pid+bootId liveness for dead/stale classification, bounded wait, journal events.

- POSIX primitives: pid liveness semantics, `/proc`-derived bootId, lock-file creation atomicity (O_EXCL), same-machine filesystem visibility.
- Windows questions: pid reuse is far more aggressive on Windows and there is no `/proc` boot id — the liveness proof needs a Windows analogue (probe: what can pure Node observe — process start time precision, handle-based liveness); lock-file atomicity primitives (`wx` open flags) are portable but rename/delete-while-open semantics differ (probe Q1/Q4).

### S9. Write barrier + procfs audit — `scanWriteChannels` (`:4342`), `auditWriteChannels` (`:4434`), barrier comment (`:4290`)

The mmap-invisibility defense: stat pins and watches cannot observe `mmap(MAP_SHARED)` stores (no inotify event, no reliable i_ctime bump on tmpfs — CX-r36), so live-consulted surfaces (object store, real index, sharedindex.*) are mode-barriered owner-nonwritable: a mid-window flip then requires `chmodat`, which moves ctime (drift) and fires IN_ATTRIB. Because chmod does not revoke already-held writable descriptions, the barrier pairs with a **procfs audit** — every same-uid fd table and shared-writable mapping is scanned for barriered inodes. Already documented degraded off-Linux: "Without procfs (non-Linux) the fd/mapping half is skipped and the mode barrier alone stands — the residual is documented, never silently weaker."

- POSIX primitives: chmod/mode semantics, `/proc/<pid>/fd` + `fdinfo` + `/proc/<pid>/maps` scanning, makedev reconstruction, SCM_RIGHTS reasoning, Linux mmap/tmpfs ctime behavior.
- Attack classes: CX-r36 (silent mmap flip), CX-104 (object forgery channel).
- Windows questions: the entire construction is Linux-procfs-shaped. What is the Windows write-sharing reality — if Node can open without write-sharing, a foreign writable handle may be impossible to acquire *while the verifier holds its own open handle* (stronger than POSIX in one axis, weaker in another: no ctime). Whether memory-mapped writes are observable at all, and whether the object-store scan memos keyed on `(ino, ctimeMs, size)` have any sound Windows tuple. Probe Q1/Q2/Q3.

### Cross-cutting: environment scrubbing (`verifierSpawnEnv` `:6910`, `verifierGitEnv` `:175`, `filterEvidenceExtraEnv` `:497`)

The allowlist child env. POSIX lever names dominate (LD_PRELOAD, DYLD_*, BASH_ENV, IFS…); the Windows lever surface (DLL search order, `PATH` resolution, PATHEXT, `COMSPEC`, console/codepage shaping, `USERPROFILE`-derived config resolution, `GIT_CONFIG_SYSTEM`/`GLOBAL` already NUL-pinned portably) must be enumerated on evidence, not assumed symmetric.

## Probe matrix design

Operator checkpoint review (2026-12-14): this design was approved before any CI cycles were spent — see the plan Step-2 checkpoint. Every probe is a self-contained single-file TypeScript script under `packages/forge/src/utils/tests/win32-ntfs-probes/` (node builtins only, erasable syntax only, executable by node 24 type stripping), emitting one JSON document including platform, OS release/build, Node version, and probe version. Each probe runs unmodified on Linux, producing the POSIX reference record. Facts are labeled by observation channel: `node-api` (binding decisions may rest on these) vs `external-tool` (cross-checks only). A facility that is unavailable yields an explicit `inconclusive` result — never a fabricated measurement. All filesystem mutation is confined to per-probe temp directories.

| Probe | Research question | What it measures | Attack classes it informs |
| --- | --- | --- | --- |
| probe-01-sharing-modes | Q1 | Opens files with each Node mode (`r`/`r+`/`w`) and attempts rename, unlink, overwrite-open, second-open, and parent-dir rename while held — plus not-held controls. Reveals the effective sharing modes libuv opens with and which substitution primitives the OS itself blocks. | CX-129, CX-r38-W2, CX-r22 plant+unlink |
| probe-02-file-index-stability | Q2 | `stat.ino`/`dev` across renames within a dir, across dirs, across a hardlink creation; raw bit-width of the values; behavior through junctions. Whether inode-style identity pinning is sound on NTFS. | CX-114, CX-r36 rename-replace detection |
| probe-03-timestamp-drift | Q3 | Which of `ctimeMs`/`mtimeMs`/`birthtimeMs` move on content rewrite, chmod, utimes, rename; timestamp granularity; whether any tuple is kernel-unrestorable the way POSIX ctime is. Also records the pure-Node fact that mmap writes are unreachable from Node itself (foreign-process attack surface remains). | CX-114, CX-r36 silent-flip detection |
| probe-04-directory-rename-locking | Q4 | Renames of a directory and its ancestors while a descendant file is held open, while a `fs.watch` is armed on it, and as not-held controls. Whether the OS structurally prevents part of the rename-exchange attack class the POSIX parent-dirent watch defends against. | CX-r38-W2, CX-r22 |
| probe-05-handle-inheritance | Q5 | Spawning child processes with fds passed at stdio slots 3+ (a file fd and a dir fd), child reading the slot directly; records per-platform success/failure. Whether any inheritance channel exists from pure Node absent `/dev/fd`. | CX-129, CX-r38-W2 |
| probe-06-junction-symlink-surface | Q6 | Symlink creation privilege reality (`file`/`dir`/`junction` types), realpath resolution through junctions, whether a junction can redirect a worktree-internal path without any privilege. | CX-145, R13 symlink retarget |
| probe-07-filesystem-identification | Q7 | What pure Node can observe: `fs.statfsSync` fields per platform, path shape analysis (drive-letter/UNC/\?\-prefixed), plus `external-tool` cross-checks (`fsutil`, PowerShell `Get-Volume`) labeling the certification-baseline volumes. Supplies the detection facts the support/refusal policy will use. | support-policy enforcement |
| probe-08-authority-cache-facts | Q8 | Hardlink creation across directories, junction viability for pnpm-style node_modules layouts, symlink privilege requirements (shared with probe-06) — the portable-mechanics facts for the RFC-0076 cache interaction. | RFC-0076 cache materialization |
| probe-09-primitive-costs | Q9 | p50/p95 cost of open+fstat+close, statSync, readdirSync, rename, `git --version` spawn, node-child spawn, fs.watch arming — the primitive cost model input for the performance budget, measured identically on both platforms. | warmConsultP95Ms budget design |
| reference-consult-timing | Q9 | (ubuntu leg only, requires the build) Times warm no-op judged `gitEvidence` consults through the built verifier — the measured POSIX reference the 2×-overhead budget anchors to. Not self-contained; never runs on Windows. | 2×-POSIX overhead budget |

## Matrix

Exactly one machine-readable matrix block — the normative design content. Rows are being filled as probe evidence lands; see the Method section for admissibility.

```yaml
schema: forge/verifier-windows-threat-model@1
# RESEARCH IN PROGRESS — rows are added as committed probe evidence lands.
# Every row: posixMechanism, seam, attackClass, windowsBinding, probeEvidence,
# residual: null | {attack, reason, verdictImpact}
rows: []
```

## Filesystem support policy

UNRESOLVED-EVIDENCE — fixed in the final document per AC-5: local fixed NTFS drive-letter paths as the certification target; ReFS/Dev Drive requiring separate evidence; UNC, network, removable, and cloud-synced roots refused for verdict-bearing verification until proven.

## Performance budget

UNRESOLVED-EVIDENCE — fixed in the final document per AC-6 (`warmConsultP95Ms: 2000` on `windows-2022`; total governed-integration evidence overhead no worse than 2× the POSIX reference), designed from measured primitive costs anchored to the measured POSIX consult reference, or escalated as a blocking residual.

## RFC-0076 authority-cache interaction

UNRESOLVED-EVIDENCE — per research question 8: portable cache mechanics may proceed, but any authority path whose legitimacy depends on judged evidence stays inside this trust boundary and refuses until certified.
