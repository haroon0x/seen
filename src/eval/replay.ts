/**
 * Deterministic replay for raw UIA journal frames.
 *
 * The replay builds a throwaway SEEN_HOME and database, freezes the clock at
 * each frame's capture timestamp, feeds the frame through the real
 * ingestFrame write path, and records which snapshot every frame landed in.
 *
 * The partition JSONL is the unit of comparison: same journal + same order must
 * produce a byte-identical file, so the report carries replay-canonical
 * snapshot ids (`snap-0001`) instead of the random database ids.
 *
 * Run: bun src/eval/replay.ts --journal <raw-frames.jsonl> --out <dir>
 */

import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DB } from "../db";
import { closeDb, openDb } from "../db";
import { loadConfig, type SeenConfig } from "../config";
import { ingestFrame } from "../memory/ingest";
import { isSelfCaptureMetadata } from "../memory/self";
import { surfaceFor } from "../core/util";
import { frameIdFor, resolveFrame, type RawJournalRow } from "./rawframe";

export interface ReplayConfigPatch {
  capture?: Partial<SeenConfig["capture"]>;
  redactionEnabled?: boolean;
}

export type ReplayOrder = "file" | "shuffle";
export type DuplicateMode = "none" | "each";
export type FrameSource = "raw" | "recorded";

export interface ReplayOptions {
  rows: RawJournalRow[];
  frameSource?: FrameSource;
  order?: ReplayOrder;
  shuffleSeed?: number;
  duplicates?: DuplicateMode;
  configPatch?: ReplayConfigPatch;
  /** Caller-provided temp home; when omitted a fresh one is created. */
  home?: string;
  keepHome?: boolean;
}

export interface PartitionRow {
  replayIndex: number;
  sourceIndex: number;
  duplicate: boolean;
  frameId: string;
  surface: string;
  app: string;
  capturedAt: number;
  status: "inserted" | "updated" | "ignored";
  ignoredReason: string | null;
  snapshotId: string | null;
  sightingCount: number;
  durationS: number;
  redactions: number;
}

export interface ReplaySummary {
  mode: {
    order: ReplayOrder;
    shuffleSeed: number | null;
    duplicates: DuplicateMode;
    frameSource: FrameSource;
    recordedFrameMismatches: number;
  };
  frames: {
    total: number;
    inserted: number;
    updated: number;
    ignored: number;
    ignoredByReason: Record<string, number>;
  };
  snapshots: {
    distinct: number;
    screenRows: number;
    sightings: number;
    sightingsPerScreen: number;
  };
  duplicates: { exactGroups: number; duplicateRows: number; duplicateRate: number };
  selfCapture: { rows: number; rate: number };
  timeline: { framesChecked: number; hoursMatched: number; hourAccuracy: number };
  surfaces: Array<{ surface: string; frames: number; snapshots: number }>;
}

export interface SnapshotExportRow {
  snapshotId: string;
  surface: string;
  app: string;
  windowTitle: string;
  url: string | null;
  domain: string | null;
  capturedAt: number;
  lastSeenAt: number;
  durationS: number;
  sightingCount: number;
  content: string;
  body: string;
  focusedName: string | null;
  focusedRole: string | null;
  focusedPath: string[];
  sensitive: boolean;
}

export interface ActivityExportRow {
  snapshotId: string;
  hourTs: number;
  firstSeenAt: number;
  lastSeenAt: number;
  seconds: number;
  sightings: number;
}

export interface ReplayResult {
  partition: PartitionRow[];
  partitionJsonl: string;
  partitionSha256: string;
  summary: ReplaySummary;
  summaryJson: string;
  snapshots: SnapshotExportRow[];
  activity: ActivityExportRow[];
  framesResolved: Array<{
    replayIndex: number;
    sourceIndex: number;
    frameId: string;
    surface: string;
    capturedAt: number;
    recordedMatch: boolean | null;
    recordedDiff: string[];
  }>;
  latency: { samples: number; p50: number; p95: number; max: number };
  home: string;
  dbPath: string;
}

export function applyConfigPatch(config: SeenConfig, patch?: ReplayConfigPatch): SeenConfig {
  if (!patch) return config;
  return {
    ...config,
    redactionEnabled: patch.redactionEnabled ?? config.redactionEnabled,
    capture: { ...config.capture, ...(patch.capture ?? {}) },
  };
}

