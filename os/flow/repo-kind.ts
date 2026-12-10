/*
<MODULE_CONTRACT>
<purpose>Repository-kind detection for the fixed branch model (RFC-1486) —
classifies a repository as governed (forge.yaml, no marker), exempt
(forge.generated.yaml carrying the forge/generated@1 schema) or ungoverned.
Generated repositories are never blocked by the guard or by flow.check.</purpose>
<non-goals>
  <item>No flow.check rule evaluation — handlers turn detection results into diagnostics.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>A marker failing the schema is a structured FLOW-05 error, never an exemption — malformed files stay governed.</item>
  <item>Bare repositories read root files via `git show HEAD:<name>` — they carry no working tree.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-1486: step 1 — fixed branch-model grammar, marker detection contracts, git helpers</item>
  <item>RFC-1486: step 1 — branch grammar, marker detection, git helpers</item>
  <item>RFC-1486: review r1 — committed-state adoption gate, uncommitted-hook committedness, step-failure trail, idempotency declaration, lazy asset resolution</item>
  <item>RFC-1491: independent-review pass — shared lock constants, publishable pending filter, declared rules, hold ordering, sha-pinned refspecs</item>
  <item>RFC-1616: close RFC-1616 r3 trust-boundary counterexamples</item>
</CHANGE_SUMMARY>
*/

import { join } from "node:path";

import { z } from "zod";

import type { WorkspaceIO } from "../../src/types.ts";

import { gitEvidence, isBare } from "./git.ts";

export const GENERATED_MARKER_FILE = "forge.generated.yaml";
export const FORGE_CONFIG_FILE = "forge.yaml";

export const generatedMarkerSchema = z
  .object({
    schema: z.literal("forge/generated@1"),
    generator: z.string().min(1),
    source: z.string().min(1),
  })
  .strict();
export type GeneratedMarker = z.infer<typeof generatedMarkerSchema>;

/**
 * RFC-0045 item 9 round-2: marker validity is DEFINED by the canonical text
 * shape, not by yaml semantics. The marker is a machine-owned artifact — the
 * writer emits exactly three lines in fixed order with double-quoted scalar
 * values and at most one trailing newline:
 *
 *   schema: forge/generated@1
 *   generator: "<non-empty, no double-quote>"
 *   source: "<non-empty, no double-quote>"
 *
 * Parse-level yaml typing (booleans, numbers, sequences, anchors, extra
 * keys, quoting variants) can never diverge the hook's verdict from the
 * authoritative schema, because the POSIX-sh guard implements this exact
 * text shape in grep and both sides share one definition. Anything outside
 * the canonical shape is not a valid marker — it exempts nothing and fails
 * toward enforcement in every reader.
 */
export const CANONICAL_MARKER_SCHEMA_LINE = "schema: forge/generated@1";

/**
 * Byte-exact canonical scalar extraction — deliberately NO regex anchors.
 * Three independent review rounds misattributed Python/Ruby `$` semantics
 * (match-before-final-newline) to JavaScript's strict end-of-input `$`;
 * the byte sequences they named were already pinned as rejecting on both
 * sides and the pins passed, but the proof obligation recurred. Structural
 * surgery is indisputable: startsWith/endsWith compare exact bytes, so a
 * CR-terminated line ends with `\r`, never with the closing quote — the
 * rejection needs no regex-semantics argument at all.
 */
function canonicalScalar(line: string, key: "generator" | "source"): string | null {
  const prefix = `${key}: "`;
  if (!line.startsWith(prefix) || !line.endsWith('"')) return null;
  const inner = line.slice(prefix.length, -1);
  if (inner.length === 0 || inner.includes('"')) return null;
  return inner;
}

/** Parse the canonical marker text shape — the single validity definition. */
export function parseCanonicalMarker(text: string): GeneratedMarker | null {
  // Round-4: the canonical shape REQUIRES the trailing newline (the writer
  // always emits it). Only then does the hook's sentinel line land at a
  // fixed stream position — a tolerance here would be a parity break, since
  // newline-less content corrupts the sentinel in the shell pipeline.
  const lines = text.split("\n");
  if (lines.length !== 4 || lines[3] !== "") return null;
  if (lines[0] !== CANONICAL_MARKER_SCHEMA_LINE) return null;
  const generator = canonicalScalar(lines[1] ?? "", "generator");
  const source = canonicalScalar(lines[2] ?? "", "source");
  if (generator === null || source === null) return null;
  return { schema: "forge/generated@1", generator, source };
}

export type RepoKind =
  | { kind: "governed" } // forge.yaml present, no marker
  | { kind: "exempt"; marker: GeneratedMarker }
  | { kind: "ungoverned" }; // no forge.yaml

export type RepoKindDetection =
  | { ok: true; repoKind: RepoKind }
  /** The marker exists but fails forge/generated@1 — FLOW-05 material. */
  | { ok: false; reason: "invalid-marker"; detail: string };

/**
 * Detect the repository kind from committed/working state only (DNA-105) —
 * the working-tree marker for non-bare repositories, `HEAD:<file>` for bare
 * ones. Never consults process-global state.
 */
export async function detectRepoKind(
  repoRoot: string,
  io: WorkspaceIO,
): Promise<RepoKindDetection> {
  const bare = await isBare(repoRoot, io);
  const markerText = await readRepoRootFile(repoRoot, GENERATED_MARKER_FILE, io, bare);
  if (markerText !== null) {
    const marker = parseCanonicalMarker(markerText);
    if (marker === null) {
      return {
        ok: false,
        reason: "invalid-marker",
        detail:
          `${GENERATED_MARKER_FILE} fails the canonical forge/generated@1 shape ` +
          '(exactly three lines: `schema: forge/generated@1`, then double-quoted `generator` and `source` scalars)',
      };
    }
    return { ok: true, repoKind: { kind: "exempt", marker } };
  }
  const forgeConfig = await readRepoRootFile(repoRoot, FORGE_CONFIG_FILE, io, bare);
  return {
    ok: true,
    repoKind: forgeConfig !== null ? { kind: "governed" } : { kind: "ungoverned" },
  };
}

/**
 * Read a file at the repository top level: from the working tree for non-bare
 * repositories, from `git show HEAD:<name>` for bare ones. Returns null when
 * the file does not exist.
 */
export async function readRepoRootFile(
  repoRoot: string,
  name: string,
  io: WorkspaceIO,
  bare: boolean,
): Promise<string | null> {
  if (bare) {
    // Adoption state lives on develop in the fixed branch model — HEAD on a
    // bare repository may point at main, which carries no markers/hooks.
    // Committed-evidence read — the scrubbed channel, or session GIT_*
    // redirection substitutes what adoption state the file reports (CX-46).
    for (const ref of ["refs/heads/develop", "HEAD"]) {
      const result = await gitEvidence(repoRoot, ["show", `${ref}:${name}`]);
      if (result.exitCode === 0) return result.stdout;
    }
    return null;
  }
  const path = join(repoRoot, name);
  return (await io.exists(path)) ? io.readFile(path) : null;
}
