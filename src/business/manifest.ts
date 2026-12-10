/*
<MODULE_CONTRACT>
<purpose>RFC-0043 manifest and roster IO — load, validate, write, and resolve business/managed-product metadata embedded in forge.yaml plus the business roster.</purpose>
<non-goals>
  <item>No lifecycle mutations beyond idempotent metadata/roster writes.</item>
  <item>No git or process execution.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-0047 review r2: optional WorkspaceIO mediation for business manifest/roster reads</item>
  <item>Compass hygiene remediation — no product-local RFC governs this change; the work is central WP-1 validation substance clearance under the business control plane.</item>
</CHANGE_SUMMARY>
*/

import { businessDiscoverySync } from "./runtime.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { writeFileAtomic } from "../utils/fs-atomic.ts";
import { resolveIo } from "../utils/io.ts";
import type { WorkspaceIO } from "../types.ts";
import {
  businessManifestSchema,
  businessRosterSchema,
  managedProductManifestSchema,
  productIdSchema,
  standaloneProjectManifestSchema,
  type BusinessManifest,
  type BusinessRoster,
  type BusinessRosterEntry,
  type ManagedProductManifest,
  type StandaloneProjectManifest,
} from "./types.ts";

export class BusinessManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BusinessManifestError";
  }
}

type YamlMap = Record<string, unknown>;