/** Deterministic PRNG so shuffles are reproducible across runs and machines. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffled<T>(items: T[], seed: number): T[] {
  const out = [...items];
  const random = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const a = out[i];
    const b = out[j];
    if (a === undefined || b === undefined) continue;
    out[i] = b;
    out[j] = a;
  }
  return out;
}

interface PlanEntry {
  sourceIndex: number;
  duplicate: boolean;
}

export function replayPlan(options: ReplayOptions): PlanEntry[] {
  const base = options.rows.map((_, index) => ({ sourceIndex: index, duplicate: false }));
  const ordered = options.order === "shuffle" ? shuffled(base, options.shuffleSeed ?? 1) : base;
  if (options.duplicates !== "each") return ordered;
  const withDuplicates: PlanEntry[] = [];
  for (const entry of ordered) {
    withDuplicates.push(entry);
    withDuplicates.push({ sourceIndex: entry.sourceIndex, duplicate: true });
  }
  return withDuplicates;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round((sorted[index] ?? 0) * 1000) / 1000;
}

function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function jsonLine(value: unknown): string {
  return JSON.stringify(value);
}

function sleepSyncMs(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // Synchronous sleep is only a retry pause; removal can proceed without it.
  }
}

/**
 * Remove a temp home, retrying on Windows while SQLite handles settle.
 *
 * Callers close their database before calling this. On Windows a closed Bun
 * SQLite database does not always release its file at once: prepared
 * statements that fell out of the query cache can keep the connection alive
 * until they are collected, and Windows refuses to delete a directory whose
 * database file is still open (EBUSY). Forcing a GC cycle finalizes those
 * unreachable statements, and the bounded retry covers a handle that is
 * still closing. POSIX removal succeeds on the first attempt, as before.
 */
export function removeTempHome(path: string): void {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (error) {
      lastError = error;
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== "win32" || (code !== "EBUSY" && code !== "EPERM" && code !== "EACCES")) {
        throw error;
      }
      const bun = (globalThis as { Bun?: { gc?: (force: boolean) => unknown } }).Bun;
      try {
        bun?.gc?.(true);
      } catch {
        // GC is best effort; the retry below still applies.
      }
      sleepSyncMs(50 * (attempt + 1));
    }
  }
  throw lastError;
}

