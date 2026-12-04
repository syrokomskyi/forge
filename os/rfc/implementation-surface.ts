/* Shared RFC implementation-surface classification for review evidence gates. */
export function implementationSurface(path: string): boolean {
  if (/^docs\/(rfcs|reviews|sessions|metrics|audits)\//.test(path)) return false;
  if (/\.generated\.(yaml|yml|json|md)$/.test(path)) return false;
  return !/^(README|CHANGELOG|LICENSE|SECURITY|CONTRIBUTING)(\.[A-Za-z]+)?$/i.test(path);
}
