import { describe, expect, it } from "vitest";
import { protoReportSchema, PROTO_REPORT_SCHEMA_ID } from "./proto-report-schema.ts";

const valid = {
  schema: PROTO_REPORT_SCHEMA_ID,
  seam: "api-behavior",
  spec_revision: "sha256:abc",
  created: "2026-12-12",
  question: "Does the upstream API paginate as assumed?",
  method: "Minimal node script hitting the staging endpoint",
  environment: "node 24, staging api v3",
  findings: [
    { statement: "Pagination cursor expires after 60s", spec_impact: "contradicts", amendment_ref: "AMD-003" },
  ],
  reproduction: "clone scratch dir at manifest tree_sha256, pnpm probe",
  integrity: {
    tree_sha256: "a".repeat(64),
    manifest: "probe.ts:bf3e…\npackage.json:91aa…",
  },
  disposal: { deleted: true, deleted_at: "2026-12-12" },
};

describe("proto-report schema (RFC-0067)", () => {
  it("accepts a well-formed report", () => {
    expect(protoReportSchema.parse(valid).seam).toBe("api-behavior");
  });

  it("rejects unknown fields", () => {
    expect(() => protoReportSchema.parse({ ...valid, extra: 1 })).toThrow();
  });

  it("rejects empty findings — silence is not a probe result", () => {
    expect(() => protoReportSchema.parse({ ...valid, findings: [] })).toThrow();
  });

  it("rejects deleted: false and non-boolean disposal flags", () => {
    expect(() => protoReportSchema.parse({ ...valid, disposal: { deleted: false, deleted_at: "2026-12-12" } })).toThrow();
    expect(() => protoReportSchema.parse({ ...valid, disposal: { deleted: "yes", deleted_at: "2026-12-12" } })).toThrow();
  });

  it("rejects malformed tree digest", () => {
    const bad = { ...valid, integrity: { ...valid.integrity, tree_sha256: "xyz" } };
    expect(() => protoReportSchema.parse(bad)).toThrow();
  });

  it("rejects unknown spec_impact vocabulary", () => {
    const bad = { ...valid, findings: [{ ...valid.findings[0], spec_impact: "major" }] };
    expect(() => protoReportSchema.parse(bad)).toThrow();
  });

  it("accepts confirming-only findings — a zero-deviation probe is a finding", () => {
    const doc = { ...valid, findings: [{ statement: "API behaves as specified", spec_impact: "confirms", amendment_ref: null }] };
    expect(protoReportSchema.parse(doc).findings[0]!.spec_impact).toBe("confirms");
  });
});
