/*
<MODULE_CONTRACT>
<purpose>RFC-0051 deterministic tiered telemetry retention, lock-compatible crash-safe rotation, and exact deletion/protection tombstones.</purpose>
<non-goals><item>No silent deletion, no export, and no rewriting of lines retained by policy.</item></non-goals>
</MODULE_CONTRACT>
<KEY_DECISIONS>
  <item>Tombstones are written before any source-line deletion; a crash can therefore never create unaudited retention loss, and a rerun completes the same plan.</item>
  <item>Rotation identity is a digest of policy, active sessions, partition digests, and the line-level plan rather than a random clock value.</item>
  <item>Curated export/ingestion partitions are outside event rotation and form the long-lived aggregate tier.</item>
</KEY_DECISIONS>
<CHANGE_SUMMARY><item>RFC-0051: deterministic crash-safe tiered retention and rotation</item></CHANGE_SUMMARY>
*/

import { createHash } from "node:crypto";
import path from "node:path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";

import type { WorkspaceIO } from "../types.ts";
import { telemetryEventSchema } from "./events.ts";
import { readTelemetryTombstones, telemetrySourceKey, telemetryTombstoneSchema, type TelemetryTombstone } from "./migration.ts";
import {
  readTelemetryEventRecordsFromDir,
  telemetryEventsDir,
  telemetryMigratedEventsDir,
  telemetryRetentionDir,
  telemetryTombstonesDir,
  type TelemetryEventRecord,
} from "./store.ts";

export const TELEMETRY_HIGH_FREQUENCY_RETENTION_DAYS = 7;
export const TELEMETRY_LIFECYCLE_RETENTION_DAYS = 180;
export const TELEMETRY_RETENTION_SCHEMA = "forge/telemetry-retention@1";
const HIGH_FREQUENCY_KINDS = new Set(["model-request", "tool", "file", "network", "browser"]);

export const telemetryRetentionManifestSchema = z.object({
  schema: z.literal(TELEMETRY_RETENTION_SCHEMA),
  rotationId: z.string().regex(/^rotation-\d{4}-\d{2}-\d{2}-[0-9a-f]{12}$/),
  createdAt: z.string().datetime(),
  dryRun: z.literal(false),
  policy: z.object({
    highFrequencyDays: z.number().int().positive(),
    lifecycleDays: z.number().int().positive(),
    curatedAggregates: z.literal("long-lived"),
  }).strict(),
  // Resumed crash-recovery manifests omit scan totals rather than fabricate them.
  resumed: z.literal(true).optional(),
  counts: z.object({
    filesScanned: z.number().int().nonnegative().optional(),
    linesScanned: z.number().int().nonnegative().optional(),
    expired: z.number().int().nonnegative(),
    retained: z.number().int().nonnegative(),
    activeSessionProtected: z.number().int().nonnegative(),
    invalidRetained: z.number().int().nonnegative(),
    tombstones: z.number().int().nonnegative(),
  }).strict(),
  files: z.array(z.object({
    partition: z.enum(["raw", "migrated"]),
    file: z.string(),
    expired: z.number().int().nonnegative(),
    retained: z.number().int().nonnegative(),
    protected: z.number().int().nonnegative(),
    invalidRetained: z.number().int().nonnegative(),
    expiredPendingRewrite: z.number().int().nonnegative().optional(),
  }).strict()),
  tombstoneFile: z.string().nullable(),
  tombstoneSha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
}).strict();

