/*
<MODULE_CONTRACT>
<purpose>Recognize the regenerable cache judgment shared by session preservation checks. The rule authority is ignored-path-taxonomy.ts (RFC-0082); this module is the compatibility call surface for freeze and removal code.</purpose>
<non-goals><item>No Git tracking decisions and no parallel rule copies.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0082: delegate cache recognition to the ignored-path taxonomy</item><item>F-0271, F-0338: limit disposable cache exemptions while retaining durable session evidence.</item></CHANGE_SUMMARY>
*/

import { isBuiltinRegenerablePath } from "./ignored-path-taxonomy.ts";

export function isDisposableCachePath(relative: string): boolean {
  return isBuiltinRegenerablePath(relative);
}
