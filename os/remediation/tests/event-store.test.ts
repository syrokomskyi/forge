/* RFC-0087 AC-9 immutable per-record event-store probe. */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { appendRemediationEvent, loadRemediationEvents } from "../store.ts";
import { remediationEventSchema } from "../schemas.ts";
import { resolveIo } from "../../../src/utils/io.ts";
import { remediationFixture } from "./helpers.ts";

describe("remediation event store", () => {
  it("persists one immutable evidence-bound record per file and fails closed on malformed or duplicated truth", async () => {
    const { root } = await remediationFixture("forge-rem-store-");
    const io = resolveIo(undefined);
    const written = await appendRemediationEvent(root, "finding-captured", "command:remediation.capture", {
      reportPath: "docs/reviews/code/packages-forge/review.md",
      reportSha256: "a".repeat(64),
      reviewId: "REVIEW-TEST",
      candidateSha: "a".repeat(40),
      findingId: "finding-a",
      reportLocalId: "OBS-A-1",
      status: "deferred",
      toStatus: "deferred",
      severity: "observation",
      claimSha256: "b".repeat(64),
      axis: "A",
      claim: "validation remains duplicated",
    }, io, new Date("2026-12-21T00:00:00.000Z"));
    expect(written.path).toMatch(/^docs\/remediation\/events\/2026\/12\/finding-captured-rme-[0-9a-f-]+\.yaml$/);
    const absolute = join(root, written.path);
    const before = await readFile(absolute, "utf8");
    await expect(writeFile(absolute, "mutated\n", { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(absolute, "utf8")).toBe(before);

    const loaded = await loadRemediationEvents(root, io);
    expect(loaded.malformed).toEqual([]);
    expect(loaded.events).toHaveLength(1);
    expect(loaded.events[0]!.sha256).toBe(written.sha256);

    const duplicatePath = join(root, "docs/remediation/events/2026/12", `copy-${written.path.split("/").at(-1)!}`);
    await writeFile(duplicatePath, before);
    const duplicated = await loadRemediationEvents(root, io);
    expect(duplicated.malformed.some((message) => message.includes("filename does not match") || message.includes("duplicate remediation event id"))).toBe(true);

    await writeFile(join(root, "docs/remediation/events/2026/12/finding-captured-rme-123e4567-e89b-42d3-a456-426614174000.yaml"), `schema: forge/remediation-event@1
eventId: rme-123e4567-e89b-42d3-a456-426614174000
eventType: finding-captured
occurredAt: 2026-12-21T00:00:00.000Z
actor: command:remediation.capture
payload:
  findingId: finding-incomplete
`);
    const malformed = await loadRemediationEvents(root, io);
    expect(malformed.malformed.some((message) => message.includes("schema-invalid remediation event"))).toBe(true);
  });


  it("rejects serious findings transitioning into deferred remediation debt", () => {
    const event = {
      schema: "forge/remediation-event@1",
      eventId: "rme-123e4567-e89b-42d3-a456-426614174000",
      eventType: "finding-captured",
      occurredAt: "2026-12-21T00:00:00.000Z",
      actor: "command:remediation.capture",
      payload: {
        reportPath: "docs/reviews/code/pkg/review.md",
        reportSha256: "a".repeat(64),
        reviewId: "REVIEW",
        candidateSha: "b".repeat(40),
        findingId: "finding-serious",
        reportLocalId: "OBS-1",
        status: "deferred",
        toStatus: "deferred",
        severity: "warning",
        claimSha256: "c".repeat(64),
      },
    };
    expect(remediationEventSchema.safeParse(event).success).toBe(false);
  });


  it("rejects inconsistent report status and transition target", () => {
    const event = {
      schema: "forge/remediation-event@1",
      eventId: "rme-123e4567-e89b-42d3-a456-426614174001",
      eventType: "finding-reconciled",
      occurredAt: "2026-12-21T00:00:00.000Z",
      actor: "command:remediation.capture",
      payload: {
        reportPath: "docs/reviews/code/pkg/review.md",
        reportSha256: "a".repeat(64),
        reviewId: "REVIEW",
        candidateSha: "b".repeat(40),
        findingId: "finding-inconsistent",
        reportLocalId: "OBS-1",
        status: "deferred",
        toStatus: "open",
        severity: "observation",
        claimSha256: "c".repeat(64),
      },
    };
    expect(remediationEventSchema.safeParse(event).success).toBe(false);
  });
});