async function readYamlMap(filePath: string, io?: WorkspaceIO): Promise<YamlMap | null> {
  const fio = resolveIo(io);
  if (!(await fio.exists(filePath))) return null;
  let parsed: unknown;
  try {
    parsed = parseYaml(await fio.readFile(filePath)) as unknown;
  } catch (error) {
    throw new BusinessManifestError(`${filePath} is not parseable YAML: ${(error as Error).message}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new BusinessManifestError(`${filePath} is not a YAML mapping`);
  }
  return parsed as YamlMap;
}

async function writeYamlMap(filePath: string, value: YamlMap): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFileAtomic(filePath, stringifyYaml(value));
}

export async function readRepositoryBusinessBlock(root: string, io?: WorkspaceIO): Promise<YamlMap | null> {
  const doc = await readYamlMap(path.join(root, "forge.yaml"), io);
  if (!doc) return null;
  const block = doc["business"];
  if (block === undefined || block === null) return null;
  if (typeof block !== "object" || Array.isArray(block)) {
    throw new BusinessManifestError(`${path.join(root, "forge.yaml")} business is not a mapping`);
  }
  return block as YamlMap;
}

export async function loadBusinessManifest(root: string, io?: WorkspaceIO): Promise<BusinessManifest | null> {
  const block = await readRepositoryBusinessBlock(root, io);
  if (!block || block["schema"] !== "forge/business@1") return null;
  const parsed = businessManifestSchema.safeParse(block);
  if (!parsed.success) {
    throw new BusinessManifestError(`invalid forge/business@1 in ${root}: ${parsed.error.message}`);
  }
  return parsed.data;
}

export async function loadManagedProductManifest(root: string, io?: WorkspaceIO): Promise<ManagedProductManifest | null> {
  const block = await readRepositoryBusinessBlock(root, io);
  if (!block || block["schema"] !== "forge/managed-product@1") return null;
  const parsed = managedProductManifestSchema.safeParse(block);
  if (!parsed.success) {
    throw new BusinessManifestError(`invalid forge/managed-product@1 in ${root}: ${parsed.error.message}`);
  }
  return parsed.data;
}

export async function loadStandaloneProjectManifest(root: string, io?: WorkspaceIO): Promise<StandaloneProjectManifest | null> {
  const block = await readRepositoryBusinessBlock(root, io);
  if (!block || block["schema"] !== "forge/standalone-project@1") return null;
  const parsed = standaloneProjectManifestSchema.safeParse(block);
  if (!parsed.success) {
    throw new BusinessManifestError(`invalid forge/standalone-project@1 in ${root}: ${parsed.error.message}`);
  }
  return parsed.data;
}

export async function writeRepositoryBusinessBlock(
  root: string,
  block: BusinessManifest | ManagedProductManifest | StandaloneProjectManifest | null,
): Promise<void> {
  const filePath = path.join(root, "forge.yaml");
  const doc = (await readYamlMap(filePath)) ?? { schema: "forge/config@1" };
  if (block === null) delete doc["business"];
  else doc["business"] = block;
  await writeYamlMap(filePath, doc);
}

export function rosterPathFor(root: string, manifest?: BusinessManifest): string {
  return resolveInside(root, manifest?.roster ?? "system/products.yaml");
}

async function rosterPathForRoot(root: string, io?: WorkspaceIO): Promise<string> {
  const manifest = await loadBusinessManifest(root, io);
  return rosterPathFor(root, manifest ?? undefined);
}

export async function loadBusinessRoster(root: string, io?: WorkspaceIO): Promise<BusinessRoster> {
  const fio = resolveIo(io);
  const filePath = await rosterPathForRoot(root, fio);
  if (!(await fio.exists(filePath))) return { schema: "forge/business-roster@1", products: [] };
  const parsedYaml = parseYaml(await fio.readFile(filePath)) as unknown;
  const parsed = businessRosterSchema.safeParse(parsedYaml);
  if (!parsed.success) {
    throw new BusinessManifestError(`invalid forge/business-roster@1 in ${filePath}: ${parsed.error.message}`);
  }
  for (const [index, product] of parsed.data.products.entries()) {
    if (parsed.data.products.findIndex((p) => p.id === product.id) !== index) {
      throw new BusinessManifestError(`duplicate product id ${product.id} in ${filePath}`);
    }
    if (path.isAbsolute(product.path) || product.path.split(/[\\/]/).includes("..")) {
      throw new BusinessManifestError(`product path escapes the business root in ${filePath}: ${product.path}`);
    }
  }
  return parsed.data;
}

export async function writeBusinessRoster(root: string, roster: BusinessRoster): Promise<void> {
  businessRosterSchema.parse(roster);
  const filePath = await rosterPathForRoot(root);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFileAtomic(filePath, stringifyYaml(roster));
}

export async function upsertRosterProduct(root: string, entry: BusinessRosterEntry): Promise<void> {
  const roster = await loadBusinessRoster(root);
  const rest = roster.products.filter((p) => p.id !== entry.id);
  await writeBusinessRoster(root, { schema: "forge/business-roster@1", products: [...rest, entry] });
}

export async function removeRosterProduct(root: string, id: string): Promise<boolean> {
  const roster = await loadBusinessRoster(root);
  const rest = roster.products.filter((p) => p.id !== id);
  if (rest.length === roster.products.length) return false;
  await writeBusinessRoster(root, { schema: "forge/business-roster@1", products: rest });
  return true;
}

export async function findBusinessRoot(start: string): Promise<string | null> {
  // Single source of truth: the sync tri-state walk. The historical async
  // walk diverged twice — it stopped at the first malformed declaration
  // (losing enclosing roots the sync walk still surfaces) and conflated
  // discovery failure with absence. One implementation makes divergence
  // impossible by construction; consumers that must distinguish uncertainty
  // from genuine absence use businessDiscoverySync directly.
  return businessDiscoverySync(start).root;
}

export function assertProductId(id: string): void {
  const parsed = productIdSchema.safeParse(id);
  if (!parsed.success) throw new BusinessManifestError(`invalid product id '${id}'`);
}

export function resolveInside(root: string, relative: string): string {
  const resolved = path.resolve(root, relative);
  const rel = path.relative(path.resolve(root), resolved);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new BusinessManifestError(`path escapes business root: ${relative}`);
  }
  return resolved;
}

export async function resolveProductPath(root: string, id: string): Promise<string> {
  assertProductId(id);
  const manifest = await loadBusinessManifest(root);
  if (!manifest) throw new BusinessManifestError(`${root} is not a business control plane`);
  const roster = await loadBusinessRoster(root);
  const entry = roster.products.find((p) => p.id === id);
  if (!entry) throw new BusinessManifestError(`unknown product '${id}' in ${root}`);
  return resolveInside(root, entry.path);
}

export async function writeTextIfChanged(filePath: string, content: string): Promise<void> {
  if (existsSync(filePath) && (await readFile(filePath, "utf8")) === content) return;
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content, "utf8");
}
