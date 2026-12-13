/* W01 acceptance-vector proof for the portable work-transition resolver. */
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import { resolveWorkTransition, type WorkTransitionFacts } from "./work-step.ts";

interface AcceptanceVectorFile {
  transitionVectors: {
    defaults: WorkTransitionFacts;
    rows: Array<{ set: Partial<WorkTransitionFacts>; action: string; disposition?: string }>;
  };
}

const acceptance = {"transitionVectors":{"defaults":{"trusted":true,"terminal":null,"ready":true,"question":"none","changed":true,"runner":"available","witnesses":["missing"],"packet":"open","review":"missing","stampReady":true},"rows":[{"set":{"trusted":false},"action":"blocked"},{"set":{"terminal":"implemented"},"action":"done","disposition":"implemented"},{"set":{"terminal":"rejected"},"action":"done","disposition":"rejected"},{"set":{"ready":false},"action":"prepare"},{"set":{"question":"preference"},"action":"ask-owner"},{"set":{"question":"behavior"},"action":"ask-expert"},{"set":{"changed":false},"action":"implement"},{"set":{"witnesses":["fail","missing"]},"action":"repair"},{"set":{"witnesses":["fail"]},"action":"repair"},{"set":{"runner":"missing"},"action":"restore-verifier"},{"set":{"runner":"error"},"action":"restore-verifier"},{"set":{"witnesses":["pass","missing"]},"action":"verify"},{"set":{"witnesses":["stale"]},"action":"verify"},{"set":{"witnesses":[]},"action":"complete-packet"},{"set":{"witnesses":["pass"]},"action":"complete-packet"},{"set":{"witnesses":["pass"],"packet":"complete","review":"findings"},"action":"repair"},{"set":{"witnesses":["pass"],"packet":"complete"},"action":"review"},{"set":{"witnesses":["pass"],"packet":"complete","review":"stale"},"action":"review"},{"set":{"witnesses":["pass"],"packet":"complete","review":"pass","stampReady":false},"action":"blocked"},{"set":{"witnesses":["pass"],"packet":"complete","review":"pass"},"action":"stamp"}]}} as AcceptanceVectorFile;

describe("resolveWorkTransition acceptance vectors", () => {
  for (const [index, vector] of acceptance.transitionVectors.rows.entries()) {
    it(`row ${index + 1}: ${JSON.stringify(vector.set)} -> ${vector.action}`, () => {
      const facts = {
        ...acceptance.transitionVectors.defaults,
        ...vector.set,
      } as WorkTransitionFacts;
      const resolved = resolveWorkTransition(facts);
      expect(resolved.action).toBe(vector.action);
      if (vector.disposition) expect(resolved.disposition).toBe(vector.disposition);
    });
  }

  it("returns deterministic objects and never mutates the input witness list", () => {
    const facts = { ...acceptance.transitionVectors.defaults, witnesses: ["pass"] } as WorkTransitionFacts;
    const first = resolveWorkTransition(facts);
    const second = resolveWorkTransition(facts);
    expect(second).toEqual(first);
    expect(facts.witnesses).toEqual(["pass"]);
    expect(first.capabilities).toEqual(["rfc.work.complete"]);
  });
});
