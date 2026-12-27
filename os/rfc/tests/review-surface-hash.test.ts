/*
<MODULE_CONTRACT>
<purpose>RFC-0107 AC-1/AC-2: the implementation-surface content hash is
topology-invariant, content-sensitive, exemption-aware, and certification-projection
exact.</purpose>
<non-goals><item>Gate-level freshness verdicts — implement-stamp-content-freshness.posix.test.ts owns those.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0107: primitive probes</item>
</CHANGE_SUMMARY>
*/

import { afterEach, describe, expect, it } from "vitest";

import {
  implementationSurfaceHash,
  implementationSurfaceHashDiff,
  rfcDocumentPath,
} from "../implementation-surface-hash.ts";
import { createOriginGit } from "../verification-origin.ts";
import { commit, makeRepo, type FixtureRepo } from "./terminal-fixtures.ts";

let fixture: FixtureRepo | undefined;
afterEach(() => {
  fixture?.cleanup();
  fixture = undefined;
});

const RFC_ACCEPTED = `---
id: RFC-0042
title: "Fixture contract"
status: accepted
implementedAt:
updatedAt: 2026-12-01
---
## Acceptance criteria

- [ ] AC-1: THE thing SHALL work
`;

const RFC_IMPLEMENTED = `---
id: RFC-0042
title: "Fixture contract"
status: implemented
implementedAt: 2026-12-27
updatedAt: 2026-12-27
---
## Acceptance criteria

- [x] AC-1: THE thing SHALL work
`;

function baseFiles(): Record<string, string> {
  return {
    "src/alpha.ts": "export const a = 1;\n",
    "docs/rfcs/rfc-0042-fixture-contract.md": RFC_ACCEPTED,
  };
}

describe("RFC-0107 AC-1: topology-invariant, content-sensitive hashing", () => {
  it("identical implementation content across different commit topology hashes equal", async () => {
    fixture = makeRepo(baseFiles());
    const first = commit(fixture.repo, "feat: work\n", { "src/beta.ts": "export const b = 2;\n" });
    const hashBefore = await implementationSurfaceHash(createOriginGit(fixture.repo), "HEAD");
    // bookkeeping-only commits on process surfaces: review evidence, frictions, sessions
    commit(fixture.repo, "docs: process\n", {
      "docs/reviews/code/alpha/review-2026-12-27-05-00-alpha.md": "report\n",
      "docs/frictions/F-0001.yaml": "id: F-0001\n",
      "docs/sessions/s1.yaml": "s\n",
    });
    const hashAfterProcess = await implementationSurfaceHash(createOriginGit(fixture.repo), "HEAD");
    expect(hashAfterProcess).toBe(hashBefore);
    // generated artifacts are outside the implementation surface
    commit(fixture.repo, "chore: regen\n", { "docs/rfcs/index.yaml": "entries: []\n" });
    expect(await implementationSurfaceHash(createOriginGit(fixture.repo), "HEAD")).toBe(hashBefore);
    expect(first).not.toBe("");
  });

  it("content change, addition and deletion of implementation files each flip the hash", async () => {
    fixture = makeRepo(baseFiles());
    const git = createOriginGit(fixture.repo);
    const h0 = await implementationSurfaceHash(git, "HEAD");
    commit(fixture.repo, "feat: edit\n", { "src/alpha.ts": "export const a = 2;\n" });
    const hEdit = await implementationSurfaceHash(git, "HEAD");
    expect(hEdit).not.toBe(h0);
    commit(fixture.repo, "feat: add\n", { "src/gamma.ts": "x\n" });
    const hAdd = await implementationSurfaceHash(git, "HEAD");
    expect(hAdd).not.toBe(hEdit);
    commit(fixture.repo, "feat: delete\n", { "src/gamma.ts": null });
    const hDel = await implementationSurfaceHash(git, "HEAD");
    expect(hDel).not.toBe(hAdd);
    // deletion of the addition returns the surface to the edited state exactly
    expect(hDel).toBe(hEdit);
  });

  it("unverifiable trees resolve null, never an empty-success hash", async () => {
    fixture = makeRepo(baseFiles());
    const git = createOriginGit(fixture.repo);
    expect(await implementationSurfaceHash(git, "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef")).toBe(null);
  });

  it("hash-diff names exactly the divergent paths across unrelated topologies", async () => {
    fixture = makeRepo(baseFiles());
    const git = createOriginGit(fixture.repo);
    const before = commit(fixture.repo, "feat: one\n", { "src/one.ts": "1\n" });
    commit(fixture.repo, "feat: two\n", { "src/two.ts": "2\n", "src/alpha.ts": "export const a = 9;\n" });
    const diff = await implementationSurfaceHashDiff(git, before, "HEAD");
    expect(diff).not.toBe(null);
    expect(diff!.hashA).not.toBe(diff!.hashB);
    expect(diff!.divergentPaths).toEqual(["src/alpha.ts", "src/two.ts"]);
    const same = await implementationSurfaceHashDiff(git, "HEAD", "HEAD");
    expect(same!.divergentPaths).toEqual([]);
    expect(same!.hashA).toBe(same!.hashB);
  });
});

describe("RFC-0107 AC-2: certification projection exactness", () => {
  it("stamp-ceremony mutations of every RFC file leave the hash invariant", async () => {
    fixture = makeRepo(baseFiles());
    const git = createOriginGit(fixture.repo);
    const h0 = await implementationSurfaceHash(git, "HEAD");
    commit(fixture.repo, "rfc: stamp\n", { "docs/rfcs/rfc-0042-fixture-contract.md": RFC_IMPLEMENTED });
    expect(await implementationSurfaceHash(git, "HEAD")).toBe(h0);
  });

  it("a contract-content edit of the same RFC file flips the hash", async () => {
    fixture = makeRepo(baseFiles());
    const git = createOriginGit(fixture.repo);
    const h0 = await implementationSurfaceHash(git, "HEAD");
    const edited = RFC_IMPLEMENTED.replace("THE thing SHALL work", "THE thing SHALL work differently");
    commit(fixture.repo, "rfc: semantic edit\n", { "docs/rfcs/rfc-0042-fixture-contract.md": edited });
    expect(await implementationSurfaceHash(git, "HEAD")).not.toBe(h0);
  });

  it("archived RFC paths project identically", async () => {
    fixture = makeRepo(baseFiles());
    const git = createOriginGit(fixture.repo);
    commit(fixture.repo, "rfc: archive\n", {
      "docs/rfcs/rfc-0042-fixture-contract.md": null,
      "docs/rfcs/archive/implemented/rfc-0042-fixture-contract.md": RFC_IMPLEMENTED,
    });
    const hArchived = await implementationSurfaceHash(git, "HEAD");
    expect(hArchived).not.toBe(null);
    expect(rfcDocumentPath("docs/rfcs/archive/implemented/rfc-0042-fixture-contract.md")).toBe(true);
    expect(rfcDocumentPath("docs/rfcs/index.yaml")).toBe(false);
    // flipping certification metadata inside the archive is likewise invisible
    const h0 = hArchived;
    commit(fixture.repo, "rfc: archive metadata touch\n", {
      "docs/rfcs/archive/implemented/rfc-0042-fixture-contract.md": RFC_IMPLEMENTED.replace("updatedAt: 2026-12-27", "updatedAt: 2026-12-28"),
    });
    expect(await implementationSurfaceHash(git, "HEAD")).toBe(h0);
  });
});
