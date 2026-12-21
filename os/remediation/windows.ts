/* RFC-0087/RFC-0072 shared typed native-Windows refusal for remediation commands. */
import { formatPlatformRefusal, verifierPosixOnlyRefusal, type PlatformRefusal } from "../../src/platform/platform.ts";

export function remediationWindowsRefusal(command: string): { error: PlatformRefusal; message: string } {
  const error = verifierPosixOnlyRefusal(command);
  return { error, message: formatPlatformRefusal(error) };
}
