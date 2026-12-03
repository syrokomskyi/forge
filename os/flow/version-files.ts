/*
<MODULE_CONTRACT>
<purpose>Version-file writes for flow.cut (RFC-1490): replace a release
line's `package.json` `"version"` field and the repo's `forge.yaml`
`syncedVersion` textually — formatting, key order and comments are
preserved — then verify the JSON result deep-equals the pre-write document
with only `version` changed. A mismatch throws VersionWriteError (the cut
maps it to FLOW-CUT-11).</purpose>
<non-goals>
  <item>No version math — semver.ts/release-level.ts decide the next version.</item>
  <item>No commits — callers stage and commit the written files.</item>
</non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>Textual first-`"version"`-key replacement — JSON round-trips reformat; the post-write deep-equal catches nested hits.</item>
  <item>`syncedVersion` is a YAML scalar — regex the whole line keeping leading indentation so comments elsewhere in forge.yaml survive.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY>
  <item>RFC-1490: step 2 — verified textual version writes for flow.cut</item>
  <item>RFC-1490: step 2 — registry fix/port widening, FORGE_FLOW_COMMIT gitCommit helper, verified version-files writes</item>
  <item>Plugin-manifest version sync: writeLineVersion moves a line's forge.plugin.yaml version scalar with the package version — the pipeline bump previously advanced package.json only, so every release shipped a manifest lying about its artifact's version.</item>
</CHANGE_SUMMARY>
*/

import { dirname, join } from "node:path";

import { parse as parseYaml } from "yaml";

import type { WorkspaceIO } from "../../src/types.ts";

import type { ReleaseLine } from "./release-lines.ts";

/** The verified-write contract failed — flow.cut maps this to FLOW-CUT-11. */
export class VersionWriteError extends Error {
  readonly file: string;
  constructor(file: string, detail: string) {
    super(`version write to ${file} failed verification: ${detail}`);
    this.name = "VersionWriteError";
    this.file = file;
  }
}

/**
 * Replace the FIRST `"version": "…"` key in the line's version file and
 * verify `JSON.parse(after)` deep-equals `{ ...before, version: next }`.
 * Absent file, absent/unparseable JSON, or a verification mismatch all
 * throw VersionWriteError.
 */
export async function writeLineVersion(
  worktree: string,
  line: ReleaseLine,
  nextVersion: string,
  io: WorkspaceIO,
): Promise<void> {
  if (line.versionFile === null) {
    throw new VersionWriteError("(none)", `release line '${line.id}' has no version file`);
  }
  const file = join(worktree, line.versionFile);
  if (!(await io.exists(file))) {
    throw new VersionWriteError(line.versionFile, "file does not exist");
  }
  const before = await io.readFile(file);
  let beforeDoc: Record<string, unknown>;
  try {
    beforeDoc = JSON.parse(before) as Record<string, unknown>;
  } catch (error) {
    throw new VersionWriteError(
      line.versionFile,
      `unparseable JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const match = before.match(/"version"\s*:\s*"[^"]*"/);
  if (match === null || match.index === undefined) {
    throw new VersionWriteError(line.versionFile, "no top-level '\"version\"' key found");
  }
  const after =
    before.slice(0, match.index) +
    `"version": "${nextVersion}"` +
    before.slice(match.index + match[0].length);
  let afterDoc: Record<string, unknown>;
  try {
    afterDoc = JSON.parse(after) as Record<string, unknown>;
  } catch {
    throw new VersionWriteError(line.versionFile, "post-write JSON failed to parse");
  }
  const expected = JSON.stringify({ ...beforeDoc, version: nextVersion });
  if (JSON.stringify(afterDoc) !== expected) {
    throw new VersionWriteError(
      line.versionFile,
      `verified content differs — the replaced key was not the document's version field`,
    );
  }
  await io.writeFile(file, after);
  await syncPluginManifestVersion(worktree, line, nextVersion, io);
}

/**
 * Plugin release lines ship `forge.plugin.yaml` inside the artifact, and the
 * loader resolves dependencies by the manifest's version — a manifest left
 * behind the package version is a published lie (the drift class the
 * plugin-manifest-version-sync test exists for; every pipeline release
 * before this sync shipped it). When the line's package carries the
 * manifest, its top-level `version:` scalar moves with the package version
 * in the same verified-write discipline; a manifest without the key fails
 * closed. Non-plugin lines carry no manifest and skip silently.
 */
async function syncPluginManifestVersion(
  worktree: string,
  line: ReleaseLine,
  nextVersion: string,
  io: WorkspaceIO,
): Promise<void> {
  const manifestRel = join(dirname(line.versionFile ?? ""), "forge.plugin.yaml");
  const file = join(worktree, manifestRel);
  if (!(await io.exists(file))) return;
  const before = await io.readFile(file);
  const match = before.match(/^version:[^\n]*/m);
  if (match === null || match.index === undefined) {
    throw new VersionWriteError(manifestRel, "plugin manifest carries no top-level version key");
  }
  const after =
    before.slice(0, match.index) + `version: ${nextVersion}` + before.slice(match.index + match[0].length);
  const beforeDoc = parseYaml(before) as Record<string, unknown>;
  let afterDoc: Record<string, unknown>;
  try {
    afterDoc = parseYaml(after) as Record<string, unknown>;
  } catch {
    throw new VersionWriteError(manifestRel, "post-write YAML failed to parse");
  }
  const expected = JSON.stringify({ ...beforeDoc, version: nextVersion });
  if (JSON.stringify(afterDoc) !== expected) {
    throw new VersionWriteError(
      manifestRel,
      `verified content differs — the replaced scalar was not the manifest's version field`,
    );
  }
  await io.writeFile(file, after);
}

/**
 * Replace the `syncedVersion:` scalar in forge.yaml, keeping its
 * indentation and any trailing comment. Absent file or key throws
 * VersionWriteError.
 */
export async function writeSyncedForgeVersion(
  repoRoot: string,
  nextVersion: string,
  io: WorkspaceIO,
): Promise<void> {
  const file = join(repoRoot, "forge.yaml");
  if (!(await io.exists(file))) {
    throw new VersionWriteError("forge.yaml", "file does not exist");
  }
  const before = await io.readFile(file);
  const match = before.match(/^([ \t]*)syncedVersion:\s*\S[^\n]*$/m);
  if (match === null || match.index === undefined) {
    throw new VersionWriteError("forge.yaml", "no 'syncedVersion' key found");
  }
  const after =
    before.slice(0, match.index) +
    `${match[1]}syncedVersion: ${nextVersion}` +
    before.slice(match.index + match[0].length);
  await io.writeFile(file, after);
}
