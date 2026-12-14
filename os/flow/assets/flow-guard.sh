#!/bin/sh
# flow-guard.sh — Forge fixed-branch-model commit guard (RFC-1486).
#
# Installed by `flow.install` into hooks/flow-guard.sh and invoked from the
# managed blocks in hooks/pre-commit and hooks/pre-merge-commit:
#
#   # >>> forge flow guard (managed by flow.install) >>>
#   sh "$(dirname "$0")/flow-guard.sh" <mode> || exit 1
#   # <<< forge flow guard <<<
#
# POSIX sh only — no node, no pnpm, no bashisms — so it runs in a fresh
# worktree before `pnpm install` and on Windows Git Bash. The guard never
# commits, never writes files and never reads network state.
#
# The branch-name grammar MUST stay byte-identical to FLOW_BRANCH_PATTERN in
# packages/forge/os/flow/branch-name.ts — flow-guard-parity.test.ts compares
# the literal text and the verdicts.

set -eu

refuse() {
  # $1 rule id, $2 message, $3 remedy — stderr, one line per field.
  printf '%s\n' "$1: $2" >&2
  printf 'remedy: %s\n' "$3" >&2
  exit 1
}

# Modes: pre-commit (regular commits), pre-merge-commit (merge commits) and
# pre-push (git passes remote name + URL — the guard ignores its extra
# arguments and stdin). Unknown modes are not ours.
mode="${1:-}"
case "$mode" in
  pre-commit) ;;
  pre-merge-commit) ;;
  pre-push) ;;
  *) exit 0 ;;
esac

# 1. Generated repositories are exempt: a VALID forge.generated.yaml as
#    committed on develop marks a generator-owned repository (extract mirror,
#    deployment repository) — never blocked by this guard.
# RFC-0045 item 9: the exemption is keyed on the marker as committed on
# DEVELOP — the authority branch a session cannot control — never on the
# invoking worktree's content: a session can plant or commit the marker into
# its own branch, so both the working-tree file and branch-committed content
# are session-controlled evidence. develop-committed bytes only enter through
# the integration gate. A missing/unreadable develop ref or absent marker
# reads as non-generated — fail toward enforcement, never toward exemption.
# RFC-0045 item 9 round-2: validity is DEFINED by the canonical text shape —
# exactly three lines in fixed order, the scalar values double-quoted — in
# exact parity with parseCanonicalMarker in os/flow/repo-kind.ts. yaml typing
# (booleans, sequences, anchors, extra keys, unquoted or single-quoted
# variants) is irrelevant by construction: the text either has the canonical
# shape or it exempts nothing. Command substitution strips trailing newlines,
# so printf '%s\n' re-materializes exactly one — wc -l counts true lines.
# Stream-validated with awk — never command substitution: $( ) strips
# trailing newlines, which would make a trailing-blank-line variant
# indistinguishable from the canonical shape in the shell while
# parseCanonicalMarker rejects it — a parity break in the exemption
# direction. Round-3/4: the sentinel `__forge_marker_eof__` is printed by
# the shell ONLY when git show exits 0 — POSIX pipeline status is awk's
# alone, so a producer emitting canonical-looking bytes before failing
# midway must never pass; without the sentinel line the awk END block
# rejects unconditionally. Canonical content ends with exactly one newline
# (the writer's shape), so the sentinel always lands on line 4 of the
# stream; content missing its trailing newline glues the sentinel onto
# line 3 and rejects, in exact parity with the TypeScript twin.
# awk and grep builds differ on whether a carriage return survives in `$0` or
# even matches as a shell literal (native Windows/MSYS builds may treat CRLF as
# the platform line ending). Canonicality is byte-shape validation, so inspect
# the blob as hex with POSIX od and reject a 0d byte before line-shape
# validation instead of relying on platform-specific text-mode semantics. In
# od's two-digit hex byte stream the contiguous text `0d` occurs only for a CR
# byte; `od` itself is part of the Git-for-Windows POSIX utility surface.
if ! git show develop:forge.generated.yaml 2>/dev/null | od -An -tx1 | grep -q '0d' && { git show develop:forge.generated.yaml 2>/dev/null && printf '__forge_marker_eof__\n'; } | awk '
  NR == 1 && $0 != "schema: forge/generated@1" { bad = 1 }
  NR == 2 && $0 !~ /^generator: "[^"]+"$/ { bad = 1 }
  NR == 3 && $0 !~ /^source: "[^"]+"$/ { bad = 1 }
  NR == 4 && $0 != "__forge_marker_eof__" { bad = 1 }
  NR > 4 { bad = 1 }
  END { exit (NR == 4 && !bad) ? 0 : 1 }
'; then
  exit 0
fi

