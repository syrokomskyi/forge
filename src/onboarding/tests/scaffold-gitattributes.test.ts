/*
<MODULE_CONTRACT>
<purpose>RFC-0073 AC-8: proves consumer scaffold/upgrade gitattributes reconciliation creates exact LF LF-pinning bytes, is idempotent, and preserves consumer additions.</purpose>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0073: initial scaffold gitattributes coverage.</item>
</CHANGE_SUMMARY>
*/

// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import {
  CANONICAL_GITATTRIBUTES,
  ensureRootGitattributesSync,
  reconcileGitattributesContent,
} from "../gitattributes.ts";
import { writeFileIfChanged } from "../../utils/fs-idempotent.ts";

const roots: string[] = [];
function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "forge-gitattributes-"));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("scaffold .gitattributes (RFC-0073 AC-8)", () => {
  test("creates the canonical root .gitattributes with exact LF bytes", () => {
    const root = tempRoot();
    const result = ensureRootGitattributesSync(root);
    expect(result.status).toBe("created");
    const bytes = readFileSync(path.join(root, ".gitattributes"));
    expect(bytes.toString("utf8")).toBe(CANONICAL_GITATTRIBUTES);
    expect(bytes.includes(0x0d)).toBe(false);
    expect(bytes.toString("utf8")).toContain("* text=auto eol=lf");
    expect(bytes.toString("utf8")).toContain("*.sh text eol=lf");
    expect(bytes.toString("utf8")).toContain("*.png binary");
  });

  test("is idempotent on the canonical file", () => {
    const root = tempRoot();
    expect(ensureRootGitattributesSync(root).status).toBe("created");
    expect(ensureRootGitattributesSync(root).status).toBe("unchanged");
    expect(readFileSync(path.join(root, ".gitattributes"), "utf8")).toBe(CANONICAL_GITATTRIBUTES);
  });

  test("preserves consumer additions, normalizes existing CRLF, and appends missing canonical pins", () => {
    const existing = "# consumer rules\r\n*.custom text eol=lf\r\n*.sh text eol=crlf\r\n";
    const reconciled = reconcileGitattributesContent(existing);
    expect(reconciled.changed).toBe(true);
    expect(reconciled.content).toContain("# consumer rules\n*.custom text eol=lf\n");
    expect(reconciled.content).toContain("* text=auto eol=lf");
    expect(reconciled.content).toContain("*.sh text eol=lf");
    expect(reconciled.content.indexOf("*.sh text eol=lf")).toBeGreaterThan(reconciled.content.indexOf("*.sh text eol=crlf"));
    expect(reconciled.content).not.toContain("\r");
  });

  test("writeFileIfChanged normalizes text writes to LF but not batch-file writes", async () => {
    const root = tempRoot();
    const textPath = path.join(root, "generated.md");
    const batPath = path.join(root, "run.bat");
    await writeFileIfChanged(textPath, "one\r\ntwo\r\n");
    await writeFileIfChanged(batPath, "@echo off\r\nexit /b 0\r\n");
    expect(readFileSync(textPath, "utf8")).toBe("one\ntwo\n");
    expect(readFileSync(batPath, "utf8")).toBe("@echo off\r\nexit /b 0\r\n");
  });
});
