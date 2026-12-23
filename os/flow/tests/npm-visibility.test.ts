/*
<MODULE_CONTRACT>
<purpose>Unit tests for F-0056 exact-version npm registry visibility polling.</purpose>
<non-goals>
  <item>No live npm registry access — fetch and sleep are injected.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>F-0056: initial exact-version visibility polling tests.</item>
</CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";

import { npmVersionDocumentUrl, pollNpmVersionVisibility } from "../publish.ts";

describe("npm registry visibility polling (F-0056)", () => {
  it("encodes scoped package names in the exact version-document URL", () => {
    expect(npmVersionDocumentUrl("https://registry.npmjs.org/", "@warpgogol/forge", "12.2.1")).toBe(
      "https://registry.npmjs.org/%40warpgogol%2Fforge/12.2.1",
    );
  });

  it("polls through non-200 processing responses until the exact document returns 200", async () => {
    const statuses = [404, 404, 200];
    const urls: string[] = [];
    const result = await pollNpmVersionVisibility(
      {
        packageName: "lib",
        version: "2.1.0",
        registry: "https://registry.example",
        url: "https://registry.example/lib/2.1.0",
      },
      {
        timeoutMs: 1_000,
        intervalMs: 1,
        fetchImpl: async (url) => {
          urls.push(url);
          return { status: statuses.shift() ?? 200, body: "" };
        },
        sleep: async () => {},
      },
    );

    expect(result.status).toBe("visible");
    expect(result.attempts).toBe(3);
    expect(urls).toEqual([
      "https://registry.example/lib/2.1.0",
      "https://registry.example/lib/2.1.0",
      "https://registry.example/lib/2.1.0",
    ]);
  });

  it("returns a bounded timeout when the exact document never becomes visible", async () => {
    const result = await pollNpmVersionVisibility(
      {
        packageName: "lib",
        version: "2.1.0",
        registry: "https://registry.example",
        url: "https://registry.example/lib/2.1.0",
      },
      {
        timeoutMs: 2,
        intervalMs: 1,
        fetchImpl: async () => ({ status: 404, body: "" }),
        sleep: async () => {},
      },
    );

    expect(result.status).toBe("timeout");
    expect(result.attempts).toBeGreaterThan(0);
    expect(result.detail).toContain("not visible");
    expect(result.detail).toContain("HTTP 404");
  });
});
