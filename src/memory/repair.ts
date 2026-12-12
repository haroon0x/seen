/**
 * One-off repair for rows written before the dedupe fixes.
 *
 * Groups exact `(surface, content)` duplicates, keeps one row, sums their dwell
 * time and sightings, rewrites every frame citation we own, and deletes the
 * rest. It is deliberately conservative: near-duplicates with different stored
 * text are left alone.
 */

import type { DB } from "../db";
import { sha256Hex } from "../core/util";
import { isSelfCaptureMetadata } from "./self";

const HASH_SEPARATOR = "\u001f";

export interface PruneResult {
  rows: number;
  deleted: number;
  dryRun: boolean;
}

export interface DedupeResult {
  groups: number;
  duplicateRows: number;
  merged: number;
  deleted: number;
  dryRun: boolean;
}

interface FrameRow extends Record<string, unknown> {
  frame_id: string;
  content: string;
  surface: string;
  app: string;
  captured_at: number;
  last_seen_at: number;
  duration_s: number;
  sighting_count: number;
  body: string;
  window_title: string;
  url: string | null;
  domain: string | null;
  focused_name: string | null;
  focused_role: string | null;
  focused_path: string | null;
  trust: string;
  sensitive: number;
}

function rewriteScalar(db: DB, table: string, column: string, ids: Set<string>, canonical: string): number {
  if (ids.size === 0) return 0;
  const placeholders = [...ids].map(() => "?").join(",");
  const result = db
    .query(`UPDATE ${table} SET ${column} = ? WHERE ${column} IN (${placeholders})`)
    .run(canonical, ...ids);
  return Number(result.changes ?? 0);
}

function rewriteJsonIds(
  db: DB,
  table: string,
  idColumn: string,
  column: string,
  ids: Set<string>,
  canonical: string,
): number {
  if (ids.size === 0) return 0;
  const rows = db.query(`SELECT ${idColumn} AS id, ${column} AS value FROM ${table}`).all() as Array<{
    id: string;
    value: string | null;
  }>;
  let changed = 0;
  for (const row of rows) {
    if (!row.value || !row.value.includes("snap_")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.value);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    const next: string[] = [];
    let touched = false;
    for (const value of parsed) {
      if (typeof value !== "string") continue;
      const replacement = ids.has(value) ? canonical : value;
      if (replacement !== value) touched = true;
      if (!next.includes(replacement)) next.push(replacement);
    }
    if (!touched) continue;
    db.query(`UPDATE ${table} SET ${column} = ? WHERE ${idColumn} = ?`).run(JSON.stringify(next), row.id);
    changed += 1;
  }
  return changed;
}

function removeJsonIds(
  db: DB,
  table: string,
  idColumn: string,
  column: string,
  ids: Set<string>,
): number {
  if (ids.size === 0) return 0;
  const rows = db.query(`SELECT ${idColumn} AS id, ${column} AS value FROM ${table}`).all() as Array<{
    id: string;
    value: string | null;
  }>;
  let changed = 0;
  for (const row of rows) {
    if (!row.value || !row.value.includes("snap_")) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.value);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    const next = parsed.filter((value) => typeof value !== "string" || !ids.has(value));
    if (next.length === parsed.length) continue;
    db.query(`UPDATE ${table} SET ${column} = ? WHERE ${idColumn} = ?`).run(JSON.stringify(next), row.id);
    changed += 1;
  }
  return changed;
}

function mergeWorkingMemory(db: DB, ids: Set<string>, canonical: string): void {
  if (ids.size === 0) return;
  const placeholders = [...ids].map(() => "?").join(",");
  const rows = db
    .query(`SELECT frame_id, added_at, relevance FROM working_memory WHERE frame_id IN (${placeholders})`)
    .all(...ids) as Array<{ frame_id: string; added_at: number; relevance: number }>;
  if (rows.length === 0) return;
  db.query(`DELETE FROM working_memory WHERE frame_id IN (${placeholders})`).run(...ids);
  const addedAt = Math.min(...rows.map((row) => Number(row.added_at)));
  const relevance = Math.max(...rows.map((row) => Number(row.relevance)));
  db.query(
    "INSERT INTO working_memory(frame_id, added_at, relevance) VALUES (?, ?, ?) ON CONFLICT(frame_id) DO UPDATE SET relevance = MAX(relevance, excluded.relevance), added_at = MIN(added_at, excluded.added_at)",
  ).run(canonical, addedAt, relevance);
}

