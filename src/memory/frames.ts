/**
 * Frame reads.
 *
 * `getFrames` preserves caller order because an agent asks for evidence in
 * the order it reasoned about it, and a UI renders it in that order. Missing
 * ids are skipped rather than padded with a placeholder; pretending a
 * frame exists is worse than returning a shorter list.
 */

import type { Frame } from "@shared/types";
import type { DB } from "../db";
import { rowToFrame } from "../db";
import { clamp } from "../core/util";

const SESSION_DEFAULT_LIMIT = 10;
const SESSION_MAX_LIMIT = 20;
const ID_CHUNK = 400;

function parseIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== "string") continue;
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Fetch frames by id, preserving the caller's id order. */
export function getFrames(db: DB, ids: string[]): Frame[] {
  const wanted = parseIds(ids);
  if (wanted.length === 0) return [];

  const byId = new Map<string, Frame>();
  for (let i = 0; i < wanted.length; i += ID_CHUNK) {
    const batch = wanted.slice(i, i + ID_CHUNK);
    const placeholders = batch.map(() => "?").join(", ");
    const rows = db
      .query(`SELECT * FROM frames WHERE frame_id IN (${placeholders})`)
      .all(...batch) as Record<string, unknown>[];
    for (const row of rows) {
      const frame = rowToFrame(row);
      byId.set(frame.frameId, frame);
    }
  }

  const out: Frame[] = [];
  for (const id of wanted) {
    const frame = byId.get(id);
    if (frame) out.push(frame);
  }
  return out;
}

export function getFrame(db: DB, id: string): Frame | null {
  const frameId = typeof id === "string" ? id.trim() : "";
  if (!frameId) return null;
  const row = db.query("SELECT * FROM frames WHERE frame_id = ?").get(frameId) as Record<
    string,
    unknown
  > | null;
  return row ? rowToFrame(row) : null;
}

/**
 * One app's frames inside [from, to], oldest first, for "read this session"
 * questions. The app match is case-insensitive; the window is inclusive on both
 * ends because callers build it from a chronicle period.
 */
export function readSession(
  db: DB,
  opts: { app: string; from: number; to: number; limit?: number },
): Frame[] {
  const app = typeof opts.app === "string" ? opts.app.trim() : "";
  if (!app) return [];

  const from = Number.isFinite(opts.from) ? Math.floor(opts.from) : 0;
  const to = Number.isFinite(opts.to) ? Math.floor(opts.to) : Number.MAX_SAFE_INTEGER;
  if (to < from) return [];

  const limit = clamp(
    Math.floor(Number(opts.limit) || SESSION_DEFAULT_LIMIT),
    1,
    SESSION_MAX_LIMIT,
  );

  const rows = db
    .query(
      `SELECT * FROM frames
       WHERE lower(app) = lower(?) AND captured_at >= ? AND captured_at <= ?
       ORDER BY captured_at ASC, frame_id ASC
       LIMIT ?`,
    )
    .all(app, from, to, limit) as Record<string, unknown>[];

  return rows.map(rowToFrame);
}
