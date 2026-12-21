/* RFC-0087 AC-14 control-plane fleet projection trust probe. */
import { access, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { runRemediationBriefing } from "../handlers/briefing.ts";
import { appendRemediationEvent } from "../store.ts";
import { resolveIo } from "../../../src/utils/io.ts";
import { remediationFixture, flags } from "./helpers.ts";

describe("remediation fleet projection", () => {
  it("projects only committed product events read-only and writes projection artifacts in the invoking workspace", async () => {
    const { context } = await remediationFixture("forge-rem-fleet-");
    const root = context.workspaceRoot;
    const product = join(root, "products", "example");
    await mkdir(join(product, "docs/remediation/events"), { recursive: true });
    const io = resolveIo(undefined);
    await appendRemediationEvent(product, "finding-captured", "command:remediation.capture", {
      reportPath: "docs/reviews/code/pkg/review.md",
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
    for (const args of [["init","-q"],["config","user.email","test@example.invalid"],["config","user.name","Forge Test"],["add","."],["commit","-q","-m","fixture"]]) {
      expect((await io.exec("git", args, { cwd: product })).exitCode).toBe(0);
    }
    await writeFile(join(product, "docs/remediation/events/uncommitted-malformed.yaml"), "schema: forge/remediation-event@1\neventId: bad\n");

    const result = await runRemediationBriefing(flags({ "fleet-root": "products", write: true }), context);
    expect(result.exitCode).toBe(0);
    const products = (result.data as unknown as { products: Array<Record<string, unknown>> }).products;
    expect(products).toHaveLength(1);
    expect(products[0]?.["eventCount"]).toBe(1);
    expect(products[0]?.["proposalCount"]).toBe(1);
    expect(products[0]?.["malformed"]).toBeNull();
    expect(result.data?.artifacts).toHaveLength(2);
    for (const artifact of result.data?.artifacts ?? []) await access(join(root, artifact));
    await expect(access(join(product, "docs/remediation/fleet"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("marks committed malformed product-local evidence instead of silently omitting it", async () => {
    const { context } = await remediationFixture("forge-rem-fleet-bad-");
    const root = context.workspaceRoot;
    const product = join(root, "products", "example");
    await mkdir(join(product, "docs/remediation/events"), { recursive: true });
    await writeFile(join(product, "docs/remediation/events/bad.yaml"), "schema: forge/remediation-event@1\neventId: bad\n");
    const io = resolveIo(undefined);
    for (const args of [["init","-q"],["config","user.email","test@example.invalid"],["config","user.name","Forge Test"],["add","."],["commit","-q","-m","fixture"]]) {
      expect((await io.exec("git", args, { cwd: product })).exitCode).toBe(0);
    }
    const result = await runRemediationBriefing(flags({ "fleet-root": "products" }), context);
    expect(result.exitCode).toBe(1);
    expect(result.data?.diagnostics[0]?.rule).toBe("REM-FLEET-03");
    const products = (result.data as unknown as { products: Array<Record<string, unknown>> }).products;
    expect(products[0]?.["malformed"]).toContain("schema-invalid");
    expect(result.data?.artifacts).toEqual([]);
  });
});
