/* RFC-0087 shared immutable event-store integrity checks for workspace and committed-git readers. */
import type { RemediationEvent } from "./schemas.ts";

export function remediationEventIntegrityProblem(path: string, event: RemediationEvent, seenIds: Set<string>): string | null {
  if (seenIds.has(event.eventId)) return `${path}: duplicate remediation event id ${event.eventId}`;
  const expected = `${event.eventType}-${event.eventId}.yaml`;
  if (!path.endsWith(`/${expected}`)) return `${path}: filename does not match eventType/eventId`;
  seenIds.add(event.eventId);
  return null;
}
