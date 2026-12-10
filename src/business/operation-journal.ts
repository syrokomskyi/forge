/*
<MODULE_CONTRACT>
<purpose>RFC-0043 lifecycle operation journal — records pre-mutation intent and phase transitions so interrupted create/adopt/extract operations are inspectable and never silently registered.</purpose>
<non-goals>
  <item>No automatic resume execution — this record is the truthful recovery input.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { writeFileAtomic } from "../utils/fs-atomic.ts";
import { businessOperationSchema, type BusinessOperation, type BusinessOperationPhase } from "./types.ts";

export function businessOperationsDir(businessRoot: string): string {
  return path.join(businessRoot, ".git", "forge", "business-operations");
}

export function newBusinessOperationId(command: string): string {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  return `${command.replaceAll(".", "-")}-${stamp}-${randomBytes(3).toString("hex")}`;
}

export function operationPath(businessRoot: string, id: string): string {
  return path.join(businessOperationsDir(businessRoot), `${id}.yaml`);
}

export async function writeBusinessOperation(operation: BusinessOperation): Promise<void> {
  businessOperationSchema.parse(operation);
  const filePath = operationPath(operation.businessRoot, operation.id);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFileAtomic(filePath, stringifyYaml(operation));
}

export async function startBusinessOperation(
  input: Omit<BusinessOperation, "schema" | "id" | "phase" | "createdPaths" | "movedPaths" | "diagnostics" | "startedAt" | "updatedAt"> & { id?: string },
): Promise<BusinessOperation> {
  const now = new Date().toISOString();
  const operation: BusinessOperation = {
    schema: "forge/business-operation@1",
    id: input.id ?? newBusinessOperationId(input.command),
    command: input.command,
    phase: "planned",
    businessRoot: input.businessRoot,
    ...(input.productId ? { productId: input.productId } : {}),
    ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
    ...(input.targetPath ? { targetPath: input.targetPath } : {}),
    createdPaths: [],
    movedPaths: [],
    diagnostics: [],
    startedAt: now,
    updatedAt: now,
  };
  await writeBusinessOperation(operation);
  return operation;
}

export async function advanceBusinessOperation(
  operation: BusinessOperation,
  phase: BusinessOperationPhase,
  patch?: Partial<Pick<BusinessOperation, "createdPaths" | "movedPaths" | "diagnostics" | "productId" | "sourcePath" | "targetPath">>,
): Promise<BusinessOperation> {
  const next: BusinessOperation = {
    ...operation,
    ...patch,
    phase,
    updatedAt: new Date().toISOString(),
  };
  await writeBusinessOperation(next);
  return next;
}

export async function completeBusinessOperation(operation: BusinessOperation): Promise<void> {
  await advanceBusinessOperation(operation, "completed");
  await rm(operationPath(operation.businessRoot, operation.id), { force: true });
}

export async function failBusinessOperation(operation: BusinessOperation, message: string): Promise<BusinessOperation> {
  return advanceBusinessOperation(operation, "failed", {
    diagnostics: [...operation.diagnostics, message],
  });
}

export async function readBusinessOperation(businessRoot: string, id: string): Promise<BusinessOperation | null> {
  const filePath = operationPath(businessRoot, id);
  if (!existsSync(filePath)) return null;
  const parsed = businessOperationSchema.safeParse(parseYaml(await readFile(filePath, "utf8")));
  if (!parsed.success) throw new Error(`invalid business operation journal ${filePath}: ${parsed.error.message}`);
  return parsed.data;
}

/** Read every persisted lifecycle operation journal under a business/repository root. */
export async function listBusinessOperations(businessRoot: string): Promise<BusinessOperation[]> {
  const dir = businessOperationsDir(businessRoot);
  if (!existsSync(dir)) return [];
  const operations: BusinessOperation[] = [];
  for (const entry of await readdir(dir)) {
    if (!entry.endsWith(".yaml")) continue;
    const parsed = businessOperationSchema.safeParse(parseYaml(await readFile(path.join(dir, entry), "utf8")));
    if (!parsed.success) throw new Error(`invalid business operation journal ${path.join(dir, entry)}: ${parsed.error.message}`);
    operations.push(parsed.data);
  }
  return operations.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}
