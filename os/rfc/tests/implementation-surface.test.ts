/*
<MODULE_CONTRACT>
<purpose>RFC-0081 AC-2 — friction bookkeeping leaves the implementation surface
classifier; every path outside the enumerated exemptions keeps its current
classification.</purpose>
<non-goals><item>Detection-level delta analysis lives in review-evidence-gate.test.ts.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0081: friction exemption classifier probes</item></CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";

import { implementationSignalSurface, implementationSurface } from "../implementation-surface.ts";

describe("implementationSurface friction exemption (RFC-0081 AC-2)", () => {
  it("classifies docs/frictions entries as non-implementation", () => {
    expect(implementationSurface("docs/frictions/2026-12-16-friction.yaml")).toBe(false);
    expect(implementationSurface("docs/frictions/nested/deep.yaml")).toBe(false);
    expect(implementationSignalSurface("docs/frictions/2026-12-16-friction.yaml")).toBe(false);
  });

  it("does not exempt lookalike paths outside the enumerated root", () => {
    expect(implementationSurface("docs/frictionsh/x.yaml")).toBe(true);
    expect(implementationSurface("docs/xfrictions/y.yaml")).toBe(true);
    expect(implementationSurface("frictions/x.yaml")).toBe(true);
  });

  it("keeps real implementation surfaces classified as implementation", () => {
    expect(implementationSurface("packages/forge/os/flow/git.ts")).toBe(true);
    expect(implementationSignalSurface("packages/forge/os/flow/git.ts")).toBe(true);
    expect(implementationSurface("src/index.ts")).toBe(true);
  });

  it("keeps the pre-existing documentation exemptions", () => {
    expect(implementationSurface("docs/sessions/2026/x.md")).toBe(false);
    expect(implementationSurface("docs/metrics/x.yaml")).toBe(false);
    expect(implementationSurface("docs/audits/x.yaml")).toBe(false);
  });
});