export interface TelemetryRotationResult {
  rotationId: string;
  dryRun: boolean;
  filesScanned: number;
  linesScanned: number;
  expired: number;
  retained: number;
  activeSessionProtected: number;
  invalidRetained: number;
  tombstones: number;
  manifestPath?: string;
  errors: string[];
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function expiryMs(kind: string, highFrequencyDays: number, lifecycleDays: number): number {
  return (HIGH_FREQUENCY_KINDS.has(kind) ? highFrequencyDays : lifecycleDays) * 86_400_000;
}

function deterministicTombstoneId(action: TelemetryTombstone["action"], key: string): string {
  return `tombstone-${sha256(`${action}:${key}`).slice(0, 24)}`;
}


export interface TelemetryRetentionValidationResult {
  manifests: Array<z.infer<typeof telemetryRetentionManifestSchema>>;
  errors: string[];
  warnings: string[];
}

/** Strictly validate committed retention operation manifests and their tombstone-file links. A missing retention directory is simply an unrotated store. */
export async function validateTelemetryRetentionManifests(io: WorkspaceIO, commonGitDir: string): Promise<TelemetryRetentionValidationResult> {
  const result: TelemetryRetentionValidationResult = { manifests: [], errors: [], warnings: [] };
  const dir = telemetryRetentionDir(commonGitDir);
  let names: string[] = [];
  try {
    names = (await io.readdir(dir)).map((entry) => entry.name).filter((name) => name.endsWith(".yaml")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      result.errors.push(`retention manifest directory unreadable: ${error instanceof Error ? error.message : String(error)}`);
      return result;
    }
    // ENOENT means no completed rotation yet — fall through with empty names
    // so the orphan scan below still detects crash-interrupted rotations.
  }
  for (const name of names) {
    const file = path.join(dir, name);
    let raw: unknown;
    try {
      raw = parseYaml(await io.readFile(file));
    } catch (error) {
      result.errors.push(`${name}: unparseable retention manifest: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const parsed = telemetryRetentionManifestSchema.safeParse(raw);
    if (!parsed.success) {
      result.errors.push(`${name}: invalid retention manifest: ${parsed.error.issues[0]?.message ?? "schema invalid"}`);
      continue;
    }
    const manifest = parsed.data;
    result.manifests.push(manifest);
    if (`${manifest.rotationId}.yaml` !== name) result.errors.push(`${name}: filename does not match rotationId ${manifest.rotationId}`);
    const sums = manifest.files.reduce((acc, entry) => ({
      expired: acc.expired + entry.expired,
      retained: acc.retained + entry.retained,
      protected: acc.protected + entry.protected,
      invalidRetained: acc.invalidRetained + entry.invalidRetained,
    }), { expired: 0, retained: 0, protected: 0, invalidRetained: 0 });
    if (sums.expired !== manifest.counts.expired) result.errors.push(`${name}: expired count does not match file rows`);
    if (sums.retained !== manifest.counts.retained) result.errors.push(`${name}: retained count does not match file rows`);
    if (sums.protected !== manifest.counts.activeSessionProtected) result.errors.push(`${name}: active-session-protected count does not match file rows`);
    if (sums.invalidRetained !== manifest.counts.invalidRetained) result.errors.push(`${name}: invalid-retained count does not match file rows`);
    if (manifest.counts.tombstones === 0) {
      if (manifest.tombstoneFile !== null || manifest.tombstoneSha256 !== null) result.errors.push(`${name}: zero-tombstone manifest names tombstone evidence`);
      continue;
    }
    if (manifest.tombstoneFile === null || manifest.tombstoneSha256 === null) {
      result.errors.push(`${name}: nonzero tombstone count lacks tombstone file/digest`);
      continue;
    }
    const tombstonePath = path.join(telemetryTombstonesDir(commonGitDir), manifest.tombstoneFile);
    let tombstoneText: string;
    try {
      tombstoneText = await io.readFile(tombstonePath);
    } catch (error) {
      result.errors.push(`${name}: tombstone file unreadable: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (sha256(tombstoneText) !== manifest.tombstoneSha256) result.errors.push(`${name}: tombstone file digest does not match manifest`);
    const lines = tombstoneText.split("\n").filter((line) => line !== "");
    if (lines.length !== manifest.counts.tombstones) result.errors.push(`${name}: tombstone line count ${lines.length} does not match manifest count ${manifest.counts.tombstones}`);
    for (const [index, line] of lines.entries()) {
      try {
        const tombstone = telemetryTombstoneSchema.safeParse(JSON.parse(line));
        if (!tombstone.success) result.errors.push(`${name}: tombstone line ${index + 1} is schema-invalid`);
        else if (tombstone.data.rotationId !== manifest.rotationId) result.errors.push(`${name}: tombstone line ${index + 1} does not belong to ${manifest.rotationId}`);
      } catch {
        result.errors.push(`${name}: tombstone line ${index + 1} is malformed JSON`);
      }
    }
  }
  // Orphan detection: every destructive retention-expired rotation recorded in
  // the tombstone directory must have a valid manifest. A rotation interrupted
  // between source rewrite and manifest write is evidence debt, never silent.
  try {
    const tombstoneEntries = await io.readdir(telemetryTombstonesDir(commonGitDir));
    for (const entry of tombstoneEntries) {
      if (!entry.name.endsWith(".jsonl")) continue;
      let text = "";
      try {
        text = await io.readFile(path.join(telemetryTombstonesDir(commonGitDir), entry.name));
      } catch {
        result.errors.push(`${entry.name}: tombstone file unreadable during orphan scan`);
        continue;
      }
      const manifestByRotation = new Map(result.manifests.map((manifest) => [manifest.rotationId, manifest]));
      for (const line of text.split("\n").filter((line) => line !== "")) {
        try {
          const tombstone = telemetryTombstoneSchema.safeParse(JSON.parse(line));
          if (!tombstone.success || tombstone.data.rotationId === undefined) continue;
          const linked = manifestByRotation.get(tombstone.data.rotationId);
          if (linked === undefined) {
            if (tombstone.data.action === "retention-expired") result.errors.push(`${entry.name}: destructive rotation ${tombstone.data.rotationId} has no valid retention manifest (interrupted or incomplete rotation)`);
            continue;
          }
          // Reverse linkage: a manifested rotation's tombstones must live in the
          // exact batch file the manifest references — a tombstone borrowing the
          // rotationId in any other file is evidence tampering, not linkage.
          if (linked.tombstoneFile !== entry.name) {
            result.errors.push(`${entry.name}: tombstone claims rotation ${tombstone.data.rotationId} outside its manifested batch file ${linked.tombstoneFile ?? "none"}`);
          }
        } catch {
          // malformed lines are reported by the manifest-linked scan above when referenced
        }
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.errors.push(`tombstone directory unreadable during orphan scan: ${error instanceof Error ? error.message : String(error)}`);
  }
  return result;
}

/**
 * Plan and execute tiered retention. The function itself is deliberately
 * synchronous-critical-section agnostic: production callers wrap it in the
 * repository lock, while tests may invoke it directly. Every file rewrite is
 * atomic through WorkspaceIO; source lines are deleted only after their exact
 * tombstone batch is durably and idempotently present.
 */
/**
 * Reconstruct retention manifests for rotations interrupted between source
 * rewrite and manifest write. Counts are recovered honestly: expired/protected
 * from the rotation's own tombstones, retained/invalidRetained from the current
 * post-rewrite source lines minus the still-present protected events.
 */
export async function resumeIncompleteTelemetryRotations(io: WorkspaceIO, commonGitDir: string): Promise<string[]> {
  const validation = await validateTelemetryRetentionManifests(io, commonGitDir);
  const orphaned = new Set<string>();
  for (const error of validation.errors) {
    const match = /destructive rotation (\S+) has no valid retention manifest/.exec(error);
    if (match?.[1] !== undefined) orphaned.add(match[1]);
  }
  const resumed: string[] = [];
  const existingTombstones = await readTelemetryTombstones(io, commonGitDir);
  for (const rotationId of [...orphaned].sort()) {
    const rotationTombstones = existingTombstones.tombstones.filter((tombstone) => tombstone.rotationId === rotationId);
    const expiredByFile = new Map<string, number>();
    const protectedByFile = new Map<string, number>();
    for (const tombstone of rotationTombstones) {
      if (tombstone.action === "retention-expired") expiredByFile.set(tombstone.source.file, (expiredByFile.get(tombstone.source.file) ?? 0) + 1);
      if (tombstone.action === "active-session-protected") protectedByFile.set(tombstone.source.file, (protectedByFile.get(tombstone.source.file) ?? 0) + 1);
    }
    const files: Array<{ partition: "raw" | "migrated"; file: string; expired: number; retained: number; protected: number; invalidRetained: number }> = [];
    // Every file represented by the rotation's tombstones — including files
    // whose only tombstones are active-session protections — must appear in the
    // reconstructed manifest, or the per-file rows never sum to the totals.
    const representedFiles = new Set<string>([...expiredByFile.keys(), ...protectedByFile.keys()]);
    for (const file of [...representedFiles].sort()) {
      const expired = expiredByFile.get(file) ?? 0;
      const partition = file.startsWith("migrated/") ? "migrated" as const : "raw" as const;
      const fileName = file.replace(/^migrated\//, "");
      // Exact source identities: tombstoned lines match by line digest with
      // multiplicity, never by eventId alone — a distinct record sharing an
      // eventId must survive recovery.
      const pendingDigests = new Map<string, number>();
      for (const tombstone of rotationTombstones) {
        if (tombstone.action === "retention-expired" && tombstone.source.file === file) {
          pendingDigests.set(tombstone.source.sha256, (pendingDigests.get(tombstone.source.sha256) ?? 0) + 1);
        }
      }
      let validLines = 0;
      let invalidLines = 0;
      let completedExpired = 0;
      const sourcePath = path.join(partition === "migrated" ? telemetryMigratedEventsDir(commonGitDir) : telemetryEventsDir(commonGitDir), fileName);
      if (!(await io.exists(sourcePath))) {
        // absent source: the tombstoned lines are gone by definition — deletion
        // is complete and counts degrade to what the tombstones prove
      } else {
        try {
          const text = await io.readFile(sourcePath);
          const remaining: string[] = [];
          for (const line of text.split("\n").filter((line) => line !== "")) {
            const digest = sha256(line);
            const pending = pendingDigests.get(digest) ?? 0;
            if (pending > 0) {
              pendingDigests.set(digest, pending - 1);
              completedExpired += 1;
              continue;
            }
            remaining.push(line);
            try {
              const parsed = telemetryEventSchema.safeParse(JSON.parse(line));
              if (parsed.success) validLines += 1; else invalidLines += 1;
            } catch {
              invalidLines += 1;
            }
          }
          // Complete the crash-interrupted deletion the tombstones already
          // authorize before certifying it in the reconstructed manifest —
          // otherwise the next rotation reproduces the deterministic rotationId
          // over the unrewritten sources and overwrites this manifest with an
          // empty-batch one, destroying the batch linkage.
          if (completedExpired > 0) {
            await io.writeFile(sourcePath, remaining.join("\n") + (remaining.length === 0 ? "" : "\n"));
          }
        } catch (error) {
          if (completedExpired > 0 || [...pendingDigests.values()].some((count) => count > 0)) {
            throw new Error(`crash recovery cannot complete the authorized deletion for ${file}: ${error instanceof Error ? error.message : String(error)}`);
          }
          // unreadable source with nothing pending deletion: counts degrade to what tombstones prove
        }
      }
      const protectedCount = protectedByFile.get(file) ?? 0;
      files.push({
        partition,
        file: fileName,
        expired,
        retained: Math.max(0, validLines - protectedCount),
        protected: protectedCount,
        invalidRetained: invalidLines,
      });
    }
    const counts = files.reduce((acc, row) => ({
      expired: acc.expired + row.expired,
      retained: acc.retained + row.retained,
      activeSessionProtected: acc.activeSessionProtected + row.protected,
      invalidRetained: acc.invalidRetained + row.invalidRetained,
      tombstones: acc.tombstones,
    }), { expired: 0, retained: 0, activeSessionProtected: 0, invalidRetained: 0, tombstones: rotationTombstones.length });
    const tombstoneFile = `${rotationId}.jsonl`;
    let tombstoneSha256: string | null = null;
    try {
      tombstoneSha256 = sha256(await io.readFile(path.join(telemetryTombstonesDir(commonGitDir), tombstoneFile)));
    } catch {
      tombstoneSha256 = null;
    }
    const manifest = {
      schema: TELEMETRY_RETENTION_SCHEMA,
      rotationId,
      createdAt: new Date().toISOString(),
      dryRun: false as const,
      resumed: true as const,
      policy: { highFrequencyDays: TELEMETRY_HIGH_FREQUENCY_RETENTION_DAYS, lifecycleDays: TELEMETRY_LIFECYCLE_RETENTION_DAYS, curatedAggregates: "long-lived" as const },
      counts: {
        expired: counts.expired,
        retained: counts.retained,
        activeSessionProtected: counts.activeSessionProtected,
        invalidRetained: counts.invalidRetained,
        tombstones: counts.tombstones,
      },
      files,
      tombstoneFile,
      tombstoneSha256,
    };
    await io.mkdir(telemetryRetentionDir(commonGitDir));
    await io.writeFile(path.join(telemetryRetentionDir(commonGitDir), `${rotationId}.yaml`), stringifyYaml(manifest));
    resumed.push(rotationId);
  }
  return resumed;
}

export async function rotateTelemetryEvidence(
  io: WorkspaceIO,
  commonGitDir: string,
  options: {
    now?: Date;
    dryRun?: boolean;
    activeSessionIds?: ReadonlySet<string>;
    highFrequencyDays?: number;
    lifecycleDays?: number;
  } = {},
): Promise<TelemetryRotationResult> {
  const now = options.now ?? new Date();
  const dryRun = options.dryRun === true;
  const highFrequencyDays = options.highFrequencyDays ?? TELEMETRY_HIGH_FREQUENCY_RETENTION_DAYS;
  const lifecycleDays = options.lifecycleDays ?? TELEMETRY_LIFECYCLE_RETENTION_DAYS;
  // Retention windows are validated before anything is scanned, tombstoned, or
  // rewritten: a nonpositive window would expire every line in the store, so
  // it must never reach the destructive path and fail only in post-hoc schema
  // checks.
  if (!Number.isInteger(highFrequencyDays) || highFrequencyDays <= 0 || !Number.isInteger(lifecycleDays) || lifecycleDays <= 0) {
    throw new Error(`retention windows must be positive integers (highFrequencyDays=${highFrequencyDays}, lifecycleDays=${lifecycleDays})`);
  }
  const activeSessionIds = options.activeSessionIds ?? new Set<string>();
  const errors: string[] = [];
  if (!dryRun) {
    // Resume crash-interrupted rotations before planning anew: orphaned
    // destructive tombstones must gain their reconstructed manifests first,
    // so validation never carries permanent unrecoverable evidence debt.
    await resumeIncompleteTelemetryRotations(io, commonGitDir);
  }
  const existingTombstones = await readTelemetryTombstones(io, commonGitDir);
  errors.push(...existingTombstones.errors.map((message) => `tombstones: ${message}`));
  const protectedKeys = new Set(existingTombstones.tombstones.filter((tombstone) => tombstone.action === "active-session-protected").map((tombstone) => telemetrySourceKey(tombstone.source.file, tombstone.source.line, tombstone.source.sha256)));
  const expiredKeys = new Set(existingTombstones.tombstones.filter((tombstone) => tombstone.action === "retention-expired").map((tombstone) => telemetrySourceKey(tombstone.source.file, tombstone.source.line, tombstone.source.sha256)));
  const tombstones: TelemetryTombstone[] = [];
  const fileReports: Array<{ partition: "raw" | "migrated"; file: string; expired: number; retained: number; protected: number; invalidRetained: number }> = [];
  const rewrites: Array<{ dir: string; file: string; content: string; expired: number }> = [];
  const sourceSnapshots: Array<{ partition: string; file: string; sha256: string; lines: number }> = [];
  let filesScanned = 0;
  let linesScanned = 0;
  let expiredTotal = 0;
  let retainedTotal = 0;
  let protectedTotal = 0;
  let invalidTotal = 0;

  for (const [partition, dir] of [["raw", telemetryEventsDir(commonGitDir)], ["migrated", telemetryMigratedEventsDir(commonGitDir)]] as const) {
    const read = await readTelemetryEventRecordsFromDir(io, dir);
    errors.push(...read.errors.map((message) => `${partition}: ${message}`));
    sourceSnapshots.push(...read.sourceFiles.map((file) => ({ partition, ...file })));
    const byFile = new Map<string, TelemetryEventRecord[]>();
    for (const record of read.records) byFile.set(record.file, [...(byFile.get(record.file) ?? []), record]);
    for (const [file, records] of [...byFile.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      filesScanned += 1;
      linesScanned += records.length;
      const retainedRecords: TelemetryEventRecord[] = [];
      let expired = 0;
      let protectedCount = 0;
      let invalidRetained = 0;
      for (const record of records) {
        const key = telemetrySourceKey(record.file, record.line, record.sha256);
        if (record.event === undefined) {
          retainedRecords.push(record);
          invalidRetained += 1;
          continue;
        }
        if (record.event.sessionId !== undefined && activeSessionIds.has(record.event.sessionId)) {
          retainedRecords.push(record);
          protectedCount += 1;
          if (!protectedKeys.has(key) && !tombstones.some((tombstone) => telemetrySourceKey(tombstone.source.file, tombstone.source.line, tombstone.source.sha256) === key)) {
            tombstones.push({
              schema: "forge/telemetry-tombstone@1",
              tombstoneId: deterministicTombstoneId("active-session-protected", key),
              at: now.toISOString(),
              action: "active-session-protected",
              reasonClass: "active-session",
              source: { file: record.file, line: record.line, sha256: record.sha256, eventId: record.event.eventId },
              provenance: { command: "telemetry.rotate", nonDestructive: true },
            });
          }
          continue;
        }
        const age = now.getTime() - Date.parse(record.event.at);
        if (Number.isFinite(age) && age > expiryMs(record.event.kind, highFrequencyDays, lifecycleDays)) {
          expired += 1;
          if (!expiredKeys.has(key)) {
            tombstones.push({
              schema: "forge/telemetry-tombstone@1",
              tombstoneId: deterministicTombstoneId("retention-expired", key),
              at: now.toISOString(),
              action: "retention-expired",
              reasonClass: "retention-policy",
              source: { file: record.file, line: record.line, sha256: record.sha256, eventId: record.event.eventId },
              provenance: { command: "telemetry.rotate", nonDestructive: false },
            });
          }
          continue;
        }
        retainedRecords.push(record);
      }
      expiredTotal += expired;
      retainedTotal += retainedRecords.length;
      protectedTotal += protectedCount;
      invalidTotal += invalidRetained;
      fileReports.push({ partition, file, expired, retained: retainedRecords.length, protected: protectedCount, invalidRetained });
      if (expired > 0) {
        rewrites.push({
          dir,
          file,
          expired,
          content: retainedRecords.map((record) => record.text).join("\n") + (retainedRecords.length === 0 ? "" : "\n"),
        });
      }
    }
  }

  const fingerprint = sha256(JSON.stringify({
    date: now.toISOString().slice(0, 10),
    policy: { highFrequencyDays, lifecycleDays },
    activeSessionIds: [...activeSessionIds].sort(),
    sources: sourceSnapshots,
    files: fileReports,
  })).slice(0, 12);
  const rotationId = `rotation-${now.toISOString().slice(0, 10)}-${fingerprint}`;
  for (const tombstone of tombstones) tombstone.rotationId = rotationId;
  const result: TelemetryRotationResult = {
    rotationId,
    dryRun,
    filesScanned,
    linesScanned,
    expired: expiredTotal,
    retained: retainedTotal,
    activeSessionProtected: protectedTotal,
    invalidRetained: invalidTotal,
    tombstones: tombstones.length,
    errors,
  };
  if (dryRun || errors.length > 0) return result;

  const tombstoneText = tombstones.map((tombstone) => JSON.stringify(tombstone)).join("\n") + (tombstones.length === 0 ? "" : "\n");
  const tombstoneFile = tombstones.length === 0 ? null : `${rotationId}.jsonl`;
  if (tombstones.length > 0 && tombstoneFile !== null) {
    const tombstonePath = path.join(telemetryTombstonesDir(commonGitDir), tombstoneFile);
    if (await io.exists(tombstonePath)) {
      const existing = await io.readFile(tombstonePath);
      if (existing !== tombstoneText) {
        result.errors.push(`retention tombstone batch collision with different content: ${tombstoneFile}`);
        return result;
      }
    } else {
      await io.writeFileExclusive(tombstonePath, tombstoneText);
    }
  }

  for (const rewrite of rewrites) {
    await io.writeFile(path.join(rewrite.dir, rewrite.file), rewrite.content);
  }

  const manifestPath = path.join(telemetryRetentionDir(commonGitDir), `${rotationId}.yaml`);
  const manifest = {
    schema: TELEMETRY_RETENTION_SCHEMA,
    rotationId,
    createdAt: now.toISOString(),
    dryRun: false,
    policy: { highFrequencyDays, lifecycleDays, curatedAggregates: "long-lived" as const },
    counts: {
      filesScanned,
      linesScanned,
      expired: expiredTotal,
      retained: retainedTotal,
      activeSessionProtected: protectedTotal,
      invalidRetained: invalidTotal,
      tombstones: tombstones.length,
    },
    files: fileReports,
    tombstoneFile,
    tombstoneSha256: tombstones.length === 0 ? null : sha256(tombstoneText),
  };
  const validated = telemetryRetentionManifestSchema.safeParse(manifest);
  if (!validated.success) {
    result.errors.push(`retention manifest schema validation failed: ${validated.error.issues[0]?.message ?? "invalid manifest"}`);
    return result;
  }
  await io.writeFile(manifestPath, stringifyYaml(validated.data));
  result.manifestPath = manifestPath;
  return result;
}
