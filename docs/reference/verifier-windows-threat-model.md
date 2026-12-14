# Windows evidence-verifier threat model

Schema: `forge/verifier-windows-threat-model@1` — exactly one machine-readable matrix block lives in this document (see [Matrix](#matrix)); this prose is its normative context.

Status: **matrix drafted on first evidence** — RFC-0075 implementation. Open escalations: R05 needs a second probe round (watch-event fidelity), R06/R10 carry operator-decision escalations. Line references are navigational, not normative.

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
evidenceBasis:
  run: 49404030328
  committedAt: packages/forge/src/utils/tests/win32-ntfs-probes/evidence/run-49404030328/
  windowsLeg: probe-evidence-win32 (windows-2022, osRelease 10.0.20348)
  posixLeg: probe-evidence-posix (ubuntu-latest)
  note: >-
    Every windowsBinding claim below cites these committed probe documents.
    POSIX rows cite the POSIX leg of the same run. Where a probe result was
    quantum-limited or structurally ambiguous the row says so — no claim
    rests on unprobed platform behavior.
rows:
  - id: R01-file-index-identity
    posixMechanism: >-
      lstat inode identity pins .git and evidence inodes across renames;
      verdicts bind inodes, never names (CX-114, CX-r36 rename detection).
    seam: [S4-preflight, S7-overlay]
    attackClass: [CX-114, CX-r36]
    windowsBinding: >-
      SOUND. libuv st_ino carries the 64-bit NTFS file index: stable across
      same-dir renames, cross-dir renames, AND ancestor renames
      (probe-02 inoStableAcrossRenames/inoStableAcrossParentRename: true,
      raw value 844424930813860 > 2^32). Hardlinks share the index
      (hardlinkInoMatches: true) and junction traversal reports the target's
      index (throughJunctionInoMatches: true), so identity is path-independent
      within a volume. Inode-style identity pinning ports directly.
    probeEvidence: [probe-evidence-win32/probe-02-file-index-stability.json, probe-evidence-posix/probe-02-file-index-stability.json]
    residual: null

  - id: R02-timestamp-drift-detection
    posixMechanism: >-
      kernel-owned ctime is the unforgeable drift tuple: content rewrite,
      chmod, and rename all bump it, and utimes cannot replay it — the
      fingerprint's central guarantee (CX-114).
    seam: [S4-preflight, S7-overlay, S9-write-barrier]
    attackClass: [CX-114, CX-r36]
    windowsBinding: null
    bindingKind: redesign-required
    probeEvidence: [probe-evidence-win32/probe-03-timestamp-drift.json]
    windowsFacts: >-
      Windows has NO kernel change-time in libuv, and the observable
      timestamp quantum on the windows-2022 baseline is ~15.6ms
      (probe-03 granularity: 197 of 200 rapid writes advanced no timestamp
      at all; minPositiveDeltaMs 15.62). Inside one quantum a content
      rewrite, a chmod, and a rename each moved NO timestamp
      (afterContentRewrite/afterChmod/afterRename all false). POSIX contrast:
      rename moved ctime even in-loop. Timestamp-based drift detection on
      win32 is blind to the entire sub-15ms attack window and has no
      ctime-semantics channel at any resolution.
    residual: null
    redesignDirection: >-
      drift detection must re-anchor on byte-content comparison and member-set
      re-enumeration at judgment instants (the verifier already byte-pins
      shape files and re-hashes objects; the claims index is zero-stat by
      construction), with the file index (R01) supplying identity. The cost
      is re-reading bytes the POSIX design only stats — bounded by the
      performance budget rows R09/R10. This is the RFC's anticipated
      canonicalization/content-hashing redesign, now evidence-mandated.

  - id: R03-sharing-mode-reality
    posixMechanism: >-
      rename/unlink of open files always succeeds; the verifier defends by
      pins and watches, never by locking, and mmap/fd channels stay open.
    seam: [S5-watch, S6-fd-inheritance, S9-write-barrier]
    attackClass: [CX-129, CX-r38-W2, CX-r22]
    windowsBinding: >-
      INVERTED. libuv opens files fully shared: rename and unlink of a
      held-open file SUCCEED (probe-01 held-r/held-r+/held-w renameFile and
      unlinkFile all true) — the FILE_SHARE_DELETE hope is dead, a held
      verifier fd locks nothing at file level. BUT Windows structurally
      refuses ancestor-directory renames while any descendant handle is open:
      probe-04 held-file-renameChildDir EPERM, held-file-renameParentDir
      EPERM, and the full rename-exchange attack moveAside EPERM while a
      leaf file is held (control without the hold: fully succeeds). The
      CX-r38-W2 rename-exchange attack class is structurally prevented
      exactly when the verifier holds one open file descriptor inside the
      tree — a stronger primitive than the POSIX parent-dirent watch,
      available from pure Node, at zero cost.
    probeEvidence: [probe-evidence-win32/probe-01-sharing-modes.json, probe-evidence-win32/probe-04-directory-rename-locking.json]
    residual: null
    note: >-
      deleteTree succeeds even while held (per-file unlink rides the sharing
      mode; dirs remove once empty) — deletion-under-you remains possible,
      so byte/identity re-proof at judgment instants stays mandatory. The
      lock is on renames, not existence.

  - id: R04-handle-inheritance
    posixMechanism: >-
      fds pass to children at stdio slots 3+; env pins rewrite to
      /proc/self/fd/N so the child resolves pinned inodes by path
      (CX-129 GIT_INDEX_FILE=/dev/fd/3, CX-r38-W2 root binding).
    seam: [S6-fd-inheritance]
    attackClass: [CX-129, CX-r38-W2]
    windowsBinding: null
    bindingKind: partial-with-redesign
    probeEvidence: [probe-evidence-win32/probe-05-handle-inheritance.json]
    windowsFacts: >-
      UNEXPECTED POSITIVE: fd inheritance at stdio slot 3+ WORKS on win32
      from pure Node — the child fstatSync(3)/readSync(3) the pinned bytes
      (probe-05 childReadingFd3 ok, size 21, exact prefix). What does NOT
      exist is the /dev/fd path namespace: a git child cannot be handed a
      path that resolves through its inherited fd table, so env pins
      (GIT_INDEX_FILE, GIT_WORK_TREE, GIT_DIR) cannot be inode-bound by
      path rewriting. Inheritance is available for verifier-controlled
      children; arbitrary git subprocesses still consume paths.
    residual: null
    redesignDirection: >-
      combine R03's structural rename lock (hold one fd inside each pinned
      root for the consult lifetime — rename-exchange becomes impossible)
      with byte re-proof at use time for path-passed pins, adopting and
      hardening the existing no-/dev/fd path-form fallback contour
      (verifier-git.ts:1167-1176, 3107-3137). The inherited-fd channel
      remains available for verifier-owned validation children that
      re-prove byte content against the pinned inode.

  - id: R05-watch-semantics
    posixMechanism: >-
      inotify queues events at the filesystem operation: a mid-window
      plant+unlink always leaves its event record; draining after child
      close turns any touch into deterministic refusal (CX-r22).
    seam: [S5-watch]
    attackClass: [CX-r22-A, CX-r22-B, CX-r22-D, CX-r22-F]
    windowsBinding: null
    bindingKind: redesign-required
    probeEvidence: [probe-evidence-win32/probe-10-watch-event-fidelity.json, probe-evidence-posix/probe-10-watch-event-fidelity.json, probe-evidence-win32/probe-04-directory-rename-locking.json]
    evidenceRun: 49405720280
    windowsFacts: >-
      DECISIVE (probe-10, run 49405720280): a single plant+unlink inside a
      watched dir leaves the same event record as POSIX (2 rename + 1
      change events with correct filenames) — the kernel does queue the
      transient record. BUT burst loss is catastrophic: a 40-cycle rapid
      plant+unlink burst produced 2 of 120 events on win32 (only burst-0
      visible) vs 120/120 on POSIX. ReadDirectoryChangesW coalesces/drops
      under churn exactly when an attacker would churn. Subdirectory
      plants are invisible to non-recursive watches on both platforms;
      content rewrites are visible on both. Separately probe-04 showed
      win32 watch handle semantics invert POSIX locking: renaming the
      watched dir itself succeeds while parent renames fail EPERM.
    residual:
      attack: >-
        a same-uid process performs rapid plant+unlink cycles inside the
        spawn window — a transient payload the judged child reads but which
        is gone by the post-spawn re-proof. On win32 the watch record is
        lossy under exactly this churn, so neither event capture nor
        endpoint re-proof can prove the plant existed or did not exist.
      reason: >-
        the platform watch channel coalesces burst events by design and
        pure Node exposes no higher-fidelity kernel channel; endpoint-only
        re-proof is blind to mid-window transients in principle.
      verdictImpact: >-
        mid-window transient-plant detection is degraded on win32 versus
        Linux-inotify: single operations are recorded, burst churn is not.
        The defense re-anchors on what IS structural — R03 rename lock
        prevents substitution exchanges while the verifier holds tree fds,
        R02 content re-proof catches state persisting to judgment instants,
        and the claims index stays verifier-owned. The uncovered residue
        is transient-read influence within a single consult window:
        explicitly labeled weaker evidence requiring the operator decision
        the RFC reserves. The POSIX watch never covered worktree-wide
        transients either (CX-r22 scope), so the widening is narrower than
        it first appears — but real for .git-internal transients.
    escalation: operator-decision-required

  - id: R06-write-barrier-procfs
    posixMechanism: >-
      chmod owner-nonwritable barrier forces flips through chmodat (ctime
      drift + IN_ATTRIB), paired with a /proc/pid/fd+maps audit of foreign
      writable descriptions — already degraded off-Linux POSIX.
    seam: [S9-write-barrier]
    attackClass: [CX-r36, CX-104]
    windowsBinding: null
    bindingKind: residual-likely
    probeEvidence: [probe-evidence-win32/probe-03-timestamp-drift.json, probe-evidence-win32/probe-01-sharing-modes.json]
    windowsFacts: >-
      no /proc exists; pure Node cannot enumerate foreign process handles or
      memory mappings on win32. chmod is semantically thin on Windows
      (probe-03: chmod moved no observable timestamp) and the ACL emulation
      libuv exposes cannot revoke write access a same-uid process already
      holds or can reacquire. There is no platform mechanism — at any
      privilege level reachable from pure Node — to observe or revoke
      foreign writable handles to a verifier file.
    residual:
      attack: >-
        a same-uid process opens a verifier-consulted object-store file or
        index with write sharing (permitted by default since libuv shares
        everything, probe-01 secondOpenWrite true) and rewrites bytes
        mid-window, or memory-maps it and flips content without any
        timestamp-observable trace (R02).
      reason: >-
        Windows exposes neither a change-time channel nor a pure-Node
        handle/mapping audit; the sharing model deliberately permits the
        write. The platform cannot prevent the write and the verifier
        cannot observe it.
      verdictImpact: >-
        content re-proof at judgment instants (R02 redesign) bounds the
        window to the consult lifetime but cannot close it: a flip timed
        between the last re-proof and the child's own read is undetectable
        in principle. Verdict-bearing certification on win32 must either
        accept this explicitly labeled weaker evidence (operator decision —
        the RFC's open option) or escalate. Note the honest baseline: on
        non-Linux POSIX the procfs half is already documented-degraded, so
        this residual is a widening of an accepted contour, not a novel
        collapse; on Linux it IS a regression.
    escalation: operator-decision-required

  - id: R07-symlink-junction-surface
    posixMechanism: >-
      symlink target pinning and realpath resolution anchor the indirection
      surface; FIFO/socket/device kinds are refused as shape violations.
    seam: [S4-preflight]
    attackClass: [CX-145, R13]
    windowsBinding: >-
      PRESENT-AND-UNPRIVILEGED: file symlinks, directory symlinks, and
      junctions are all creatable on the windows-2022 baseline with no
      privilege error (probe-06 all creation rows true), including
      relative-target escapes. The attack surface is at least as wide as
      POSIX. Mitigating facts: junctions are dir-only and lstat exposes
      isSymbolicLink uniformly; realpath resolves through both. The
      FIFO-feeder class (CX-144) is structurally absent — no POSIX
      FIFO/socket device nodes exist on win32. The symlink/junction
      indirection machinery ports with junction-aware classification;
      the non-regular-node refusal simplifies.
    probeEvidence: [probe-evidence-win32/probe-06-junction-symlink-surface.json]
    residual: null

  - id: R08-filesystem-detection
    posixMechanism: n/a (support-policy detection surface — no POSIX primitive)
    seam: [cross-cutting]
    attackClass: [support-policy-enforcement]
    windowsBinding: >-
      ENFORCEABLE: fs.statfsSync succeeds on win32 (probe-07 statfsTmpdir
      ok) supplying volume geometry; path-shape analysis (drive-letter vs
      UNC vs \?\-prefixed) is pure-string; the runner baseline is
      confirmed NTFS on a Fixed drive by external-tool cross-check
      (Get-Volume: FileSystemType NTFS, DriveType Fixed). The certification
      policy — local fixed NTFS drive-letter roots certified, UNC/network/
      removable/cloud-synced refused — is enforceable from node-api facts
      plus conservative path-shape rules; ReFS/Dev Drive detection needs
      statfs type-field correlation evidence on those volumes before any
      future certification, exactly as the policy states.
    probeEvidence: [probe-evidence-win32/probe-07-filesystem-identification.json]
    residual: null

  - id: R09-spawn-cost-structure
    posixMechanism: n/a (performance structure)
    seam: [cross-cutting, S1-gitEvidence]
    attackClass: [performance-budget]
    windowsBinding: >-
      MEASURED: process creation dominates — git spawn p50 20.7ms win32 vs
      2.0ms POSIX (10.4x); node child 29.9ms vs 22.9ms. stat-class ops are
      2-20x but small in absolute terms (statSync 0.02ms vs 0.001ms).
      renamePair 0.37ms vs 0.02ms. The POSIX reference consult itself:
      warm judged p50 82.9ms / p95 94.1ms with zero failures, vs
      bestEffort ~3ms — the judgment machinery costs ~80ms on Linux where
      spawns are cheap.
    probeEvidence: [probe-evidence-win32/probe-09-primitive-costs.json, probe-evidence-posix/probe-09-primitive-costs.json, probe-evidence-posix/reference-consult-timing.json]
    residual: null

  - id: R10-performance-budget-shape
    posixMechanism: n/a
    seam: [S1-gitEvidence]
    attackClass: [performance-budget]
    windowsBinding: null
    bindingKind: cost-model-projection
    probeEvidence: [probe-evidence-posix/reference-consult-timing.json, probe-evidence-win32/probe-09-primitive-costs.json]
    analysis: >-
      a judged consult spawns multiple git children (preflight enumerations
      plus the consult itself) and hundreds of stat-class operations. At
      21ms/spawn the spawn share alone projects to roughly 100-250ms per
      consult on windows-2022 before any judgment work; the R02 content
      re-proof redesign ADDS byte reads the POSIX design avoids. The
      warmConsultP95Ms <= 2000 budget on windows-2022 is achievable with
      headroom. The 2x-POSIX-overhead gate (POSIX reference p95 94.1ms ->
      a ~190ms Windows budget) is NOT credibly achievable for the same
      consult shape: even a zero-judgment sequence of the consult's own
      mandatory git spawns approaches or exceeds it, because process
      creation on Windows is 10x and irreducible from pure Node.
    residual:
      attack: n/a (budget impossibility, not a security hole)
      reason: >-
        the 2x-POSIX overhead bound cannot be met on win32 for structural
        reasons measured in probe-09 (10.4x git spawn cost) — it is not a
        engineering-effort gap. The RFC provides exactly this escalation.
      verdictImpact: >-
        recommended operator decision: re-anchor the overhead gate to the
        RFC's own primary axis (warmConsultP95Ms <= 2000 absolute, plus a
        per-integration total-overhead ceiling scaled to the measured
        spawn-cost structure) or accept a structurally larger POSIX-relative
        multiplier with the measurement committed. This is the RFC's
        anticipated impossibility escalation, evidence-backed.
    escalation: operator-decision-required

  - id: R11-evidence-consult-lock
    posixMechanism: >-
      .git/forge/evidence-consult.lock pid+bootId liveness for dead/stale
      classification (RFC-1504 machinery, /proc-derived bootId).
    seam: [S8-consult-lock]
    attackClass: [lock-integrity]
    windowsBinding: null
    bindingKind: redesign-required
    probeEvidence: [probe-evidence-win32/probe-02-file-index-stability.json]
    windowsFacts: >-
      no /proc boot id exists; Windows pid reuse is rapid. Pure Node exposes
      process.kill(pid, 0) liveness and process start times are not
      portably observable without external tools. O_EXCL lock creation and
      lock-file byte comparison are portable; the liveness proof is not.
    redesignDirection: >-
      the lock file can carry a verifier-held-open fd marker: because R03
      shows ancestor renames fail while a descendant is open, and deletion
      of the lock file itself can be made observable, a self-pinned
      re-validation contour (reopen the lock path, compare file index via
      R01, treat pid reuse as always-live within a bounded wait) is a
      candidate. Conservative degradation: bounded wait then refusal,
      which is the fail-closed direction already. Not yet fully designed —
      flagged for the RFC-0079 implementation design with this evidence
      basis.
    residual: null

  - id: R12-authority-cache-mechanics
    posixMechanism: n/a (RFC-0076 interaction facts)
    seam: [cross-cutting]
    attackClass: [cache-materialization]
    windowsBinding: >-
      PORTABLE: hardlinks create and share the file index
      (probe-08 hardlinkCreate true, ino matches, materialization cost
      ~0.004ms POSIX-measured class), junctions to a store dir are creatable
      and readdir-transparent, dir hardlinks are refused EPERM as expected.
      pnpm-style cache materialization mechanics port. Per the RFC boundary
      every authority path whose legitimacy depends on judged evidence
      stays inside the trust boundary and refuses until certified — the
      portable mechanics do not weaken that gate.
    probeEvidence: [probe-evidence-win32/probe-08-authority-cache-facts.json]
    residual: null
```


## Filesystem support policy

Fixed on probe evidence (matrix row R08, probe-07):

- **Certification target: local fixed NTFS volumes on drive-letter paths.**
  The windows-2022 baseline is confirmed NTFS on a Fixed drive
  (Get-Volume cross-check: FileSystemType NTFS, DriveType Fixed). Every
  matrix binding was measured on this surface and certifies nothing beyond
  it.
- **Detection contour:** conservative path-shape analysis from pure Node —
  drive-letter absolute paths (`C:\…`) are candidates; UNC (`\\…`),
  `\\?\`-prefixed, and volume-guid paths are refused for verdict-bearing
  verification until separately proven. `fs.statfsSync` succeeds on win32
  and supplies volume geometry as a secondary signal; cloud-synced roots
  (OneDrive-class reparse virtualization) are refused by default because
  placeholder hydration makes byte content unstable under re-proof — no
  probe evidence exists for them and none is claimed.
- **ReFS and Dev Drive require separate evidence.** Dev Drive is ReFS-backed
  with a different filter-manager posture (performance features, delayed
  sharing semantics); none of the R01–R06 bindings are assumed to transfer.
  Certification there is a future probe program, not a residual.
- **Unknown/unidentifiable volumes fail closed** — the absence of detection
  confidence is a refusal, never a silent certification.

## Performance budget

Measured basis (matrix rows R09/R10, run 49404030328):

- POSIX reference, warm no-op judged consult on ubuntu-latest: **p50 82.9ms,
  p95 94.1ms**, zero failures; the judgment machinery itself costs ~80ms of
  that (bestEffort contrast ~3ms).
- win32 primitive costs: git spawn p50 20.7ms (10.4× POSIX), node spawn
  29.9ms, stat-class ops small in absolute terms.

`warmConsultP95Ms: 2000` on windows-2022 is achievable with headroom: even
the R02 content re-proof redesign's added byte reads are sub-millisecond
per file class at measured rates, and the spawn share projects to roughly
100–250ms per consult.

The **2× POSIX overhead gate is structurally impossible** on win32 — not an
engineering gap: process creation at 10.4× is irreducible from pure Node,
and even the consult's mandatory git spawns alone approach the ~190ms
bound. Per AC-6 this impossibility is escalated as a blocking residual
(matrix row R10) with the measurement committed; the operator decision the
RFC requires is between re-anchoring the gate on the absolute axis
(`warmConsultP95Ms: 2000` plus a scaled per-integration ceiling) or
accepting a documented larger POSIX-relative multiplier.

## RFC-0076 authority-cache interaction

Fixed on probe evidence (matrix row R12, probe-08): cache materialization
mechanics are portable — hardlinks create cross-directory and share the
file index at negligible cost, junctions to a store directory are creatable
and readdir-transparent, and directory hardlinks are refused as expected.
The boundary stands unchanged: portable cache mechanics may proceed, but
any authority path whose legitimacy depends on judged evidence stays inside
this trust boundary and refuses until RFC-0079 certification.
