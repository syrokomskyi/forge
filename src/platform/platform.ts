/*
<MODULE_CONTRACT>
<purpose>RFC-0073: shared platform identity and portable refusal contracts for the standalone CLI consumer surface.</purpose>
<non-goals><item>No machine mutation and no verifier redesign — this module only names platform truth and typed refusal shape.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial platform identity and WIN32 refusal helpers.</item>
  <item>RFC-0079: remove the retired verifier-wide POSIX-only refusal factory after the certified admission lift.</item>
</CHANGE_SUMMARY>
*/

export type PlatformId = "linux" | "darwin" | "win32";

export function currentPlatform(): PlatformId {
  return process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux";
}

export interface PlatformRefusal {
  id: `WIN32-${string}`;
  surface: string;
  reason: string;
  remediation: string;
  blocking: true;
}

export function platformRefusal(input: {
  id: `WIN32-${string}`;
  surface: string;
  reason: string;
  remediation: string;
}): PlatformRefusal {
  return { ...input, blocking: true };
}


export function formatPlatformRefusal(refusal: PlatformRefusal): string {
  return `${refusal.id}: ${refusal.surface} — ${refusal.reason}. Remediation: ${refusal.remediation}`;
}

export function platformRefusalJson(refusal: PlatformRefusal): string {
  return JSON.stringify({ error: refusal });
}