export function runReplay(options: ReplayOptions): ReplayResult {
  const rows = options.rows;
  if (rows.length === 0) throw new Error("replay needs at least one raw journal row");
  const frameSource: FrameSource = options.frameSource ?? "raw";
  const order: ReplayOrder = options.order ?? "file";
  const duplicates: DuplicateMode = options.duplicates ?? "none";
  const shuffleSeed = order === "shuffle" ? (options.shuffleSeed ?? 1) : null;
  const ownsHome = !options.home;
  const home = options.home ?? mkdtempSync(join(tmpdir(), "seen-eval-replay-"));
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);

  const previousHome = process.env.SEEN_HOME;
  process.env.SEEN_HOME = home;
  let db: DB | null = null;
  try {
    const config = applyConfigPatch(loadConfig(), options.configPatch);
    const dbFile = join(home, "seen.db");
    db = openDb(dbFile);

    const plan = replayPlan({ ...options, order, shuffleSeed: shuffleSeed ?? 1, duplicates });
    const canonicalIds = new Map<string, string>();
    const partition: PartitionRow[] = [];
    const framesResolved: ReplayResult["framesResolved"] = [];
    const latencies: number[] = [];
    let recordedFrameMismatches = 0;

    for (let replayIndex = 0; replayIndex < plan.length; replayIndex += 1) {
      const entry = plan[replayIndex];
      if (!entry) continue;
      const row = rows[entry.sourceIndex];
      if (!row) continue;
      const resolved = resolveFrame(row, { frameSource });
      const frame = resolved.frame;
      const now = frame.capturedAt ?? row.capturedAt;
      const surfaceLabel = surfaceFor(
        typeof frame.app === "string" && frame.app.trim() ? frame.app : "Unknown",
        typeof frame.domain === "string" ? frame.domain : null,
      );
      if (resolved.recordedMatch === false) recordedFrameMismatches += 1;
      framesResolved.push({
        replayIndex,
        sourceIndex: entry.sourceIndex,
        frameId: frameIdFor(row, entry.sourceIndex),
        surface: surfaceLabel,
        capturedAt: now,
        recordedMatch: resolved.recordedMatch,
        recordedDiff: resolved.recordedDiff,
      });

      const startedAt = performance.now();
      const result = ingestFrame(db, config, frame, { now, clientId: "eval-replay" });
      latencies.push(performance.now() - startedAt);

      let canonical: string | null = null;
      if (result.frameId) {
        let assigned = canonicalIds.get(result.frameId);
        if (!assigned) {
          assigned = `snap-${String(canonicalIds.size + 1).padStart(4, "0")}`;
          canonicalIds.set(result.frameId, assigned);
        }
        canonical = assigned;
      }
      const status: PartitionRow["status"] = result.ignored
        ? "ignored"
        : result.inserted
          ? "inserted"
          : "updated";
      partition.push({
        replayIndex,
        sourceIndex: entry.sourceIndex,
        duplicate: entry.duplicate,
        frameId: frameIdFor(row, entry.sourceIndex),
        surface: surfaceLabel,
        app: typeof frame.app === "string" && frame.app ? frame.app : "Unknown",
        capturedAt: now,
        status,
        ignoredReason: result.ignored ?? null,
        snapshotId: canonical,
        sightingCount: result.sightingCount,
        durationS: result.durationS,
        redactions: result.redactions,
      });
    }

    const snapshots = exportSnapshots(db, canonicalIds);
    const activity = exportActivity(db, canonicalIds);
    const summary = buildSummary(partition, snapshots, activity, config, {
      order,
      shuffleSeed,
      duplicates,
      frameSource,
      recordedFrameMismatches,
    });
    const partitionJsonl = partition.map(jsonLine).join("\n") + (partition.length ? "\n" : "");
    const sortedLatencies = [...latencies].sort((a, b) => a - b);

    return {
      partition,
      partitionJsonl,
      partitionSha256: hashText(partitionJsonl),
      summary,
      summaryJson: `${JSON.stringify(summary, null, 2)}\n`,
      snapshots,
      activity,
      framesResolved,
      latency: {
        samples: latencies.length,
        p50: percentile(sortedLatencies, 50),
        p95: percentile(sortedLatencies, 95),
        max: Math.round((sortedLatencies[sortedLatencies.length - 1] ?? 0) * 1000) / 1000,
      },
      home,
      dbPath: join(home, "seen.db"),
    };
  } finally {
    if (db) closeDb(db);
    // Drop the last reference before removal so unreachable SQLite
    // statements can be collected on Windows (see removeTempHome).
    db = null;
    if (previousHome === undefined) delete process.env.SEEN_HOME;
    else process.env.SEEN_HOME = previousHome;
    if (ownsHome && !options.keepHome) removeTempHome(home);
  }
}

function exportSnapshots(db: DB, canonicalIds: Map<string, string>): SnapshotExportRow[] {
  const rows = db.query("SELECT * FROM frames ORDER BY rowid ASC").all() as Record<string, unknown>[];
  const out: SnapshotExportRow[] = [];
  for (const row of rows) {
    const dbId = String(row.frame_id);
    const canonical = canonicalIds.get(dbId);
    if (!canonical) continue;
    let focusedPath: string[] = [];
    const rawPath = row.focused_path;
    if (typeof rawPath === "string" && rawPath) {
      try {
        const parsed = JSON.parse(rawPath) as unknown;
        if (Array.isArray(parsed)) {
          focusedPath = parsed.filter((item): item is string => typeof item === "string");
        }
      } catch {
        focusedPath = [];
      }
    }
    out.push({
      snapshotId: canonical,
      surface: String(row.surface ?? ""),
      app: String(row.app ?? ""),
      windowTitle: String(row.window_title ?? ""),
      url: (row.url as string | null) ?? null,
      domain: (row.domain as string | null) ?? null,
      capturedAt: Number(row.captured_at ?? 0),
      lastSeenAt: Number(row.last_seen_at ?? 0),
      durationS: Number(row.duration_s ?? 0),
      sightingCount: Number(row.sighting_count ?? 0),
      content: String(row.content ?? ""),
      body: String(row.body ?? ""),
      focusedName: (row.focused_name as string | null) ?? null,
      focusedRole: (row.focused_role as string | null) ?? null,
      focusedPath,
      sensitive: Number(row.sensitive ?? 0) === 1,
    });
  }
  return out;
}

