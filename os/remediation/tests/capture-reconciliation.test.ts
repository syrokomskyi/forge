/* RFC-0087 AC-11 capture/reconciliation truth probe. */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { runRemediationCapture } from "../handlers/capture.ts";
import { remediationFixture, writeReview, flags } from "./helpers.ts";

describe("remediation.capture", () => {
  it("is idempotent, reconciles durable ids, and refuses to create serious findings", async () => {
    const { root, context } = await remediationFixture("forge-rem-cap-");
    const review = await writeReview(root, "review-2026-12-21-12-00-test.md", [{ id: "OBS-1", findingId: "finding-a", claim: "validation remains duplicated", fix: "centralize validation", path: "src/a.ts" }], "ONE");
    const first = await runRemediationCapture(flags({ review }), context);
    expect(first.exitCode).toBe(0);
    expect(first.data?.counts["captured"]).toBe(1);
    const rerun = await runRemediationCapture(flags({ review }), context);
    expect(rerun.exitCode).toBe(0);
    expect(rerun.data?.artifacts).toEqual([]);

    const changed = await writeReview(root, "review-2026-12-21-13-00-test.md", [
      { id: "OBS-1", findingId: "finding-a", severity: "warning", status: "open", claim: "validation remains duplicated", fix: "centralize validation", path: "src/a.ts" },
      { id: "OBS-2", findingId: "finding-new-serious", severity: "critical", status: "open", claim: "new critical", fix: "fix now", path: "src/b.ts" },
    ], "TWO");
    const second = await runRemediationCapture(flags({ review: changed }), context);
    expect(second.exitCode).toBe(0);
    expect(second.data?.counts["reconciled"]).toBe(1);
    expect(second.data?.counts["skippedSerious"]).toBe(1);
    const files = (await readdir(join(root, "docs/remediation/events"), { recursive: true })).map(String);
    expect(files.filter((f) => f.endsWith(".yaml")).length).toBe(2);
    const types = await Promise.all(files.filter((f) => f.endsWith(".yaml")).map(async (f) => (await readFile(join(root, "docs/remediation/events", f), "utf8")).match(/eventType: (.+)/)?.[1]));
    expect(types).toContain("finding-captured");
    expect(types).toContain("finding-reconciled");
  });
});
