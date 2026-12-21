/* RFC-0087 AC-1 fixed four-command registration probe. */
import { describe, expect, it } from "vitest";

import { createForgeRemediationModule } from "../remediation.module.ts";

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
});
