/*
<MODULE_CONTRACT>
<purpose>RFC-0043 context product targeting — resolve a business roster product and re-enter the same root-owned Forge CLI with that product checkout as cwd. This gives product-shaped commands honest process cwd semantics without installing Forge inside managed products.</purpose>
<non-goals>
  <item>No command-specific validation — commands execute unchanged in the child context.</item>
  <item>No operator approval policy — topology admission happens before re-entry.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import type { Diagnostic } from "../types.ts";
import { resolveProductTarget } from "./targeting.ts";

/** Internal environment marker for a metadata-only probe inside the target product. */
export const CONTEXT_TARGET_PROBE_ENV = "FORGE_CONTEXT_TARGET_PROBE";

export interface ContextProductTarget {
  product: string;
  productRoot: string;
  diagnostics: Diagnostic[];
}

function diagnostic(ruleId: string, message: string, fixHint: string): Diagnostic {
  return { ruleId, severity: "error", message, fixHint };
}

/** Read the raw --product value before command-schema parsing; tokens after `--` are positional and ignored. */
export function readProductFlag(argv: string[]): string | undefined {
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === "--") return undefined;
    if (token === "--product") {
      const next = argv[index + 1];
      return typeof next === "string" && !next.startsWith("--") ? next : undefined;
    }
    if (token.startsWith("--product=")) return token.slice("--product=".length) || undefined;
  }
  return undefined;
}

/** Remove every `--product`/`--product=value` occurrence before child re-entry; tokens after `--` are positional and preserved. */
export function stripProductFlag(argv: string[]): string[] {
  const out: string[] = [];
  let passthrough = false;
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === "--") {
      passthrough = true;
      out.push(token);
      continue;
    }
    if (!passthrough && token === "--product") {
      const next = argv[index + 1];
      if (typeof next === "string" && !next.startsWith("--")) index += 1;
      continue;
    }
    if (!passthrough && token.startsWith("--product=")) continue;
    out.push(token);
  }
  return out;
}

/** Resolve the target checkout for context re-entry, including existence proof. */
export async function resolveContextProductTarget(
  workspaceRoot: string,
  productFlag: unknown,
  options?: { forgeRoot?: string },
): Promise<ContextProductTarget> {
  const missing = {
    product: "",
    productRoot: "",
    diagnostics: [
      diagnostic(
        "BIZ-DISPATCH-01",
        "product-scoped command requires --product <id> at the business control plane",
        "pass --product <id> naming an active product in the business roster",
      ),
    ],
  };
  if (typeof productFlag !== "string" || productFlag.length === 0) return missing;
  const resolved = await resolveProductTarget(workspaceRoot, productFlag, options);
  if (resolved.diagnostics.length > 0 || resolved.productRoot === null || resolved.product === null) {
    return { product: productFlag, productRoot: "", diagnostics: resolved.diagnostics };
  }
  if (!existsSync(resolved.productRoot)) {
    return {
      product: productFlag,
      productRoot: resolved.productRoot,
      diagnostics: [
        diagnostic(
          "BIZ-TARGET-06",
          `target product checkout is missing: ${resolved.productRoot}`,
          "restore the product checkout or repair system/products.yaml before targeting it",
        ),
      ],
    };
  }
  return { product: productFlag, productRoot: resolved.productRoot, diagnostics: [] };
}

/**
 * Re-enter the same CLI JavaScript in the product checkout. stdio is inherited
 * so long-running validators and servers keep their normal operator behavior;
 * the parent exit code is exactly the child's terminal status.
 */
export async function runCliInProduct(options: {
  cliEntry: string;
  commandName: string;
  argv: string[];
  productRoot: string;
}): Promise<number> {
  return new Promise((resolvePromise) => {
    const env = { ...process.env };
    delete env[CONTEXT_TARGET_PROBE_ENV];
    const child = spawn(
      process.execPath,
      [options.cliEntry, options.commandName, ...options.argv],
      { cwd: options.productRoot, stdio: "inherit", env },
    );
    child.on("error", () => resolvePromise(1));
    child.on("close", (code, signal) => {
      if (signal !== null) resolvePromise(1);
      else resolvePromise(code ?? 1);
    });
  });
}

/**
 * Metadata-only child probe. The product registry is built in a process whose
 * cwd is already the product, so plugin module loading never happens in the
 * authority-root process merely to discover whether a command may re-enter.
 */
export async function probeCliInProduct(options: {
  cliEntry: string;
  commandName: string;
  productRoot: string;
}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(
      process.execPath,
      [options.cliEntry, options.commandName],
      {
        cwd: options.productRoot,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, [CONTEXT_TARGET_PROBE_ENV]: "1" },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.on("error", () => resolvePromise({ code: 1, stdout, stderr }));
    child.on("close", (code, signal) => {
      resolvePromise({ code: signal !== null ? 1 : (code ?? 1), stdout, stderr });
    });
  });
}
