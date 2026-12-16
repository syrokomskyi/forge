/*
<MODULE_CONTRACT>
<purpose>Open-mission scan for forge's flow gates — globs missions/<id>/mission.yaml
under a checkout, counts `state: "open"`, treats an unreadable manifest as open
(a corrupt live work unit must never silently pass). Transitional host-layout
awareness retained in core: inert in repos without a missions/ tree. Target state
per Werkstatt RFC-1645 is a host-port extension registered by the host's plugin
(extraction at program WP-4/5/8) — recorded in the protection migration map.
</purpose>
<non-goals>
  <item>Read-only — never mutates mission state; mission lifecycle operations are studio-private and did not transfer to core.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
  <item>RFC-0035: expose shared mission manifest state reader</item>
</CHANGE_SUMMARY>
*/

import { basename, dirname, join } from "node:path";

import { parse as yamlParse } from "yaml";

import type { WorkspaceIO } from "../../src/types.ts";

export interface MissionManifestState {
  readable: boolean;
  state: string | undefined;
}

/** Read one mission manifest through the shared YAML parser; unreadable or
 * malformed content is explicit, never coerced to closed. */
export async function readMissionState(
  worktree: string,
  id: string,
  io: WorkspaceIO,
): Promise<MissionManifestState> {
  try {
    const parsed = yamlParse(await io.readFile(join(worktree, "missions", id, "mission.yaml"))) as {
      state?: unknown;
    } | null;
    return {
      readable: true,
      state: typeof parsed?.state === "string" ? parsed.state : undefined,
    };
  } catch {
    return { readable: false, state: undefined };
  }
}

/**
 * Mission ids whose `missions/<id>/mission.yaml` declares `state: "open"`.
 * An unreadable manifest counts as open. Sorted for deterministic output.
 */
export async function openMissionsIn(
  worktree: string,
  io: WorkspaceIO,
): Promise<string[]> {
  const manifests = await io.glob("missions/*/mission.yaml", { cwd: worktree });
  const open: string[] = [];
  for (const rel of manifests) {
    const id = basename(dirname(rel));
    const manifest = await readMissionState(worktree, id, io);
    if (!manifest.readable || manifest.state === "open") open.push(id);
  }
  return open.sort();
}
