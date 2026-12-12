/** Explicit regenerable caches; evidence nested under arbitrary directories stays protected. */
const ROOT_CACHES = new Set(["node_modules", ".turbo", "dist", "coverage", ".astro"]);
const PACKAGE_CACHES = new Set(["node_modules", ".turbo"]);

export function isDisposableCachePath(relative: string): boolean {
  const parts = relative.split("/");
  return ROOT_CACHES.has(parts[0] ?? "") ||
    (parts[0] === "packages" && parts.length >= 3 && PACKAGE_CACHES.has(parts[2] ?? ""));
}
