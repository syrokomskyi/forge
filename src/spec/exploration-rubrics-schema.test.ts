import { describe, expect, it } from "vitest";
import { explorationRubricsSchema, EXPLORATION_RUBRICS_SCHEMA_ID } from "./exploration-rubrics-schema.js";

const valid = {
  schema: EXPLORATION_RUBRICS_SCHEMA_ID,
  question: "Which storage backend?",
  criteria: [
    { id: "operability", name: "Operability", weight: "high", description: "Day-two operations cost" },
  ],
  evaluation: [
    { variant: "sqlite", scores: { operability: "strong" } },
    { variant: "postgres", scores: { operability: "unknown" }, notes: "unverified in target env" },
  ],
  collapse: { status: "open", chosen: null, rejected: [], rationale: null },
};

describe("exploration-rubrics schema (RFC-0065)", () => {
  it("accepts a well-formed open document incl. unknown scores", () => {
    expect(explorationRubricsSchema.parse(valid).schema).toBe(EXPLORATION_RUBRICS_SCHEMA_ID);
  });

  it("accepts bounced collapse status", () => {
    const doc = { ...valid, collapse: { status: "bounced", chosen: null, rejected: [], rationale: "operator requested re-divergence" } };
    expect(explorationRubricsSchema.parse(doc).collapse.status).toBe("bounced");
  });

  it("accepts collapsed with chosen variant", () => {
    const doc = { ...valid, collapse: { status: "collapsed", chosen: "sqlite", rejected: ["postgres"], rationale: "operability" } };
    expect(explorationRubricsSchema.parse(doc).collapse.chosen).toBe("sqlite");
  });

  it("rejects unknown top-level fields", () => {
    expect(() => explorationRubricsSchema.parse({ ...valid, extra: true })).toThrow();
  });

  it("rejects numeric weights — no pretend-precision", () => {
    const doc = { ...valid, criteria: [{ ...valid.criteria[0], weight: 3 }] };
    expect(() => explorationRubricsSchema.parse(doc)).toThrow();
  });

  it("rejects premature collapse — open status with chosen variant", () => {
    const doc = { ...valid, collapse: { status: "open", chosen: "sqlite", rejected: [], rationale: null } };
    expect(() => explorationRubricsSchema.parse(doc)).toThrow(/premature collapse/);
  });

  it("rejects collapsed without chosen variant", () => {
    const doc = { ...valid, collapse: { status: "collapsed", chosen: null, rejected: [], rationale: "x" } };
    expect(() => explorationRubricsSchema.parse(doc)).toThrow();
  });

  it("rejects unknown score vocabulary", () => {
    const doc = { ...valid, evaluation: [{ variant: "sqlite", scores: { operability: "great" } }] };
    expect(() => explorationRubricsSchema.parse(doc)).toThrow();
  });
});