function exportActivity(db: DB, canonicalIds: Map<string, string>): ActivityExportRow[] {
  const rows = db
    .query("SELECT * FROM activity_events ORDER BY hour_ts ASC, frame_id ASC")
    .all() as Record<string, unknown>[];
  const out: ActivityExportRow[] = [];
  for (const row of rows) {
    const canonical = canonicalIds.get(String(row.frame_id));
    if (!canonical) continue;
    out.push({
      snapshotId: canonical,
      hourTs: Number(row.hour_ts ?? 0),
      firstSeenAt: Number(row.first_seen_at ?? 0),
      lastSeenAt: Number(row.last_seen_at ?? 0),
      seconds: Number(row.seconds ?? 0),
      sightings: Number(row.sightings ?? 0),
    });
  }
  return out;
}

function buildSummary(
  partition: PartitionRow[],
  snapshots: SnapshotExportRow[],
  activity: ActivityExportRow[],
  config: SeenConfig,
  mode: ReplaySummary["mode"],
): ReplaySummary {
  const frames = { total: partition.length, inserted: 0, updated: 0, ignored: 0 };
  const ignoredByReason: Record<string, number> = {};
  const framesBySurface = new Map<string, number>();
  for (const row of partition) {
    if (row.status === "inserted") frames.inserted += 1;
    else if (row.status === "updated") frames.updated += 1;
    else {
      frames.ignored += 1;
      const reason = row.ignoredReason ?? "unknown";
      ignoredByReason[reason] = (ignoredByReason[reason] ?? 0) + 1;
    }
    framesBySurface.set(row.surface, (framesBySurface.get(row.surface) ?? 0) + 1);
  }

  const screenRows = snapshots.filter((row) => row.app !== "Seen");
  const sightings = screenRows.reduce((sum, row) => sum + row.sightingCount, 0);
  const bySurfaceContent = new Map<string, number>();
  for (const row of screenRows) {
    const key = `${row.surface}\u001f${row.content}`;
    bySurfaceContent.set(key, (bySurfaceContent.get(key) ?? 0) + 1);
  }
  let exactGroups = 0;
  let duplicateRows = 0;
  for (const count of bySurfaceContent.values()) {
    if (count > 1) {
      exactGroups += 1;
      duplicateRows += count - 1;
    }
  }

  const selfCaptured = screenRows.filter((row) =>
    isSelfCaptureMetadata(row.url, row.windowTitle, config.port),
  ).length;

  // A frame's sighting must be credited to the hour of its frozen clock.
  const hoursBySnapshot = new Map<string, Set<number>>();
  for (const event of activity) {
    let set = hoursBySnapshot.get(event.snapshotId);
    if (!set) {
      set = new Set<number>();
      hoursBySnapshot.set(event.snapshotId, set);
    }
    set.add(event.hourTs);
  }
  let framesChecked = 0;
  let hoursMatched = 0;
  for (const row of partition) {
    if (row.status === "ignored" || !row.snapshotId) continue;
    framesChecked += 1;
    const expected = Math.floor(row.capturedAt / 3600) * 3600;
    if (hoursBySnapshot.get(row.snapshotId)?.has(expected)) hoursMatched += 1;
  }

  const surfaceRows: ReplaySummary["surfaces"] = [];
  const surfaces = [...new Set(partition.map((row) => row.surface))].sort((a, b) => a.localeCompare(b));
  for (const surface of surfaces) {
    surfaceRows.push({
      surface,
      frames: framesBySurface.get(surface) ?? 0,
      snapshots: screenRows.filter((row) => row.surface === surface).length,
    });
  }

  return {
    mode,
    frames: { ...frames, ignoredByReason },
    snapshots: {
      distinct: snapshots.length,
      screenRows: screenRows.length,
      sightings,
      sightingsPerScreen: screenRows.length ? Math.round((sightings / screenRows.length) * 10) / 10 : 0,
    },
    duplicates: {
      exactGroups,
      duplicateRows,
      duplicateRate: screenRows.length ? Math.round((duplicateRows / screenRows.length) * 10000) / 10000 : 0,
    },
    selfCapture: {
      rows: selfCaptured,
      rate: snapshots.length ? Math.round((selfCaptured / snapshots.length) * 10000) / 10000 : 0,
    },
    timeline: {
      framesChecked,
      hoursMatched,
      hourAccuracy: framesChecked ? Math.round((hoursMatched / framesChecked) * 10000) / 10000 : 0,
    },
    surfaces: surfaceRows,
  };
}

