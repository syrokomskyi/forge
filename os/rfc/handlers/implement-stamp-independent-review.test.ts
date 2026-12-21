/*
<MODULE_CONTRACT>
<purpose>RFC-IMP-17 tests (RFC-0029): stamping requires newest committed
independent review evidence to be closable, honestly isolated, and explicit
about contract-semantics scope.</purpose>
<non-goals><item>RFC-IMP-15 deviation bookkeeping stays in implement-stamp-deviations.test.ts.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0029: noncanonical review evidence visibility regression tests</item>  <item>RFC-0029: independent review stamp gate tests</item>  <item>RFC-0029: freshness certification-mutation and semantic-invalidation tests</item>
  <item>RFC-0029: malformed typed binding regression test</item>
</CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import type { OriginGit } from "../verification-origin.ts";
import { evaluateIndependentReviewGate } from "./implement-stamp-deviations.ts";
import { implementationSurface, provenGeneratedEvidenceBlob } from "../implementation-surface.ts";
import { byteHashHex, normalizeProbes } from "../verification-evidence.ts";

const RFC_ID = "RFC-9002";
const REVIEWS_DIR = "docs/reviews";

function fakeGit(files: Record<string, string>, diffSinceCandidate = "", diffDetails: Record<string, string> = {}): OriginGit {
  const paths = Object.keys(files);
  const commitFor = (path: string) => `${String(paths.indexOf(path) + 1).padStart(40, "0")}`;
  return {
    run: async (args: string[]) => {
      if (args[0] === "ls-tree") return `${paths.join("\n")}\n`;
      if (args[0] === "show") {
        const spec = String(args[1] ?? "");
        if (files[spec] !== undefined) return files[spec];
        const rel = spec.replace(/^[^:]*:/, "");
        if (files[rel] !== undefined) return files[rel];
        const rev = spec.split(":", 1)[0] ?? "";
        const keyed = `${rev.includes("^") ? "0123456789abcdef0123456789abcdef01234567" : "HEAD"}:${rel}`;
        return files[keyed] ?? null;
      }
      if (args[0] === "rev-list") {
        if (args.includes("--merges")) return "0\n";
        return `${paths.map((_, index) => commitFor(paths[paths.length - 1 - index]!)).join("\n")}\n`;
      }
      if (args[0] === "log") {
        const path = String(args[args.length - 1] ?? "");
        return paths.includes(path) ? `${commitFor(path)}\n` : null;
      }
      if (args[0] === "diff") {
        const separator = args.indexOf("--");
        if (separator !== -1) return diffDetails[args[separator + 1] ?? ""] ?? "";
        return diffSinceCandidate;
      }
      return null;
    },
    runExit: async () => ({ code: 0, stdout: "" }),
  };
}

function receiptYaml(outcome: string, model = "test-model"): string {
  const h = "0".repeat(64);
  return [
    "schema: forge/review-dispatch@1",
    "dispatchId: test-dispatch",
    "backend: opencode",
    `binary: ${outcome === "binary-missing" ? "null" : "/tmp/opencode"}`,
    `model: ${model}`,
    "cwd: /tmp/worktree",
    `promptSha256: '${h}'`,
    `stdoutSha256: '${h}'`,
    `stderrSha256: '${h}'`,
    "startedAt: 2026-12-10T00:00:00.000Z",
    "finishedAt: 2026-12-10T00:00:01.000Z",
    "durationMs: 1000",
    `permissionOverlaySha256: '${h}'`,
    `outcome: ${outcome}`,
    `exitCode: ${outcome === "success" ? "0" : outcome === "execution-failed" ? "1" : "null"}`,
    `error: ${outcome === "success" ? "null" : "dispatch failed"}`,
    "",
  ].join("\n");
}

function bindReceipt(reportText: string, receipt: string, receiptPath = "docs/reviews/dispatch/test.yaml"): string {
  const hash = createHash("sha256").update(receipt).digest("hex");
  return reportText.replace(/  model: [^\n]+/, (line) => `${line}\n  dispatchReceipt: ${receiptPath}\n  dispatchReceiptSha256: ${hash}`);
}

function report(opts: {
  id: string;
  isolation?: string;
  fallback?: string;
  blockLevel?: string;
  semantics?: string;
  surfaces?: string[];
  rfcIds?: string[];
  model?: string;
  backend?: string;
}): string {
  const lines = [
    "---",
    `reviewId: ${opts.id}`,
    `rfcId: ${RFC_ID}`,
    "candidateSha: 0123456789abcdef0123456789abcdef01234567",
    "reviewer:",
    "  skill: fo-review",
    ...(opts.isolation ? [`  isolation: ${opts.isolation}`] : []),
    ...(opts.fallback ? [`  isolationFallback: ${opts.fallback}`] : []),
    `  model: ${opts.model ?? "test-model"}`,
    ...(opts.backend ? [`  backend: ${opts.backend}`] : []),
    "date: 2026-12-04",
    "findingsSchema: forge/review-findings@2",
    ...(opts.blockLevel === "warning" ? [
      "verdict: needs-revision",
      "escalation: none",
      "observations:",
      "  - id: OBS-A-1",
      "    findingId: finding-tracked-warning",
      "    kind: finding",
      "    axis: A",
      "    severity: warning",
      "    status: open",
      "    claim: tracked warning",
      "    fix: repair the tracked warning",
    ] : ["verdict: approved", "escalation: none", "observations: []"]),
    "diffRange: base...HEAD",
    "filesReviewed:",
    "  - packages/forge/os/rfc/review-evidence-gate.ts",
    ...(opts.blockLevel ? [`blockLevel: ${opts.blockLevel}`] : []),
    ...(opts.semantics ? [`contractSemantics: ${opts.semantics}`] : []),
  ];
  if (opts.surfaces) {
    lines.push("contractImpactSurfaces:");
    for (const surface of opts.surfaces) lines.push(`  - ${surface}`);
  }
  if (opts.rfcIds) {
    lines.push("rfcIds:");
    for (const id of opts.rfcIds) lines.push(`  - ${id}`);
  }
  lines.push("---", "", "# review");
  return `${lines.join("\n")}\n`;
}

function deferredPassReport(id: string, findingId = "finding-deferred-debt"): string {
  return report({ id, isolation: "subagent", blockLevel: "pass", semantics: "none" }).replace("observations: []", `observations:
  - id: OBS-E-1
    findingId: ${findingId}
    kind: finding
    axis: E
    severity: observation
    status: deferred
    claim: deferred observation debt
    fix: repair deferred observation debt`);
}

function captureEventFor(reportPath: string, reportContent: string, findingId = "finding-deferred-debt"): { path: string; content: string } {
  const eventId = "rme-123e4567-e89b-42d3-a456-426614174000";
  const claim = "deferred observation debt";
  const content = `schema: forge/remediation-event@1
eventId: ${eventId}
eventType: finding-captured
occurredAt: 2026-12-21T00:00:00.000Z
actor: command:remediation.capture
payload:
  reportPath: ${reportPath}
  reportSha256: ${createHash("sha256").update(reportContent).digest("hex")}
  reviewId: REVIEW-CAPTURE-TEST
  candidateSha: 0123456789abcdef0123456789abcdef01234567
  findingId: ${findingId}
  reportLocalId: OBS-E-1
  status: deferred
  toStatus: deferred
  severity: observation
  claimSha256: ${createHash("sha256").update(claim).digest("hex")}
`;
  return { path: `docs/remediation/events/2026/12/finding-captured-${eventId}.yaml`, content };
}

const gate = (files: Record<string, string>, reviewsDir: string | null = REVIEWS_DIR) =>
  evaluateIndependentReviewGate({ rfcId: RFC_ID, git: fakeGit(files), reviewsDir });

describe("RFC-IMP-17 — independent review truth", () => {
  it("refuses when no committed review binds the RFC", async () => {
    const res = await gate({});
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.message).toContain("no committed independent fo-review report");
  });

  it("fails closed when committed review-shaped evidence uses a wrong extension", async () => {
    const valid = report({ id: "REVIEW-PASS", isolation: "subagent", blockLevel: "pass", semantics: "none" });
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-12-00-packages-forge.md": valid,
      "docs/reviews/code/packages-forge/not-a-review.yaml": "not: canonical review evidence\n",
    });
    expect(res.errors[0]!.message).toContain("unparseable or malformed report");
  });

  it("keeps valid pre-contract legacy review artifacts historical without poisoning modern evidence", async () => {
    const valid = report({ id: "REVIEW-PASS", isolation: "subagent", blockLevel: "pass", semantics: "none" });
    const legacy = `---\nrfcId: RFC-0026\ncandidateSha: c2166218\nround: 0\nisolation: subagent\nreviewerModel: subagent_explore\nverdict: findings\ndiffRange: base..HEAD\n---\n\n# historical review\n`;
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-12-00-packages-forge.md": valid,
      "docs/reviews/code/profiles/review-2026-12-02-16-rfc-0026.md": legacy,
    });
    expect(res.errors).toEqual([]);
  });

  it("a legacy report bound to the same RFC remains historical once modern evidence exists", async () => {
    const valid = report({ id: "REVIEW-PASS", isolation: "subagent", blockLevel: "pass", semantics: "none" });
    const legacy = `---
rfcId: ${RFC_ID}
candidateSha: c2166218
round: 0
isolation: subagent
reviewerModel: subagent_explore
verdict: findings
diffRange: base..HEAD
---

# historical review
`;
    const res = await gate({
      "docs/reviews/code/profiles/review-2026-12-02-16-rfc-9002.md": legacy,
      "docs/reviews/code/packages-forge/review-2026-12-04-12-00-packages-forge.md": valid,
    });
    expect(res.errors).toEqual([]);
  });

  it("a newer legacy report is non-closing even when an older modern pass exists", async () => {
    const valid = report({ id: "REVIEW-PASS", isolation: "subagent", blockLevel: "pass", semantics: "none" });
    const legacy = `---
rfcId: ${RFC_ID}
candidateSha: c2166218
round: 0
isolation: subagent
reviewerModel: subagent_explore
verdict: findings
diffRange: base..HEAD
---

# historical review
`;
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-12-00-packages-forge.md": valid,
      "docs/reviews/code/profiles/review-2026-12-02-16-rfc-9002.md": legacy,
    });
    expect(res.errors[0]!.message).toContain("legacy artifact");
  });

  it("legacy reports alone never satisfy the independent review requirement", async () => {
    const legacy = `---
rfcId: ${RFC_ID}
candidateSha: c2166218
round: 0
isolation: subagent
reviewerModel: subagent_explore
verdict: approved
diffRange: base..HEAD
---

# historical review
`;
    const res = await gate({
      "docs/reviews/code/profiles/review-2026-12-02-16-rfc-9002.md": legacy,
    });
    expect(res.errors[0]!.message).toContain("pre-contract legacy artifacts do not count");
  });

  it("fails closed when a canonical-looking filename carries an impossible timestamp", async () => {
    const valid = report({ id: "REVIEW-PASS", isolation: "subagent", blockLevel: "pass", semantics: "none" });
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-12-00-packages-forge.md": valid,
      "docs/reviews/code/packages-forge/review-2026-02-30-12-00-packages-forge.md": valid,
    });
    expect(res.errors[0]!.message).toContain("unparseable or malformed report");
  });

  it("fails closed when committed review evidence violates the canonical filename grammar", async () => {
    const valid = report({ id: "REVIEW-PASS", isolation: "subagent", blockLevel: "pass", semantics: "none" });
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-12-00-packages-forge.md": valid,
      "docs/reviews/code/packages-forge/review-backup.md": valid,
    });
    expect(res.errors[0]!.message).toContain("unparseable or malformed report");
  });

  it("refuses when reviewsDir is not bound", async () => {
    const res = await gate({}, null);
    expect(res.errors[0]!.message).toContain("no reviewsDir binding");
  });

  it("passes for a newest subagent pass verdict with contractSemantics none", async () => {
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-1",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
      }),
    });
    expect(res.errors).toEqual([]);
  });

  it("refuses inline self-review even when the verdict is pass", async () => {
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-1",
        isolation: "inline",
        blockLevel: "pass",
        semantics: "none",
      }),
    });
    expect(res.errors[0]!.message).toContain("isolation=inline");
  });

  it("refuses isolated-inline without an approved platform fallback reason", async () => {
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-1",
        isolation: "isolated-inline",
        blockLevel: "pass",
        semantics: "none",
      }),
    });
    expect(res.errors[0]!.message).toContain("isolationFallback=missing");
  });

  it("passes isolated-inline only with a platform/policy fallback reason", async () => {
    const receipt = receiptYaml("binary-missing");
    const res = await gate({
      "docs/reviews/dispatch/test.yaml": receipt,
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": bindReceipt(report({
        id: "REVIEW-1",
        isolation: "isolated-inline",
        fallback: "no-subagent-primitive",
        blockLevel: "pass",
        semantics: "none",
      }), receipt),
    });
    expect(res.errors).toEqual([]);
  });




  it("rejects a bound dispatch receipt that is not schema-valid", async () => {
    const receipt = "schema: forge/review-dispatch@1\nbackend: opencode\noutcome: binary-missing\n";
    const res = await gate({
      "docs/reviews/dispatch/test.yaml": receipt,
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": bindReceipt(report({
        id: "REVIEW-1",
        isolation: "isolated-inline",
        fallback: "no-subagent-primitive",
        blockLevel: "pass",
        semantics: "none",
      }), receipt),
    });
    expect(res.errors[0]!.message).toContain("not a schema-valid");
  });

  it("rejects an OpenCode subagent report without a bound success receipt", async () => {
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-OC",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
        model: "opencode-go/gpt-6-luna",
      }),
    });
    expect(res.errors[0]!.message).toContain("OpenCode subagent review lacks a bound dispatch receipt");
  });

  it("passes an OpenCode subagent report with a matching success receipt", async () => {
    const receipt = receiptYaml("success", "opencode-go/gpt-6-luna");
    const res = await gate({
      "docs/reviews/dispatch/test.yaml": receipt,
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": bindReceipt(report({
        id: "REVIEW-OC",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
        model: "opencode-go/gpt-6-luna",
      }), receipt),
    });
    expect(res.errors).toEqual([]);
  });

  it("rejects an OpenCode subagent report whose receipt execution failed", async () => {
    const receipt = receiptYaml("execution-failed", "opencode-go/gpt-6-luna");
    const res = await gate({
      "docs/reviews/dispatch/test.yaml": receipt,
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": bindReceipt(report({
        id: "REVIEW-OC",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
        model: "opencode-go/gpt-6-luna",
      }), receipt),
    });
    expect(res.errors[0]!.message).toContain("not success");
  });




  it("rejects OpenCode backend evidence contradicted by isolated-inline isolation", async () => {
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-CONTRADICTION",
        isolation: "isolated-inline",
        fallback: "policy-forbids-dispatch",
        blockLevel: "pass",
        semantics: "none",
        model: "opencode-go/gpt-6-luna",
        backend: "opencode",
      }),
    });
    expect(res.errors[0]!.message).toContain("inconsistent with non-subagent isolation");
  });


  it("rejects a platform-native backend contradicted by an OpenCode model", async () => {
    const receipt = receiptYaml("success", "opencode-go/gpt-6-luna");
    const res = await gate({
      "docs/reviews/dispatch/test.yaml": receipt,
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": bindReceipt(report({
        id: "REVIEW-BACKEND-MODEL-CONTRADICTION",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
        model: "opencode-go/gpt-6-luna",
        backend: "platform-native",
      }), receipt),
    });
    expect(res.errors[0]!.message).toContain("platform-native backend contradicts OpenCode model");
  });

  it("fails closed when reviewer.backend is present but not a string", async () => {
    const text = report({
      id: "REVIEW-BAD-BACKEND",
      isolation: "subagent",
      blockLevel: "pass",
      semantics: "none",
      model: "platform-native-model",
    }).replace("  model: platform-native-model", "  model: platform-native-model\n  backend: 42");
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": text,
    });
    expect(res.errors[0]!.message).toContain("malformed");
  });


  it("accepts the schema shape of a timeout receipt that observed a zero termination exit", async () => {
    const receipt = receiptYaml("timeout", "opencode-go/gpt-6-luna").replace("exitCode: null", "exitCode: 0");
    const res = await gate({
      "docs/reviews/dispatch/test.yaml": receipt,
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": bindReceipt(report({
        id: "REVIEW-TIMEOUT-ZERO",
        isolation: "isolated-inline",
        fallback: "no-subagent-primitive",
        blockLevel: "pass",
        semantics: "none",
      }), receipt),
    });
    expect(res.errors[0]?.message ?? "").not.toContain("invalid forge/review-dispatch@1");
  });

  it("passes a platform-native subagent report without backend or receipt", async () => {
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-NATIVE",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
        model: "platform-native-model",
      }),
    });
    expect(res.errors).toEqual([]);
  });

  it("rejects an explicitly OpenCode-backed custom-model report without a receipt", async () => {
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-OC-CUSTOM",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
        model: "openai/gpt-5",
        backend: "opencode",
      }),
    });
    expect(res.errors[0]!.message).toContain("OpenCode subagent review lacks a bound dispatch receipt");
  });

  it("passes an explicitly OpenCode-backed custom-model report with a success receipt", async () => {
    const receipt = receiptYaml("success", "openai/gpt-5");
    const res = await gate({
      "docs/reviews/dispatch/test.yaml": receipt,
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": bindReceipt(report({
        id: "REVIEW-OC-CUSTOM",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
        model: "openai/gpt-5",
        backend: "opencode",
      }), receipt),
    });
    expect(res.errors).toEqual([]);
  });



  it("rejects a dispatch receipt outside the canonical review evidence surface", async () => {
    const receipt = receiptYaml("success", "opencode-go/gpt-6-luna");
    const res = await gate({
      "docs/custom-receipt.yaml": receipt,
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": bindReceipt(report({
        id: "REVIEW-1",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
        model: "opencode-go/gpt-6-luna",
        backend: "opencode",
      }), receipt, "docs/custom-receipt.yaml"),
    });
    expect(res.errors[0]!.message).toContain("canonical review dispatch receipt");
  });

  it("rejects a success receipt when output capture evidence is null", async () => {
    const receipt = receiptYaml("success", "opencode-go/gpt-6-luna").replace(/stdoutSha256: '[0-9a-f]{64}'/, "stdoutSha256: null");
    const res = await gate({
      "docs/reviews/dispatch/test.yaml": receipt,
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": bindReceipt(report({
        id: "REVIEW-1",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
        model: "opencode-go/gpt-6-luna",
        backend: "opencode",
      }), receipt),
    });
    expect(res.errors[0]!.message).toContain("not a schema-valid");
  });

  it("rejects contradictory binary-missing receipt invariants", async () => {
    const receipt = receiptYaml("binary-missing").replace("binary: null", "binary: /tmp/opencode");
    const res = await gate({
      "docs/reviews/dispatch/test.yaml": receipt,
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": bindReceipt(report({
        id: "REVIEW-1",
        isolation: "isolated-inline",
        fallback: "no-subagent-primitive",
        blockLevel: "pass",
        semantics: "none",
      }), receipt),
    });
    expect(res.errors[0]!.message).toContain("not a schema-valid");
  });

  it("rejects no-subagent fallback when the bound receipt is not binary-missing", async () => {
    const receipt = receiptYaml("execution-failed");
    const res = await gate({
      "docs/reviews/dispatch/test.yaml": receipt,
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": bindReceipt(report({
        id: "REVIEW-1",
        isolation: "isolated-inline",
        fallback: "no-subagent-primitive",
        blockLevel: "pass",
        semantics: "none",
      }), receipt),
    });
    expect(res.errors[0]!.message).toContain("not binary-missing");
  });

  it("uses the newest timestamped report, so a later hard-block invalidates an older pass", async () => {
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-OLD",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
      }),
      "docs/reviews/code/packages-forge/review-2026-12-04-11-00-packages-forge.md": report({
        id: "REVIEW-NEW",
        isolation: "subagent",
        blockLevel: "hard-block",
        semantics: "none",
      }),
    });
    expect(res.errors[0]!.message).toContain("REVIEW-NEW");
    expect(res.errors[0]!.message).toContain("blockLevel=hard-block");
  });

  it("refuses a newer independent warning as non-final evidence even after an older hard-block", async () => {
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-OLD",
        isolation: "subagent",
        blockLevel: "hard-block",
        semantics: "none",
      }),
      "docs/reviews/code/packages-forge/review-2026-12-04-11-00-packages-forge.md": report({
        id: "REVIEW-NEW",
        isolation: "subagent",
        blockLevel: "warning",
        semantics: "none",
      }),
    });
    expect(res.errors[0]!.message).toContain("not a final independent verdict");
    expect(res.errors[0]!.message).toContain("blockLevel=warning");
  });

  it("refuses reviewed contract semantics without the inspected impact surfaces", async () => {
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-1",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "reviewed",
      }),
    });
    expect(res.errors[0]!.message).toContain("contract-semantics");
  });

  it("passes reviewed contract semantics with explicit impact surfaces", async () => {
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-1",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "reviewed",
        surfaces: ["packages/contracts/src/pulse.ts", "apps/dashboard/src/pulse/fixtures.test.ts"],
      }),
    });
    expect(res.errors).toEqual([]);
  });

  it("orders by report timestamp rather than module-folder lexical order", async () => {
    const res = await gate({
      "docs/reviews/code/aaa/review-2026-12-04-11-00-aaa.md": report({
        id: "REVIEW-NEW-BAD",
        isolation: "subagent",
        blockLevel: "hard-block",
        semantics: "none",
      }),
      "docs/reviews/code/zzz/review-2026-12-04-12-00-zzz.md": report({
        id: "REVIEW-NEWER-GOOD",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
      }),
    });
    expect(res.errors).toEqual([]);
  });

  it("fails closed when committed evidence bound to the RFC is malformed", async () => {
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-GOOD",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
      }),
      "docs/reviews/code/packages-forge/review-2026-12-04-11-00-packages-forge.md": `---\nrfcId: ${RFC_ID}\nreviewer: [broken\n---\n`,
    });
    expect(res.errors[0]!.message).toContain("unparseable");
  });

  it("binds a batch review through rfcIds", async () => {
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-BATCH",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
        rfcIds: [RFC_ID],
      }),
    });
    expect(res.errors).toEqual([]);
  });


  it("refuses a positive review when implementation-surface files changed after candidateSha", async () => {
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "none",
          }),
        },
        "packages/forge/os/friction/types.ts\n",
      ),
    });
    expect(res.errors[0]!.message).toContain("implementation surface changed after reviewed candidate");
  });

  it("an RFC index regenerated consistently with the post-stamp tree does not invalidate freshness", async () => {
    const rfcPath = "docs/rfcs/rfc-9002-generated-proof.md";
    const indexPath = "docs/rfcs/index.yaml";
    const rfcAfter = `---
id: RFC-9002
title: Generated proof
status: implemented
kind: command
createdAt: 2026-12-01
implementedAt: 2026-12-05
closedAt: ""
---

# RFC
`;
    const index = `command: rfc.index.generate
generatedAt: 2026-12-05
count: 1
entries:
  - id: RFC-9002
    title: Generated proof
    status: implemented
    kind: command
    createdAt: 2026-12-01
    implementedAt: 2026-12-05
    closedAt: ""
    supersedes: []
    supersededBy: ""
    amends: []
    amendedBy: []
    related: []
    file: docs/rfcs/rfc-9002-generated-proof.md
`;
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "none",
          }),
          [rfcPath]: rfcAfter,
          [`HEAD:${indexPath}`]: index,
        },
        `M\0${indexPath}\0`,
      ),
    });
    expect(res.errors).toEqual([]);
  });

  it("generated index mutations after candidateSha invalidate freshness unless bit-for-bit unchanged", async () => {
    const path = "docs/rfcs/index.yaml";
    const before = "command: rfc.index.generate\ncount: 1\nentries:\n  - id: RFC-9002\n";
    const after = "command: rfc.index.generate\ncount: 2\nentries:\n  - id: RFC-9002\n  - id: RFC-9003\n";
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "none",
          }),
          [`0123456789abcdef0123456789abcdef01234567:${path}`]: before,
          [`HEAD:${path}`]: after,
        },
        `${path}\n`,
      ),
    });
    expect(res.errors[0]!.message).toContain("implementation surface changed");
  });

  it("schema-invalid bytes at a generated index path still invalidate freshness", async () => {
    const path = "docs/rfcs/index.yaml";
    const valid = "command: rfc.index.generate\ncount: 1\nentries:\n  - id: RFC-9002\n";
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "none",
          }),
          [`0123456789abcdef0123456789abcdef01234567:${path}`]: valid,
          [`HEAD:${path}`]: "handWritten: true\n",
        },
        `${path}\n`,
      ),
    });
    expect(res.errors[0]!.message).toContain("implementation surface changed after reviewed candidate");
  });

  it("an owner-witnessed verification envelope mutation does not invalidate freshness", async () => {
    const rfcPath = "docs/rfcs/rfc-9002-generated-proof.md";
    const envelopePath = "docs/rfcs/verification/rfc-9002.generated.yaml";
    const rfcAfter = `---
id: RFC-9002
title: Generated proof
status: implemented
implementedAt: 2026-12-05
acceptance:
  - probe: file-exists
    path: src/index.ts
    criterion: AC-1
---

# RFC
`;
    const probes = [{ probe: "file-exists" as const, path: "src/index.ts", criterion: "AC-1" }];
    const envelope = [
      "generatedMarker: GENERATED. Do not change this line unless the file contains project specific changes.",
      "doNotEdit: DO NOT EDIT THIS FILE. Changes are overwritten on the next build.",
      "ownerCommand: rfc.verification.emit",
      "rfcId: RFC-9002",
      `rfcFileHash: ${byteHashHex(rfcAfter)}`,
      `acceptanceHash: ${byteHashHex(normalizeProbes(probes))}`,
      "probes:",
      "  - ok: true",
      "overall: pass",
      "",
    ].join("\n");
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "none",
          }),
          [rfcPath]: rfcAfter,
          [`HEAD:${envelopePath}`]: envelope,
        },
        `M\0${envelopePath}\0`,
      ),
      provenGeneratedPaths: new Set([envelopePath]),
    });
    expect(res.errors).toEqual([]);
  });

  it("a matching-hash verification envelope with empty probes still invalidates freshness without owner provenance", async () => {
    const rfcPath = "docs/rfcs/rfc-9002-generated-proof.md";
    const envelopePath = "docs/rfcs/verification/rfc-9002.generated.yaml";
    const rfcAfter = `---
id: RFC-9002
status: implemented
acceptance: []
---

# RFC
`;
    const envelope = [
      "generatedMarker: GENERATED. Do not change this line unless the file contains project specific changes.",
      "doNotEdit: DO NOT EDIT THIS FILE. Changes are overwritten on the next build.",
      "ownerCommand: rfc.verification.emit",
      "rfcId: RFC-9002",
      `rfcFileHash: ${byteHashHex(rfcAfter)}`,
      `acceptanceHash: ${byteHashHex(normalizeProbes([]))}`,
      "probes: []",
      "overall: pass",
      "",
    ].join("\n");
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "none",
          }),
          [rfcPath]: rfcAfter,
          [`HEAD:${envelopePath}`]: envelope,
        },
        `M\0${envelopePath}\0`,
      ),
    });
    expect(res.errors[0]!.message).toContain("implementation surface changed");
  });

  it("a newer unbound modern review is explicitly out of scope for this RFC binding", async () => {
    const boundPath = "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md";
    const unboundPath = "docs/reviews/code/packages-forge/review-2026-12-04-11-00-packages-forge.md";
    const unbound = report({
      id: "REVIEW-UNBOUND",
      isolation: "subagent",
      blockLevel: "pass",
      semantics: "none",
    }).replace(`rfcId: ${RFC_ID}\n`, "");
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit({
        [boundPath]: report({
          id: "REVIEW-BOUND",
          isolation: "subagent",
          blockLevel: "pass",
          semantics: "none",
        }),
        [unboundPath]: unbound,
      }),
    });
    expect(res.errors).toEqual([]);
  });

  it("review-only evidence commits after candidateSha do not invalidate freshness", async () => {
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "none",
          }),
        },
        "A\0docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md\0",
      ),
    });
    expect(res.errors).toEqual([]);
  });

  it("treats additive evidence in a configured reviewsDir as process metadata", async () => {
    const customRoot = "docs/custom-reviews";
    const reviewPath = `${customRoot}/code/packages-forge/review-2026-12-04-10-00-packages-forge.md`;
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: customRoot,
      git: fakeGit(
        {
          [reviewPath]: report({
            id: "REVIEW-CUSTOM-ROOT",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "none",
          }),
        },
        `A\0${reviewPath}\0`,
      ),
    });
    expect(res.errors).toEqual([]);
  });

  it("mutation of configured reviewsDir evidence invalidates freshness", async () => {
    const customRoot = "docs/custom-reviews";
    const reviewPath = `${customRoot}/code/packages-forge/review-2026-12-04-10-00-packages-forge.md`;
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: customRoot,
      git: fakeGit(
        {
          [reviewPath]: report({
            id: "REVIEW-CUSTOM-ROOT",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "none",
          }),
        },
        `M\0${reviewPath}\0`,
      ),
    });
    expect(res.errors[0]!.message).toContain("implementation surface changed");
  });

  it("post-review RFC contract edits invalidate freshness even though docs-only authoring is not implementation", async () => {
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "reviewed",
            surfaces: ["docs/rfcs/rfc-9002-demo.md"],
          }),
        },
        "docs/rfcs/rfc-9002-demo.md\n",
      ),
    });
    expect(res.errors[0]!.message).toContain("implementation surface changed after reviewed candidate");
  });


  it("stamp certification metadata in the RFC does not invalidate freshness", async () => {
    const path = "docs/rfcs/rfc-9002-demo.md";
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "reviewed",
            surfaces: [path],
          }),
          [`0123456789abcdef0123456789abcdef01234567:${path}`]: `---\nstatus: accepted\nupdatedAt: 2026-12-04\nimplementedAt: \n---\n\n## Acceptance criteria\n\n- [ ] AC-1: same criterion\n`,
          [`HEAD:${path}`]: `---\nstatus: implemented\nupdatedAt: 2026-12-05\nimplementedAt: 2026-12-05\n---\n\n## Acceptance criteria\n\n- [x] AC-1: same criterion\n`,
        },
        `${path}\n`,
        {},
      ),
    });
    expect(res.errors).toEqual([]);
  });

  it("semantic RFC edits still invalidate freshness even when checkboxes were stamped", async () => {
    const path = "docs/rfcs/rfc-9002-demo.md";
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "reviewed",
            surfaces: [path],
          }),
          [`0123456789abcdef0123456789abcdef01234567:${path}`]: `---\nstatus: accepted\nupdatedAt: 2026-12-04\nimplementedAt: \n---\n\n## Acceptance criteria\n\n- [ ] AC-1: same criterion\n`,
          [`HEAD:${path}`]: `---\nstatus: implemented\nupdatedAt: 2026-12-05\nimplementedAt: 2026-12-05\n---\n\n## Acceptance criteria\n\n- [x] AC-1: changed semantic requirement\n`,
        },
        `${path}\n`,
        {},
      ),
    });
    expect(res.errors[0]!.message).toContain("implementation surface changed after reviewed candidate");
  });

  it("refuses a warning report as non-final before downstream verdict-consistency inspection", async () => {
    const warningApproved = report({
      id: "REVIEW-1",
      isolation: "subagent",
      blockLevel: "warning",
      semantics: "none",
    }).replace("verdict: needs-revision", "verdict: approved");
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": warningApproved,
    });
    expect(res.errors[0]!.message).toContain("not a final independent verdict");
  });

  it("refuses a report that reviewed zero files", async () => {
    const emptyFiles = report({
      id: "REVIEW-1",
      isolation: "subagent",
      blockLevel: "pass",
      semantics: "none",
    }).replace("filesReviewed:\n  - packages/forge/os/rfc/review-evidence-gate.ts", "filesReviewed: []");
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": emptyFiles,
    });
    expect(res.errors[0]!.message).toContain("filesReviewed");
  });

  it("uses commit order before path order for same-minute reviews", async () => {
    const res = await gate({
      "docs/reviews/code/zzz/review-2026-12-04-10-00-zzz.md": report({
        id: "REVIEW-OLDER-PASS",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
      }),
      "docs/reviews/code/aaa/review-2026-12-04-10-00-aaa.md": report({
        id: "REVIEW-NEWER-BLOCK",
        isolation: "subagent",
        blockLevel: "hard-block",
        semantics: "none",
      }),
    });
    expect(res.errors[0]!.message).toContain("REVIEW-NEWER-BLOCK");
  });

  it("fails closed when the reviewed candidate is not stamp ancestry", async () => {
    const files = {
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-1",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
      }),
    };
    const base = fakeGit(files);
    const git: OriginGit = {
      ...base,
      runExit: async () => ({ code: 1, stdout: "" }),
    };
    const res = await evaluateIndependentReviewGate({ rfcId: RFC_ID, git, reviewsDir: REVIEWS_DIR });
    expect(res.errors[0]!.message).toContain("cannot verify");
  });

  it("certification mutations in an unrelated RFC still invalidate freshness", async () => {
    const path = "docs/rfcs/rfc-9003-other.md";
    const before = `---\nstatus: accepted\nupdatedAt: 2026-12-04\nimplementedAt: \n---\n\n## Acceptance criteria\n\n- [ ] AC-1: same criterion\n`;
    const after = `---\nstatus: implemented\nupdatedAt: 2026-12-05\nimplementedAt: 2026-12-05\n---\n\n## Acceptance criteria\n\n- [x] AC-1: same criterion\n`;
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "none",
          }),
          [`0123456789abcdef0123456789abcdef01234567:${path}`]: before,
          [`HEAD:${path}`]: after,
        },
        `${path}\n`,
      ),
    });
    expect(res.errors[0]!.message).toContain("implementation surface changed");
  });

  it("a pure archive relocation of the reviewed RFC does not invalidate freshness", async () => {
    const beforePath = "docs/rfcs/rfc-9002-demo.md";
    const afterPath = "docs/rfcs/archive/implemented/rfc-9002-demo.md";
    const content = `---\nstatus: implemented\nupdatedAt: 2026-12-05\nimplementedAt: 2026-12-05\n---\n\n## Acceptance criteria\n\n- [x] AC-1: same criterion\n`;
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "none",
          }),
          [`0123456789abcdef0123456789abcdef01234567:${beforePath}`]: content,
          [`HEAD:${afterPath}`]: content,
        },
        `D\0${beforePath}\0A\0${afterPath}\0`,
      ),
    });
    expect(res.errors).toEqual([]);
  });

  it("a combined stamp and implemented-archive move does not invalidate freshness", async () => {
    const beforePath = "docs/rfcs/rfc-9002-demo.md";
    const afterPath = "docs/rfcs/archive/implemented/rfc-9002-demo.md";
    const before = `---\nstatus: accepted\nupdatedAt: 2026-12-04\nimplementedAt: \n---\n\n## Acceptance criteria\n\n- [ ] AC-1: same criterion\n`;
    const after = `---\nstatus: implemented\nupdatedAt: 2026-12-05\nimplementedAt: 2026-12-05\n---\n\n## Acceptance criteria\n\n- [x] AC-1: same criterion\n`;
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "none",
          }),
          [`0123456789abcdef0123456789abcdef01234567:${beforePath}`]: before,
          [`HEAD:${afterPath}`]: after,
        },
        `D\0${beforePath}\0A\0${afterPath}\0`,
      ),
    });
    expect(res.errors).toEqual([]);
  });

  it("an archive relocation carrying semantic edits still invalidates freshness", async () => {
    const beforePath = "docs/rfcs/rfc-9002-demo.md";
    const afterPath = "docs/rfcs/archive/implemented/rfc-9002-demo.md";
    const before = `---\nstatus: implemented\nupdatedAt: 2026-12-05\nimplementedAt: 2026-12-05\n---\n\n## Acceptance criteria\n\n- [x] AC-1: same criterion\n`;
    const after = before.replace("same criterion", "changed semantic requirement");
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        {
          "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
            id: "REVIEW-1",
            isolation: "subagent",
            blockLevel: "pass",
            semantics: "none",
          }),
          [`0123456789abcdef0123456789abcdef01234567:${beforePath}`]: before,
          [`HEAD:${afterPath}`]: after,
        },
        `D\0${beforePath}\0A\0${afterPath}\0`,
      ),
    });
    expect(res.errors[0]!.message).toContain("implementation surface changed");
  });

  it("unknown generated files remain implementation surface while exact generated artifacts have a provenance floor", () => {
    expect(implementationSurface("docs/rfcs/decision-log.generated.yaml")).toBe(false);
    expect(implementationSurface("docs/rfcs/index.yaml")).toBe(false);
    expect(implementationSurface("docs/custom/semantic.generated.yaml")).toBe(true);
    expect(provenGeneratedEvidenceBlob(
      "docs/rfcs/index.yaml",
      "command: rfc.index.generate\ncount: 1\nentries:\n  - id: RFC-9002\n",
    )).toBe(true);
    expect(provenGeneratedEvidenceBlob("docs/rfcs/index.yaml", "handWritten: true\n")).toBe(false);
  });

  it("fails closed when a mixed rfcIds array carries a non-RFC binding", async () => {
    const malformed = report({
      id: "REVIEW-MIXED-BINDING",
      isolation: "subagent",
      blockLevel: "pass",
      semantics: "none",
    }).replace(`rfcId: ${RFC_ID}`, `rfcIds:
  - ${RFC_ID}
  - not-an-rfc`);
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-11-00-packages-forge.md": malformed,
    });
    expect(res.errors[0]!.message).toContain("unparseable or malformed report");
  });

  it("in-place modification of review evidence invalidates freshness", async () => {
    const reviewPath = "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md";
    const res = await evaluateIndependentReviewGate({
      rfcId: RFC_ID,
      reviewsDir: REVIEWS_DIR,
      git: fakeGit(
        { [reviewPath]: report({ id: "REVIEW-1", isolation: "subagent", blockLevel: "pass", semantics: "none" }) },
        `M\x00${reviewPath}\x00`,
      ),
    });
    expect(res.errors[0]!.message).toContain("implementation surface changed");
  });

  it("fails closed when rfcIds is a blank array rather than a binding", async () => {
    const blankBinding = report({
      id: "REVIEW-BLANK-BINDING",
      isolation: "subagent",
      blockLevel: "hard-block",
      semantics: "none",
    }).replace(`rfcId: ${RFC_ID}`, "rfcIds:\n  - \"\"");
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-11-00-packages-forge.md": blankBinding,
    });
    expect(res.errors[0]!.message).toContain("unparseable or malformed report");
  });

  it("fails closed when a newer negative review pads its RFC binding with whitespace", async () => {
    const malformedNewer = report({
      id: "REVIEW-NEWER-PADDED-BINDING",
      isolation: "subagent",
      blockLevel: "hard-block",
      semantics: "none",
    }).replace(`rfcId: ${RFC_ID}`, `rfcId: " ${RFC_ID} "`);
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-OLDER-PASS",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
      }),
      "docs/reviews/code/packages-forge/review-2026-12-04-11-00-packages-forge.md": malformedNewer,
    });
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.message).toContain("unparseable or malformed report");
  });

  it("fails closed when a newer negative review has a malformed typed RFC binding", async () => {
    // Construct the adversarial shape directly: the report intends binding
    // through rfcIds, but supplies a scalar rather than the contracted array.
    const malformedNewer = report({
      id: "REVIEW-NEWER-BLOCK",
      isolation: "subagent",
      blockLevel: "hard-block",
      semantics: "none",
    }).replace(`rfcId: ${RFC_ID}`, "rfcIds: RFC-9002");
    const res = await gate({
      "docs/reviews/code/packages-forge/review-2026-12-04-10-00-packages-forge.md": report({
        id: "REVIEW-OLDER-PASS",
        isolation: "subagent",
        blockLevel: "pass",
        semantics: "none",
      }),
      "docs/reviews/code/packages-forge/review-2026-12-04-11-00-packages-forge.md": malformedNewer,
    });
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]!.message).toContain("unparseable or malformed report");
  });



  it("refuses a v2 pass review whose deferred observation lacks exact capture evidence", async () => {
    const reviewPath = "docs/reviews/code/packages-forge/review-2026-12-04-12-00-packages-forge.md";
    const res = await gate({ [reviewPath]: deferredPassReport("REVIEW-CAPTURE-TEST") });
    expect(res.errors[0]!.message).toContain("persisted v2 review evidence is not capture-complete");
    expect(res.errors[0]!.message).toContain("finding-deferred-debt");
  });

  it("accepts exact capture evidence for a deferred observation in the closing review", async () => {
    const reviewPath = "docs/reviews/code/packages-forge/review-2026-12-04-12-00-packages-forge.md";
    const review = deferredPassReport("REVIEW-CAPTURE-TEST");
    const capture = captureEventFor(reviewPath, review);
    const res = await gate({ [reviewPath]: review, [capture.path]: capture.content });
    expect(res.errors).toEqual([]);
  });

  it("requires capture evidence for intermediate v2 reports as well as the latest review", async () => {
    const olderPath = "docs/reviews/code/packages-forge/review-2026-12-04-11-00-packages-forge.md";
    const newerPath = "docs/reviews/code/packages-forge/review-2026-12-04-12-00-packages-forge.md";
    const older = deferredPassReport("REVIEW-OLDER-CAPTURE", "finding-older-debt");
    const newer = deferredPassReport("REVIEW-CAPTURE-TEST", "finding-newer-debt");
    const newerCapture = captureEventFor(newerPath, newer, "finding-newer-debt");
    const res = await gate({ [olderPath]: older, [newerPath]: newer, [newerCapture.path]: newerCapture.content });
    expect(res.errors[0]!.message).toContain("REVIEW-OLDER-CAPTURE");
    expect(res.errors[0]!.message).toContain("finding-older-debt");
  });
});
