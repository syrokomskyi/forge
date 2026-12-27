/*
<MODULE_CONTRACT>
<purpose>RFC-0048 review dispatch command contract tests.</purpose>
<non-goals><item>No semantic review prompt validation.</item></non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY><item>RFC-0048: cover mechanical dispatch outcomes and receipts</item>
  <item>RFC-0107: AC-7 probe — result surface carries the mechanical candidateSurfaceHash</item>
</CHANGE_SUMMARY>
*/

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";

import type { ForgeRuntimeContext } from "../../../src/types.ts";
import { ambientIo } from "../../../src/utils/io.ts";
import { FORGE_TELEMETRY_INVOCATION_ID_ENV } from "../../../src/telemetry/capture.ts";
import { readTelemetryEvents } from "../../../src/telemetry/store.ts";
import { writeMinimalBusiness } from "../../../src/tests/helpers/business-test.ts";
import { runRfcReviewDispatch } from "./review-dispatch.ts";
import { implementationSurfaceHash } from "../implementation-surface-hash.ts";
import { createOriginGit } from "../verification-origin.ts";

const dirs: string[] = [];
const originalBin = process.env.OPENCODE_BIN;
const originalPath = process.env.PATH;
const originalHome = process.env.HOME;
const originalTelemetryInvocation = process.env[FORGE_TELEMETRY_INVOCATION_ID_ENV];
afterEach(() => {
  if (originalBin === undefined) delete process.env.OPENCODE_BIN;
  else process.env.OPENCODE_BIN = originalBin;
  process.env.PATH = originalPath;
  process.env.HOME = originalHome;
  if (originalTelemetryInvocation === undefined) delete process.env[FORGE_TELEMETRY_INVOCATION_ID_ENV];
  else process.env[FORGE_TELEMETRY_INVOCATION_ID_ENV] = originalTelemetryInvocation;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function context(root: string): ForgeRuntimeContext {
  return {
    workspaceRoot: root,
    logger: { info() {}, success() {}, warn() {}, error() {}, section() {} },
    dryRun: false,
    outputFormat: "json",
    io: ambientIo,
  };
}

function fixture(script: string): { root: string; input: Record<string, string> } {
  const root = mkdtempSync(path.join(tmpdir(), "review-dispatch-"));
  dirs.push(root);
  mkdirSync(path.join(root, "bin"), { recursive: true });
  const bin = path.join(root, "bin", "opencode");
  writeFileSync(bin, script);
  chmodSync(bin, 0o755);
  process.env.OPENCODE_BIN = bin;
  const input = {
    prompt: path.join(root, "prompt.md"),
    stdout: path.join(root, "out.jsonl"),
    stderr: path.join(root, "err.txt"),
    receipt: path.join(root, "receipt.yaml"),
  };
  writeFileSync(input.prompt, "review prompt\n");
  return { root, input };
}

async function run(root: string, input: Record<string, string>) {
  return runRfcReviewDispatch({ argv: [], flags: input }, context(root));
}

describe("rfc.review.dispatch", () => {
  test("mechanically supplies managed reviewer authority and hashes the actual dispatched prompt", async () => {
    const { root, input } = fixture('#!/bin/sh\nprintf "%s" "$8" > prompt-seen.txt\nprintf "approved"\n');
    await writeMinimalBusiness(root, [{ id: "alpha" }]);
    const product = path.join(root, "products", "alpha");
    const result = await run(product, input);
    expect(result.exitCode).toBe(0);
    const dispatched = readFileSync(path.join(product, "prompt-seen.txt"), "utf8");
    expect(dispatched).toContain("centrally dispatched independent reviewer");
    expect(dispatched).toContain(`Governance authority: ${root}`);
    expect(dispatched).toContain("read-only review");
    expect(dispatched).toContain("review prompt");
    expect(readFileSync(input.prompt, "utf8")).toBe("review prompt\n");
    const receipt = parseYaml(readFileSync(input.receipt, "utf8")) as Record<string, unknown>;
    expect(receipt.promptSha256).toBe(createHash("sha256").update(dispatched).digest("hex"));
  });

  test("successful OpenCode run captures raw streams and writes a success receipt", async () => {
    const { root, input } = fixture('#!/bin/sh\nprintf "%s" "$OPENCODE_CONFIG_CONTENT" > overlay.txt\nprintf "%s" "$*" > args.txt\nprintf "{\\"type\\":\\"text\\",\\"text\\":\\"héllo 😊\\"}\\n"\nprintf stderr-line >&2\nexit 0\n');
    const result = await run(root, input);
    expect(result.exitCode).toBe(0);
    expect(readFileSync(input.stdout, "utf8")).toContain('"type":"text"');
    expect(readFileSync(input.stderr, "utf8")).toContain("stderr-line");
    const receipt = parseYaml(readFileSync(input.receipt, "utf8")) as Record<string, unknown>;
    expect(receipt.schema).toBe("forge/review-dispatch@1");
    expect(receipt.outcome).toBe("success");
    expect(receipt.model).toBe("opencode-go/gpt-6-luna");
    const stdoutText = readFileSync(input.stdout, "utf8");
    expect(stdoutText).toContain("héllo 😊");
    expect(receipt.stdoutSha256).toBe(createHash("sha256").update(stdoutText, "utf8").digest("hex"));
    expect(receipt.permissionOverlaySha256).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(path.join(root, "overlay.txt"), "utf8")).toBe('{"permission":{"edit":"deny"}}');
    expect(readFileSync(path.join(root, "args.txt"), "utf8")).toContain("run --standalone --format json --auto --model opencode-go/gpt-6-luna");
    expect((result.data as { receiptSha256: string }).receiptSha256).toMatch(/^[0-9a-f]{64}$/);
  });


  test("RFC-0107 AC-7: the result surface carries the mechanical candidateSurfaceHash of the reviewed tree", async () => {
    const { root, input } = fixture("#!/bin/sh\nprintf approved\nexit 0\n");
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=T", ...args], { cwd: root, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    writeFileSync(path.join(root, "impl.ts"), "export const x = 1;\n");
    git("add", "-A");
    git("commit", "-qm", "fixture");
    const result = await run(root, input);
    expect(result.exitCode).toBe(0);
    const data = result.data as { candidateSurfaceHash?: string };
    expect(data.candidateSurfaceHash).toMatch(/^[0-9a-f]{64}$/);
    const expected = await implementationSurfaceHash(createOriginGit(root), "HEAD", "docs/reviews");
    expect(data.candidateSurfaceHash).toBe(expected);
  });

  test("rejects aliased evidence paths before dispatch", async () => {
    const { root, input } = fixture("#!/bin/sh\nexit 0\n");
    await expect(run(root, { ...input, stderr: input.stdout })).rejects.toThrow("distinct --prompt, --stdout, --stderr, and --receipt paths");
    await expect(run(root, { ...input, receipt: input.stdout })).rejects.toThrow("distinct --prompt, --stdout, --stderr, and --receipt paths");
  });

  test("successful dispatch writes correlated started and terminal telemetry events", async () => {
    const usageLine = '{"type":"step_finish","sessionID":"ses_test123456789","part":{"cost":0,"tokens":{"input":2,"output":3,"reasoning":5,"cache":{"read":7,"write":11}}}}';
    const { root, input } = fixture(`#!/bin/sh
cat <<'JSON'
${usageLine}
JSON
exit 0
`);
    execFileSync("git", ["init", "-q"], { cwd: root });
    process.env[FORGE_TELEMETRY_INVOCATION_ID_ENV] = "123e4567-e89b-42d3-a456-426614174000";
    const result = await run(root, input);
    expect(result.exitCode).toBe(0);
    const read = await readTelemetryEvents(ambientIo, path.join(root, ".git"));
    expect(read.malformedLines).toBe(0);
    const events = read.events.filter((event) => event.kind === "external-agent");
    expect(events.map((event) => event.phase).sort()).toEqual(["finished", "started"]);
    const terminal = events.find((event) => event.phase === "finished");
    const skillEvents = read.events.filter((event) => event.kind === "skill" && event.actor.name === "fo-review");
    expect(skillEvents.map((event) => event.phase).sort()).toEqual(["finished", "started"]);
    const skillStarted = skillEvents.find((event) => event.phase === "started");
    expect(skillStarted?.parentInvocationId).toBe("123e4567-e89b-42d3-a456-426614174000");
    expect(terminal?.parentInvocationId).toBe(skillStarted?.invocationId);
    expect(terminal?.traceId).toBe(skillStarted?.traceId);
    expect(terminal?.payload?.["externalSessionId"]).toBe("ses_test123456789");
    expect(terminal?.usage.find((usage) => usage.name === "reasoningTokens")?.value).toBe(5);
    expect(terminal?.usage.find((usage) => usage.name === "cacheReadTokens")?.fidelity).toBe("client-reported");
  });

  test("missing OpenCode binary writes binary-missing receipt and exits non-zero", async () => {
    const { root, input } = fixture("#!/bin/sh\nexit 0\n");
    delete process.env.OPENCODE_BIN;
    process.env.PATH = "";
    process.env.HOME = path.join(root, "no-home");
    const result = await run(root, input);
    expect(result.exitCode).toBe(1);
    const receipt = parseYaml(readFileSync(input.receipt, "utf8")) as Record<string, unknown>;
    expect(receipt.outcome).toBe("binary-missing");
    expect(receipt.binary).toBeNull();
  });


  test("an invalid explicit OPENCODE_BIN is spawn failure evidence, not fallback proof", async () => {
    const { root, input } = fixture("#!/bin/sh\nexit 0\n");
    process.env.OPENCODE_BIN = path.join(root, "missing-opencode");
    const result = await run(root, input);
    expect(result.exitCode).toBe(1);
    const receipt = parseYaml(readFileSync(input.receipt, "utf8")) as Record<string, unknown>;
    expect(receipt.outcome).toBe("spawn-failed");
    expect(receipt.binary).toBe(process.env.OPENCODE_BIN);
    expect(receipt.error).toContain("OPENCODE_BIN");
  });

  test("non-zero OpenCode execution writes execution-failed receipt and exits non-zero", async () => {
    const { root, input } = fixture("#!/bin/sh\nprintf bad >&2\nexit 7\n");
    const result = await run(root, input);
    expect(result.exitCode).toBe(1);
    const receipt = parseYaml(readFileSync(input.receipt, "utf8")) as Record<string, unknown>;
    expect(receipt.outcome).toBe("execution-failed");
    expect(receipt.exitCode).toBe(7);
  });


  test("a provider error on stdout is retained when stderr is empty", async () => {
    const {root, input} = fixture("#!/bin/sh\nprintf '%s\\n' '{\"type\":\"error\",\"error\":{\"message\":\"weekly usage limit reached\"}}'\nexit 1\n");
    const result = await run(root, input);
    expect(result.exitCode).toBe(1);
    const receipt = parseYaml(readFileSync(input.receipt, "utf8")) as Record<string, unknown>;
    expect(receipt.error).toBe("weekly usage limit reached");
  });

  test("spawn failure writes spawn-failed receipt and exits non-zero", async () => {
    const { root, input } = fixture("#!/bin/sh\nexit 0\n");
    chmodSync(process.env.OPENCODE_BIN!, 0o644);
    const result = await run(root, input);
    expect(result.exitCode).toBe(1);
    const receipt = parseYaml(readFileSync(input.receipt, "utf8")) as Record<string, unknown>;
    expect(receipt.outcome).toBe("spawn-failed");
  });

  test("timeout writes timeout receipt and schema-valid terminal telemetry without null exitCode", async () => {
    const { root, input } = fixture("#!/bin/sh\nsleep 2\nexit 0\n");
    execFileSync("git", ["init", "-q"], { cwd: root });
    const result = await runRfcReviewDispatch(
      { argv: [], flags: { ...input, "timeout-ms": "20" } },
      context(root),
    );
    expect(result.exitCode).toBe(1);
    const receipt = parseYaml(readFileSync(input.receipt, "utf8")) as Record<string, unknown>;
    expect(receipt.outcome).toBe("timeout");
    const read = await readTelemetryEvents(ambientIo, path.join(root, ".git"));
    const terminal = read.events.find((event) => event.kind === "external-agent" && event.phase === "failed");
    expect(terminal?.outcome).toBe("timeout");
    expect(terminal?.payload?.["exitCode"]).toBeUndefined();
    expect(read.malformedLines).toBe(0);
  });



  test("timeout dominates a zero exit after termination", async () => {
    const { root, input } = fixture("#!/bin/sh\ntrap 'exit 0' TERM\nwhile :; do :; done\n");
    const result = await runRfcReviewDispatch(
      { argv: [], flags: { ...input, "timeout-ms": "20" } },
      context(root),
    );
    expect(result.exitCode).toBe(1);
    const receipt = parseYaml(readFileSync(input.receipt, "utf8")) as Record<string, unknown>;
    expect(receipt.outcome).toBe("timeout");
  });

  test("timeout remains bounded when the reviewer ignores termination", async () => {
    const { root, input } = fixture("#!/bin/sh\ntrap '' TERM\nwhile :; do :; done\n");
    const result = await runRfcReviewDispatch(
      { argv: [], flags: { ...input, "timeout-ms": "20" } },
      context(root),
    );
    expect(result.exitCode).toBe(1);
    const receipt = parseYaml(readFileSync(input.receipt, "utf8")) as Record<string, unknown>;
    expect(receipt.outcome).toBe("timeout");
    expect(receipt.exitCode).toBeNull();
  });

  test("mutation is classified even when reviewer execution exits non-zero", async () => {
    const { root, input } = fixture("#!/bin/sh\nprintf x > mutated.txt\nexit 7\n");
    execFileSync("git", ["init", "-q"], { cwd: root });
    const result = await run(root, input);
    expect(result.exitCode).toBe(1);
    const receipt = parseYaml(readFileSync(input.receipt, "utf8")) as Record<string, unknown>;
    expect(receipt.outcome).toBe("reviewer-mutated");
    expect(receipt.exitCode).toBe(7);
  });

  test("a git worktree whose status probe fails cannot report success", async () => {
    const { root, input } = fixture("#!/bin/sh\nexit 0\n");
    writeFileSync(path.join(root, ".git"), "not a gitdir pointer\n");
    const result = await run(root, input);
    expect(result.exitCode).toBe(1);
    const receipt = parseYaml(readFileSync(input.receipt, "utf8")) as Record<string, unknown>;
    expect(receipt.outcome).toBe("mutation-detection-failed");
    expect(receipt.error).toContain("git status probe failed");
  });


  test("a failed post-dispatch probe dominates a non-zero reviewer exit", async () => {
    const { root, input } = fixture("#!/bin/sh\nexit 7\n");
    execFileSync("git", ["init", "-q"], { cwd: root });
    const fakeBin = path.join(root, "fake-bin");
    mkdirSync(fakeBin, { recursive: true });
    const counter = path.join(root, "git-count");
    writeFileSync(path.join(fakeBin, "git"), `#!/bin/sh\nif [ "$1" = "status" ]; then\n  n=0\n  [ -f "${counter}" ] && n=$(cat "${counter}")\n  echo $((n + 1)) > "${counter}"\n  [ "$n" = "0" ] && exit 0\n  exit 99\nfi\nexit 0\n`);
    chmodSync(path.join(fakeBin, "git"), 0o755);
    process.env.PATH = fakeBin;
    const result = await run(root, input);
    expect(result.exitCode).toBe(1);
    const receipt = parseYaml(readFileSync(input.receipt, "utf8")) as Record<string, unknown>;
    expect(receipt.outcome).toBe("mutation-detection-failed");
    expect(receipt.exitCode).toBe(7);
    expect(receipt.error).toContain("process outcome execution-failed");
  });

  test("reviewer worktree mutation is classified and exits non-zero", async () => {
    const { root, input } = fixture("#!/bin/sh\nprintf x > mutated.txt\nexit 0\n");
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "prompt.md"], { cwd: root });
    const before = execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
    expect(before).not.toContain("mutated.txt");
    const result = await run(root, input);
    expect(result.exitCode).toBe(1);
    const receipt = parseYaml(readFileSync(input.receipt, "utf8")) as Record<string, unknown>;
    expect(receipt.outcome).toBe("reviewer-mutated");
  });
});