function mergeActivityEvents(db: DB, ids: Set<string>, canonical: string): void {
  if (ids.size === 0) return;
  const placeholders = [...ids].map(() => "?").join(",");
  const rows = db
    .query(
      `SELECT hour_ts, first_seen_at, last_seen_at, seconds, sightings
       FROM activity_events WHERE frame_id IN (${placeholders})`,
    )
    .all(...ids) as Array<{
    hour_ts: number;
    first_seen_at: number;
    last_seen_at: number;
    seconds: number;
    sightings: number;
  }>;
  if (rows.length === 0) return;
  const totals = new Map<number, { first: number; last: number; seconds: number; sightings: number }>();
  for (const row of rows) {
    const hour = Number(row.hour_ts);
    const acc = totals.get(hour) ?? { first: row.first_seen_at, last: row.last_seen_at, seconds: 0, sightings: 0 };
    acc.first = Math.min(acc.first, Number(row.first_seen_at));
    acc.last = Math.max(acc.last, Number(row.last_seen_at));
    acc.seconds += Number(row.seconds) || 0;
    acc.sightings += Number(row.sightings) || 0;
    totals.set(hour, acc);
  }
  db.query(`DELETE FROM activity_events WHERE frame_id IN (${placeholders})`).run(...ids);
  const upsert = db.query(
    `INSERT INTO activity_events(hour_ts, frame_id, first_seen_at, last_seen_at, seconds, sightings)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(hour_ts, frame_id) DO UPDATE SET
       first_seen_at = MIN(first_seen_at, excluded.first_seen_at),
       last_seen_at = MAX(last_seen_at, excluded.last_seen_at),
       seconds = seconds + excluded.seconds,
       sightings = sightings + excluded.sightings`,
  );
  for (const [hour, acc] of totals) {
    upsert.run(hour, canonical, acc.first, acc.last, acc.seconds, acc.sightings);
  }
}

/**
 * Merge exact duplicate rows. `dryRun` only counts.
 */