// ------------------------------------------------------------------- CLI

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg || !arg.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[arg.slice(2)] = next;
      i += 1;
    } else {
      out[arg.slice(2)] = "true";
    }
  }
  return out;
}

function writePrivate(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, content, { mode: 0o600 });
  chmodSync(path, 0o600);
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  const journal = args.journal;
  const out = args.out;
  if (!journal || !out) {
    console.error("usage: bun src/eval/replay.ts --journal <raw-frames.jsonl> --out <dir> [--order file|shuffle] [--seed N] [--duplicates none|each] [--frames raw|recorded]");
    process.exit(2);
  }
  try {
    // Parsed here as well so the CLI works before capture-driver metadata exists.
    const rows = (await import("./rawframe")).readRawJournal(journal);
    const order = args.order === "shuffle" ? "shuffle" : "file";
    const seed = args.seed ? Number(args.seed) : 1;
    const duplicates = args.duplicates === "each" ? "each" : "none";
    const frameSource = args.frames === "recorded" ? "recorded" : "raw";
    mkdirSync(out, { recursive: true, mode: 0o700 });
    chmodSync(out, 0o700);
    const result = runReplay({
      rows,
      order,
      shuffleSeed: seed,
      duplicates,
      frameSource,
      home: join(out, "db"),
      keepHome: true,
    });
    writePrivate(join(out, "partition.jsonl"), result.partitionJsonl);
    writePrivate(join(out, "summary.json"), result.summaryJson);
    writePrivate(
      join(out, "snapshots.jsonl"),
      result.snapshots.map(jsonLine).join("\n") + (result.snapshots.length ? "\n" : ""),
    );
    writePrivate(
      join(out, "activity.jsonl"),
      result.activity.map(jsonLine).join("\n") + (result.activity.length ? "\n" : ""),
    );
    writePrivate(
      join(out, "frames-resolved.jsonl"),
      result.framesResolved.map(jsonLine).join("\n") + (result.framesResolved.length ? "\n" : ""),
    );
    writePrivate(join(out, "latency.json"), `${JSON.stringify(result.latency, null, 2)}\n`);
    const fidelity = {
      recordedFrameMismatches: result.summary.mode.recordedFrameMismatches,
      mismatchSamples: result.framesResolved
        .filter((frame) => frame.recordedMatch === false)
        .slice(0, 10)
        .map((frame) => ({ frameId: frame.frameId, diff: frame.recordedDiff })),
    };
    writePrivate(join(out, "frame-fidelity.json"), `${JSON.stringify(fidelity, null, 2)}\n`);

    const s = result.summary;
    console.log(
      `replay: ${s.frames.total} frames -> ${s.snapshots.distinct} snapshots ` +
        `(inserted ${s.frames.inserted}, updated ${s.frames.updated}, ignored ${s.frames.ignored})`,
    );
    console.log(`partition sha256: ${result.partitionSha256}`);
    console.log(
      `duplicate rows ${s.duplicates.duplicateRows}, self-captured ${s.selfCapture.rows}, ` +
        `timeline hour accuracy ${s.timeline.hourAccuracy}, ingest p95 ${result.latency.p95}ms`,
    );
    console.log(`recorded-frame mismatches: ${s.mode.recordedFrameMismatches}`);
    if (s.mode.recordedFrameMismatches > 0) {
      console.error("frame rebuild does not match the recorded agent frame; see frame-fidelity.json");
      process.exit(1);
    }
  } catch (error) {
    console.error(`replay failed: ${(error as Error).message}`);
    process.exit(1);
  }
}
