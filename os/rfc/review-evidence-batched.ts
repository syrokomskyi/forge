/*
<MODULE_CONTRACT>
<purpose>
RFC-0096: batched history reads for the review-evidence evaluation. One
judged consult per scan replaces one spawn per commit; framing is validated
structurally (sha-set membership plus record count, the flow-push CX-33
defence) because separators inside attacker-controlled content can only ADD
records, never remove or merge them — any injection therefore mismatches the
enumeration and the scan falls back to the exact per-commit path.
</purpose>
<non-goals>
  <item>No change to which bytes are judged: per-record payloads feed the same downstream parsing the per-commit path applies.</item>
  <item>No caching across invocations; the consults live inside one scan.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>Framing validation is sha-set plus count equality, never content scanning — additive forgery cannot satisfy both at once, so no control-byte audit of fields is needed at all.</item>
  <item>Fallback is scan-wide: record framing is global, so a partial batched acceptance is never sound.</item>
  <item>Merge and root commits route by the authoritative %P parent list rather than by output-shape inference; root commits reproduce today's unverifiable verdict exactly even though git log would print their full add diff.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-0096: initial batched claim/delta readers with structural framing validation — sha-set plus count framing defence, %P merge/root routing, scan-wide fail-closed fallback</item>
</CHANGE_SUMMARY>
*/

import type { OriginGit } from "./verification-origin.ts";

/** One commit's claim payload — byte-identical shape to the per-commit `git log -1 --format` output. */
export interface CommitClaimRecord {
  sha: string;
  /** The exact per-commit record string the legacy path parses (`%s\x1f…\x1f%B` plus trailing newline shape). */
  record: string;
}

/**
 * Read every commit's claim fields in ONE judged consult. Returns null when
 * the batched read failed or framing validation mismatches — the caller then
 * falls back to the per-commit path. Never returns a partial or narrower scan.
 */
export async function readClaimRecords(
  git: OriginGit,
  base: string,
  head: string,
  shas: readonly string[],
): Promise<CommitClaimRecord[] | null> {
  if (shas.length === 0) return [];
  const format = "%x1e%H%x1f%s%x1f%(trailers:key=X-RFC,valueonly,separator=%x00)%x1f%(trailers:key=Implements,valueonly,separator=%x00)%x1f%(trailers:key=X-ADR,valueonly,separator=%x00)%x1f%B";
  const raw = await git.run(["log", "--reverse", `--format=${format}`, `${base}..${head}`]);
  if (raw === null) return null;
  const parts = raw.split("\x1e");
  const first = parts.shift();
  // The stream starts with the separator; anything foreign before it
  // invalidates the framing. git may emit a leading newline in some shapes.
  if (first === undefined || first.trim() !== "") return null;
  const expected = new Set(shas);
  if (parts.length !== expected.size) return null;
  const records: CommitClaimRecord[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const sep = part.indexOf("\x1f");
    if (sep !== 40) return null;
    const sha = part.slice(0, sep);
    if (!expected.has(sha) || seen.has(sha) || !/^[0-9a-f]{40}$/i.test(sha)) return null;
    seen.add(sha);
    records.push({ sha, record: part.slice(sep + 1) });
  }
  // Ordering parity: rev-list --reverse order is the scan order.
  const order = new Map(shas.map((sha, index) => [sha, index] as const));
  records.sort((a, b) => (order.get(a.sha) ?? 0) - (order.get(b.sha) ?? 0));
  return records;
}

/** One commit's name-status entries plus authoritative parent count for merge/root routing. */
export interface CommitDeltaRecord {
  sha: string;
  /** Parent shas from %P — authoritative: empty for root commits, 2+ for merges. */
  parents: string[];
  /** Raw -z name-status payload for single-parent commits; empty for merges/empty commits. */
  entriesRaw: string;
}

/**
 * Read every commit's name-status delta in ONE judged consult. Returns null
 * on read failure or framing mismatch — caller falls back per-commit.
 * Merge entries are genuinely absent from the stream (git log prints no
 * name-status for merges by default); the caller re-reads those per-commit.
 * Root commits must NOT consume the add-vs-empty stream git log emits — the
 * caller reproduces the per-commit failure verdict for them instead.
 */
export async function readDeltaRecords(
  git: OriginGit,
  base: string,
  head: string,
  shas: readonly string[],
): Promise<CommitDeltaRecord[] | null> {
  if (shas.length === 0) return [];
  const format = "%x1e%H%x1f%P";
  const raw = await git.run(["log", "--reverse", `--format=${format}`, "--name-status", "--find-renames", "-z", `${base}..${head}`]);
  if (raw === null) return null;
  const parts = raw.split("\x1e");
  const first = parts.shift();
  if (first === undefined || first.trim() !== "") return null;
  const expected = new Set(shas);
  if (parts.length !== expected.size) return null;
  const records: CommitDeltaRecord[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    // Chunk shape (empirically pinned): <sha>\x1f<parents>\x00 then an
    // optional single \n separator, then the -z entries payload. The header
    // ends at the first NUL — authoritative because filenames cannot carry
    // NUL bytes on any filesystem, so no forged path can move that boundary.
    // Merge and empty commits emit no entries and may omit the trailing
    // newline entirely (last record) or carry one (interior records).
    const nul = part.indexOf("\x00");
    if (nul === -1) return null;
    const header = part.slice(0, nul);
    let entriesRaw = part.slice(nul + 1);
    if (entriesRaw.startsWith("\n")) entriesRaw = entriesRaw.slice(1);
    if (entriesRaw.endsWith("\n")) entriesRaw = entriesRaw.slice(0, -1);
    const sep = header.indexOf("\x1f");
    if (sep !== 40) return null;
    const sha = header.slice(0, sep);
    if (!expected.has(sha) || seen.has(sha) || !/^[0-9a-f]{40}$/i.test(sha)) return null;
    seen.add(sha);
    // git terminates the header region with a NUL before the newline in -z
    // mode, so the parent list is extracted by hex-token shape rather than by
    // separator splitting — padding bytes can never fabricate or lose a parent.
    const parents = [...header.slice(sep + 1).matchAll(/[0-9a-f]{40}/gi)].map((m) => m[0]);
    records.push({ sha, parents, entriesRaw });
  }
  const order = new Map(shas.map((sha, index) => [sha, index] as const));
  records.sort((a, b) => (order.get(a.sha) ?? 0) - (order.get(b.sha) ?? 0));
  return records;
}
