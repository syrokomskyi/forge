/*
<MODULE_CONTRACT>
<purpose>RFC-0089 AC-1..AC-4: correctness.gate admits an RFC absent at the
integration base for CORR-03 resolution only through its accepted HEAD status,
the base rfcsDir binding and a closable independent review over base..HEAD;
base RFCs keep base-only resolution and an unreadable review surface refuses.</purpose>
<non-goals>
  <item>The same-branch stamp-and-integrate flow is covered by same-branch-promotes.posix.test.ts.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0089: AC-1..AC-4 probes</item>
</CHANGE_SUMMARY>
*/

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { setVerifierGitBinForTests } from "../../../src/utils/verifier-git.ts";
import { runCorrectnessGate } from "./run.ts";
import { branchRfc, makeGateFixture, manifestWith, RFC_ENTRY, REVIEW_PATH, reviewReport, type GateFixture } from "./tests/gate-fixture.ts";

const fixtures: GateFixture[] = [];
afterEach(() => fixtures.splice(0).forEach((f) => f.cleanup()));

const fx = () => {
  const f = makeGateFixture({ mode: "enforce" });
  fixtures.push(f);
  return f;
};

const gate = async (f: GateFixture, base = f.base) => {
  const out = await runCorrectnessGate(f.root, { base, bundleDir: `${f.root}/.bundles` });
  if (!out.ok) throw new Error(out.usageError);
  return out.result;
};

const corr03 = (r: Awaited<ReturnType<typeof gate>>) =>
  r.violations.filter((v) => v.rule === "CORR-GATE-01" && v.message.includes("CORR-03")).map((v) => v.message);

/** Branch adds RFC-0005 (status), a manifest entry naming it, and optionally a review of that candidate. */
function branchAdding(f: GateFixture, status: string, opts: { review?: boolean; rfcPath?: string } = {}): string {
  f.write(opts.rfcPath ?? "docs/rfcs/rfc-0005-branch.md", branchRfc("RFC-0005", status));
  f.write("docs/correctness.yaml", manifestWith(RFC_ENTRY("RFC-0005/AC-1")));
  const candidate = f.commit("implement: RFC-0005 promotes AC-1\n\nX-RFC: RFC-0005");
  if (opts.review !== false) {
    f.write(REVIEW_PATH, reviewReport("RFC-0005", candidate));
    f.commit("docs: independent review of RFC-0005");
  }
  return candidate;
}

describe("RFC-0089 AC-1: a reviewed branch-added RFC resolves at HEAD", () => {
  it("lists the RFC under admittedBranchRfcs with resolvedAt head-reviewed and passes CORR-03", async () => {
    const f = fx();
    branchAdding(f, "accepted");
    const r = await gate(f);
    expect(corr03(r)).toEqual([]);
    expect(r.admittedBranchRfcs).toEqual([{ rfcId: "RFC-0005", resolvedAt: "head-reviewed", review: REVIEW_PATH, refs: 1 }]);
    expect(r.status).toBe("pass");
  }, 60_000);

  it("an implemented branch-added RFC is admitted too", async () => {
    const f = fx();
    branchAdding(f, "implemented");
    const r = await gate(f);
    expect(r.admittedBranchRfcs?.map((a) => a.rfcId)).toEqual(["RFC-0005"]);
  }, 60_000);
});

describe("RFC-0089 AC-2: admission conditions are named on refusal", () => {
  it("no closable independent review", async () => {
    const f = fx();
    branchAdding(f, "accepted", { review: false });
    const r = await gate(f);
    expect(corr03(r).some((m) => m.includes("no closable independent review names it (FLOW-INT-21:"))).toBe(true);
    expect(r.admittedBranchRfcs).toBeUndefined();
    expect(r.status).toBe("fail");
  }, 60_000);

  it("draft at HEAD", async () => {
    const f = fx();
    branchAdding(f, "draft");
    const r = await gate(f);
    expect(corr03(r).some((m) => m.includes("not accepted at HEAD"))).toBe(true);
    expect(r.status).toBe("fail");
  }, 60_000);

  it("outside the base rfcsDir binding", async () => {
    const f = fx();
    branchAdding(f, "accepted", { rfcPath: "planted-rfcs/rfc-0005-branch.md" });
    const r = await gate(f);
    expect(corr03(r).some((m) => m.includes("outside the base rfcsDir"))).toBe(true);
    expect(r.status).toBe("fail");
  }, 60_000);
});

describe("RFC-0089 AC-3: a base RFC never re-resolves at HEAD", () => {
  it("a criterion added at HEAD to a base RFC fails CORR-03 even with a review", async () => {
    const f = fx();
    f.write("docs/rfcs/rfc-0005-base.md", branchRfc("RFC-0005", "accepted", ["AC-1"]));
    const base = f.commit("base: RFC-0005 with AC-1");
    f.write("docs/rfcs/rfc-0005-base.md", branchRfc("RFC-0005", "accepted", ["AC-1", "AC-2"]));
    f.write("docs/correctness.yaml", manifestWith(RFC_ENTRY("RFC-0005/AC-2")));
    const candidate = f.commit("implement: add AC-2\n\nX-RFC: RFC-0005");
    f.write(REVIEW_PATH, reviewReport("RFC-0005", candidate));
    f.commit("docs: review");
    const r = await gate(f, base);
    expect(corr03(r).some((m) => m.includes("RFC-0005 declares no AC-2"))).toBe(true);
    expect(r.admittedBranchRfcs).toBeUndefined();
    expect(r.status).toBe("fail");
  }, 60_000);
});

/** Refuses exact argv prefixes with exit 121 on both git channels (verifier seam and PATH). */
function gitShim(matchers: string[][]) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "rfc0089-git-shim-"));
  const real =
    ["/usr/bin/git", "/bin/git"].find((p) => existsSync(p)) ??
    execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const shim = path.join(dir, "git");
  writeFileSync(
    shim,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
for (const m of ${JSON.stringify(matchers)}) {
  if (m.length <= args.length && m.every((a, i) => args[i] === a)) process.exit(121);
}
const r = require("node:child_process").spawnSync(${JSON.stringify(real)}, args, { stdio: "inherit" });
process.exit(r.status === null ? 1 : r.status);
`,
  );
  chmodSync(shim, 0o755);
  const prev = process.env.PATH ?? "";
  return {
    arm: () => {
      process.env.PATH = `${dir}:${prev}`;
      setVerifierGitBinForTests(shim);
    },
    disarm: () => {
      process.env.PATH = prev;
      setVerifierGitBinForTests(undefined);
    },
    dispose: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("RFC-0089 AC-4: an unreadable review surface refuses admission", () => {
  it("a failed review listing fails closed and the reference does not pass", async () => {
    const f = fx();
    branchAdding(f, "accepted");
    const shim = gitShim([["ls-tree", "-r", "--name-only", "HEAD", "--", "docs/reviews/code"]]);
    shim.arm();
    try {
      const r = await gate(f);
      expect(r.admittedBranchRfcs).toBeUndefined();
      expect(corr03(r).length).toBeGreaterThan(0);
      expect(r.status).toBe("fail");
    } finally {
      shim.disarm();
      shim.dispose();
    }
  }, 60_000);
});