# 2. FORGE_FLOW_OP — closed vocabulary per mode, only Forge flow commands
#    set it. pre-commit accepts `install` (the adoption commit); the
#    pre-merge-commit vocabulary is empty — no flow operation may create a
#    merge commit directly (back-merges go through a port branch under the
#    gate, RFC-1490); pre-push accepts `push` (flow.push). `backmerge` is
#    retired (RFC-1490) and `push` outside pre-push refuses — both with
#    FLOW-GUARD-04.
op_vocabulary="install"
[ "$mode" = "pre-merge-commit" ] && op_vocabulary="<none>"
[ "$mode" = "pre-push" ] && op_vocabulary="push"
case "${FORGE_FLOW_OP:-}" in
  "")
    [ "$mode" != "pre-push" ] || {
      refuse "FLOW-GUARD-05" \
        "pushes go through flow.push (outbound only by operator command, RFC-1491)." \
        "read the risk digest first — pnpm exec forge flow.digest"
    }
    ;;
  install)
    [ "$mode" = "pre-commit" ] || {
      refuse "FLOW-GUARD-04" \
        "FORGE_FLOW_OP='${FORGE_FLOW_OP}' is not a forge flow operation in mode '$mode' (closed vocabulary: $op_vocabulary; RFC-1486/1490)." \
        "unset FORGE_FLOW_OP — only forge flow commands set it"
    }
    exit 0 ;;
  push)
    [ "$mode" = "pre-push" ] || {
      refuse "FLOW-GUARD-04" \
        "FORGE_FLOW_OP='${FORGE_FLOW_OP}' is not a forge flow operation in mode '$mode' (closed vocabulary: $op_vocabulary; RFC-1486/1490)." \
        "unset FORGE_FLOW_OP — only forge flow commands set it"
    }
    exit 0 ;;
  *)
    refuse "FLOW-GUARD-04" \
      "FORGE_FLOW_OP='${FORGE_FLOW_OP}' is not a forge flow operation in mode '$mode' (closed vocabulary: $op_vocabulary; RFC-1486/1490)." \
      "unset FORGE_FLOW_OP — only forge flow commands set it"
    ;;
esac

# pre-push guards outbound transport only — branch rules below are commit rules.
[ "$mode" = "pre-push" ] && exit 0

# 3./4. Resolve the branch — an empty symbolic ref means detached HEAD.
branch=$(git symbolic-ref --short -q HEAD 2>/dev/null) || branch=""
if [ -z "$branch" ]; then
  gitdir=$(git rev-parse --git-dir 2>/dev/null) || gitdir=""
  if [ -n "$gitdir" ] && {
    [ -d "$gitdir/rebase-merge" ] || [ -d "$gitdir/rebase-apply" ] || [ -f "$gitdir/CHERRY_PICK_HEAD" ]
  }; then
    exit 0
  fi
  refuse "FLOW-GUARD-03" \
    "commits on a detached HEAD outside a rebase or cherry-pick are refused (fixed branch model, RFC-1486)." \
    "work on an auto branch — pnpm exec forge flow.open --kind session --slug <slug>"
fi

# Unborn HEAD: only an unborn develop may carry the repository's first
# commit (flow.install points new repositories at develop).
if ! git rev-parse --verify -q HEAD >/dev/null 2>&1; then
  [ "$branch" = "develop" ] && exit 0
fi

# 5. Protected integration branches receive integrations only.
case "$branch" in
  develop|main)
    refuse "FLOW-GUARD-01" \
      "direct commits on '$branch' are refused (fixed branch model, RFC-1486)." \
      "work on an auto branch — pnpm exec forge flow.open --kind session --slug <slug>"
    ;;
esac

# 6. FI-1 grammar — the literal below is the same text as FLOW_BRANCH_PATTERN
#    in packages/forge/os/flow/branch-name.ts (do not diverge).
flow_branch_pattern='^auto/(task|session|fix)-[0-9]{6}-[0-9]{2}-[a-z0-9]+(-[a-z0-9]+)*$'
if ! printf '%s' "$branch" | grep -Eq "$flow_branch_pattern"; then
  refuse "FLOW-GUARD-02" \
    "branch '$branch' is outside the fixed branch model grammar auto/<kind>-<YYMMDD>-<NN>-<slug> (RFC-1486)." \
    "work on an auto branch — pnpm exec forge flow.open --kind session --slug <slug>"
fi

# The regex cannot express: NN 01–99 (never 00), slug length 3–48, YYMMDD a
# real calendar date. Enforce them exactly as parseFlowBranch does.
tail=${branch#auto/}           # <kind>-<YYMMDD>-<NN>-<slug>
tail=${tail#*-}                # <YYMMDD>-<NN>-<slug>
yymmdd=${tail%%-*}
tail=${tail#*-}                # <NN>-<slug>
nn=${tail%%-*}
slug=${tail#*-}

if [ "$nn" = "00" ]; then
  refuse "FLOW-GUARD-02" \
    "branch '$branch' is outside the fixed branch model grammar auto/<kind>-<YYMMDD>-<NN>-<slug> (RFC-1486)." \
    "work on an auto branch — pnpm exec forge flow.open --kind session --slug <slug>"
fi

slug_len=${#slug}
if [ "$slug_len" -lt 3 ] || [ "$slug_len" -gt 48 ]; then
  refuse "FLOW-GUARD-02" \
    "branch '$branch' is outside the fixed branch model grammar auto/<kind>-<YYMMDD>-<NN>-<slug> (RFC-1486)." \
    "work on an auto branch — pnpm exec forge flow.open --kind session --slug <slug>"
fi

# YYMMDD as a real date. ${var#0} strips one leading zero so the numbers stay
# decimal without non-POSIX base prefixes.
yy=${yymmdd%????}
mdpart=${yymmdd#??}
mm=${mdpart%??}
dd=${mdpart#??}
yy_n=${yy#0}
mm_n=${mm#0}
dd_n=${dd#0}
case "$mm_n" in
  1|3|5|7|8|10|12) dim=31 ;;
  4|6|9|11) dim=30 ;;
  2)
    if [ $((yy_n % 4)) -eq 0 ]; then dim=29; else dim=28; fi
    ;;
  *) dim=0 ;;
esac
if [ "$dim" -eq 0 ] || [ "$dd_n" -lt 1 ] || [ "$dd_n" -gt "$dim" ]; then
  refuse "FLOW-GUARD-02" \
    "branch '$branch' is outside the fixed branch model grammar auto/<kind>-<YYMMDD>-<NN>-<slug> (RFC-1486)." \
    "work on an auto branch — pnpm exec forge flow.open --kind session --slug <slug>"
fi

exit 0
