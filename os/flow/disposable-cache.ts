/** Explicit regenerable caches; evidence nested under arbitrary directories stays protected. */
const ROOT_CACHES = new Set(["node_modules", ".turbo", "dist", "coverage", ".astro", ".forge-selfhost"]);
const PACKAGE_CACHES = new Set(["node_modules", ".turbo", "dist"]);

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
<CHANGE_SUMMARY><item>F-0271, F-0338: limit disposable cache exemptions while retaining durable session evidence.</item><item>2026-12-13 (W01 release train): admit the `.forge-selfhost` validation harness tree and package-level `dist` — the worktree-setup hook installs/builds both into every governed worktree, so without them every release-worktree teardown refused as FLOW-CUT-01. `.forge-selfhost` is a regenerable npm-installed harness by its own contract; tracked scaffold files never reach the ignored-path classifier. package-level `coverage` and `.astro` remain deliberately uncovered — no evidence they occur in release flow.</item></CHANGE_SUMMARY>
*/