export function dedupeFrames(db: DB, opts: { dryRun?: boolean } = {}): DedupeResult {
  const groups = db
    .query(
      `SELECT surface, content, COUNT(*) AS n
       FROM frames WHERE app <> 'Seen'
       GROUP BY surface, content HAVING COUNT(*) > 1`,
    )
    .all() as Array<{ surface: string; content: string; n: number }>;

  const result: DedupeResult = {
    groups: groups.length,
    duplicateRows: groups.reduce((sum, group) => sum + (Number(group.n) - 1), 0),
    merged: 0,
    deleted: 0,
    dryRun: Boolean(opts.dryRun),
  };
  if (result.dryRun || groups.length === 0) return result;

  const run = db.transaction(() => {
    for (const group of groups) {
      const rows = db
        .query("SELECT * FROM frames WHERE surface = ? AND content = ? ORDER BY captured_at ASC")
        .all(group.surface, group.content) as FrameRow[];
      if (rows.length < 2) continue;

      const canonical = rows[0]!;
      const latest = [...rows].sort((a, b) => b.last_seen_at - a.last_seen_at)[0]!;
      const ids = new Set(rows.slice(1).map((row) => row.frame_id));
      const allIds = new Set(rows.map((row) => row.frame_id));
      const canonicalId = canonical.frame_id;
      const newHash = sha256Hex(`${canonical.surface}${HASH_SEPARATOR}${canonical.content}`);

      // Frame totals and the freshest metadata. The hash moves last, after
      // duplicate rows are gone, because the unique index would reject writing
      // a hash another duplicate still holds.
      db.query(
        `UPDATE frames SET
           captured_at = ?, last_seen_at = ?, duration_s = ?, sighting_count = ?,
           window_title = ?, url = ?, domain = ?, focused_name = ?, focused_role = ?, focused_path = ?,
           body = ?, sensitive = ?
         WHERE frame_id = ?`,
      ).run(
        Math.min(...rows.map((row) => Number(row.captured_at))),
        Math.max(...rows.map((row) => Number(row.last_seen_at))),
        rows.reduce((sum, row) => sum + (Number(row.duration_s) || 0), 0),
        rows.reduce((sum, row) => sum + (Number(row.sighting_count) || 0), 0),
        latest.window_title ?? canonical.window_title,
        latest.url ?? canonical.url,
        latest.domain ?? canonical.domain,
        latest.focused_name ?? canonical.focused_name,
        latest.focused_role ?? canonical.focused_role,
        latest.focused_path ?? canonical.focused_path,
        rows.map((row) => row.body).sort((a, b) => b.length - a.length)[0] ?? canonical.body,
        rows.some((row) => Number(row.sensitive) === 1) ? 1 : 0,
        canonicalId,
      );

      // Rewrite every citation we own before deleting the duplicates.
      rewriteScalar(db, "wiki_facts", "source_frame_id", ids, canonicalId);
      rewriteScalar(db, "open_loops", "source_frame_id", ids, canonicalId);
      rewriteScalar(db, "todos", "source_frame_id", ids, canonicalId);
      rewriteJsonIds(db, "wiki_pages", "slug", "frame_ids", ids, canonicalId);
      rewriteJsonIds(db, "chronicle", "chronicle_id", "frame_ids", ids, canonicalId);
      rewriteJsonIds(db, "open_loops", "loop_id", "evidence_ids", ids, canonicalId);
      rewriteJsonIds(db, "nudges", "nudge_id", "source_frame_ids", ids, canonicalId);
      mergeWorkingMemory(db, allIds, canonicalId);
      mergeActivityEvents(db, allIds, canonicalId);

      const placeholders = [...ids].map(() => "?").join(",");
      db.query(`DELETE FROM frames WHERE frame_id IN (${placeholders})`).run(...ids);
      db.query("UPDATE frames SET content_hash = ? WHERE frame_id = ?").run(newHash, canonicalId);
      result.merged += 1;
      result.deleted += ids.size;
    }
  });
  run();
  return result;
}

/**
 * Remove screen frames of Seen's own UI. Older builds did not have the
 * self-capture guard, so those rows can exist in an upgraded database.
 */
export function pruneSelfCaptured(db: DB, port: number, opts: { dryRun?: boolean } = {}): PruneResult {
  const rows = db
    .query(
      `SELECT frame_id, url, window_title FROM frames
       WHERE app <> 'Seen' AND (url IS NOT NULL OR window_title LIKE '%Seen%')`,
    )
    .all() as Array<{ frame_id: string; url: string | null; window_title: string }>;
  const ids = new Set(
    rows
      .filter((row) => isSelfCaptureMetadata(row.url, row.window_title, port))
      .map((row) => row.frame_id),
  );
  const result: PruneResult = { rows: ids.size, deleted: 0, dryRun: Boolean(opts.dryRun) };
  if (result.dryRun || ids.size === 0) return result;

  const run = db.transaction(() => {
    for (const id of ids) {
      db.query("UPDATE wiki_facts SET source_frame_id = NULL WHERE source_frame_id = ?").run(id);
      db.query("UPDATE open_loops SET source_frame_id = NULL WHERE source_frame_id = ?").run(id);
      db.query("UPDATE todos SET source_frame_id = NULL WHERE source_frame_id = ?").run(id);
    }
    removeJsonIds(db, "wiki_pages", "slug", "frame_ids", ids);
    removeJsonIds(db, "chronicle", "chronicle_id", "frame_ids", ids);
    removeJsonIds(db, "open_loops", "loop_id", "evidence_ids", ids);
    removeJsonIds(db, "nudges", "nudge_id", "source_frame_ids", ids);
    const placeholders = [...ids].map(() => "?").join(",");
    db.query(`DELETE FROM frames WHERE frame_id IN (${placeholders})`).run(...ids);
    result.deleted = ids.size;
  });
  run();
  return result;
}
