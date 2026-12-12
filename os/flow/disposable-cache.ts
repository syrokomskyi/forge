/** Explicit regenerable caches; evidence nested under arbitrary directories stays protected. */
const ROOT_CACHES = new Set(["node_modules", ".turbo", "dist", "coverage", ".astro"]);
const PACKAGE_CACHES = new Set(["node_modules", ".turbo"]);

export function isDisposableCachePath(relative: string): boolean {
  const parts = relative.split("/");
  return ROOT_CACHES.has(parts[0] ?? "") ||
    (parts[0] === "packages" && parts.length >= 3 && PACKAGE_CACHES.has(parts[2] ?? ""));
}
/*
<MODULE_CONTRACT>
<purpose>Recognize the explicit recreatable cache path allowlist shared by session preservation checks.</purpose>
<non-goals><item>No Git tracking decisions or broad directory wildcard exemptions.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>F-0271, F-0338: limit disposable cache exemptions while retaining durable session evidence.</item></CHANGE_SUMMARY>
*/
