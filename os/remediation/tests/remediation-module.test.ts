/* RFC-0087 AC-1 fixed four-command registration probe. */
import { describe, expect, it } from "vitest";

import { createForgeRemediationModule } from "../remediation.module.ts";
import { runRemediationCapture } from "../handlers/capture.ts";

describe("forge-remediation module", () => {
  it("registers exactly the RFC-0087 lifecycle commands", async () => {
    const module = await createForgeRemediationModule();
    expect(module.commands.map((command) => command.name)).toEqual([
      "remediation.capture",
      "remediation.briefing",
      "remediation.select",
      "remediation.close",
    ]);
    expect(module.commands.every((command) => command.scope === "workspace")).toBe(true);
    expect(module.commands.every((command) => command.mutatesState === true)).toBe(true);
  });


  it("returns the documented typed platform refusal envelope on native Windows", async () => {
    const original = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      const result = await runRemediationCapture({ argv: [], flags: { review: "review.md" } }, {
        workspaceRoot: "/definitely/not/a/repo",
        dryRun: false,
        outputFormat: "json",
        logger: { section() {}, info() {}, warn() {}, error() {}, success() {} },
      });
      expect(result.exitCode).toBe(1);
      expect(result.data).toMatchObject({
        error: {
          id: "WIN32-VERIFIER-POSIX-ONLY",
          surface: "remediation.capture",
          blocking: true,
        },
      });
      expect(result.data?.error?.reason).toBeTruthy();
      expect(result.data?.error?.remediation).toBeTruthy();
    } finally {
      Object.defineProperty(process, "platform", original);
    }
  });
});
