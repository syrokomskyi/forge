/*
<MODULE_CONTRACT>
<purpose>Unit tests for F-0070 bounded transport-class git push retry classification and backoff.</purpose>
<non-goals>
  <item>No real git or network — io.exec results and sleep are injected.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>F-0070: initial transport retry tests.</item>
</CHANGE_SUMMARY>
*/

import { describe, expect, it } from "vitest";

import type { ExecResult, WorkspaceIO } from "../../../src/types.ts";
import { classifyGitTransportFailure, gitWithTransportRetry } from "../git.ts";

function result(exitCode: number, stderr: string): ExecResult {
  return { exitCode, stdout: "", stderr };
}

function fakeIo(results: ExecResult[]): { io: WorkspaceIO; calls: string[][] } {
  const calls: string[][] = [];
  const io = {
    exec: async (_command: string, args: string[]) => {
      calls.push(args);
      return results.length > 1 ? results.shift()! : results[0]!;
    },
  } as unknown as WorkspaceIO;
  return { io, calls };
}

describe("git transport retry (F-0070)", () => {
  it("classifies transport transients separately from refusals and unknown failures", () => {
    expect(classifyGitTransportFailure("ssh: connect to host github.com port 22: No route to host")).toBe("transient");
    expect(classifyGitTransportFailure("fatal: unable to access: Could not resolve host: github.com")).toBe("transient");
    expect(classifyGitTransportFailure("error: RPC failed; curl 56 OpenSSL SSL_read: Connection reset by peer")).toBe("transient");
    expect(classifyGitTransportFailure("! [rejected] main -> main (non-fast-forward)")).toBe("refusal");
    expect(classifyGitTransportFailure("Permission denied (publickey).")).toBe("refusal");
    expect(classifyGitTransportFailure("remote: error: protected branch hook declined")).toBe("refusal");
    expect(classifyGitTransportFailure("unexpected object corruption")).toBe("unknown");
  });

  it("retries a transient transport failure with injected backoff until success", async () => {
    const { io, calls } = fakeIo([
      result(128, "ssh: connect to host github.com port 22: No route to host"),
      result(128, "Connection reset by peer"),
      result(0, ""),
    ]);
    const delays: number[] = [];

    const retried = await gitWithTransportRetry("/repo", io, ["push", "origin", "main"], {
      maxAttempts: 4,
      delayMs: [11, 22, 33],
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    expect(retried.exitCode).toBe(0);
    expect(retried.transportAttempts).toBe(3);
    expect(retried.transportRetries).toBe(2);
    expect(delays).toEqual([11, 22]);
    expect(calls).toHaveLength(3);
  });

  it("never retries a refusal-class failure", async () => {
    const { io, calls } = fakeIo([result(1, "! [rejected] main -> main (non-fast-forward)")]);
    const delays: number[] = [];

    const retried = await gitWithTransportRetry("/repo", io, ["push", "origin", "main"], {
      maxAttempts: 4,
      delayMs: [1],
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    expect(retried.transportAttempts).toBe(1);
    expect(retried.transportRetries).toBe(0);
    expect(retried.transportFailureClass).toBe("refusal");
    expect(calls).toHaveLength(1);
    expect(delays).toEqual([]);
  });

  it("stops at the bounded attempt count when the transport stays down", async () => {
    const { io, calls } = fakeIo([result(128, "No route to host")]);
    const delays: number[] = [];

    const retried = await gitWithTransportRetry("/repo", io, ["push", "origin", "main"], {
      maxAttempts: 3,
      delayMs: [7, 8],
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    expect(retried.transportAttempts).toBe(3);
    expect(retried.transportRetries).toBe(2);
    expect(retried.transportFailureClass).toBe("transient");
    expect(calls).toHaveLength(3);
    expect(delays).toEqual([7, 8]);
  });
});
