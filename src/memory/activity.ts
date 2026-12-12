/**
 * "What was I just doing" reads.
 *
 * Working memory is the bounded recent buffer; recent activity is the same
 * frames seen through a time window, newest last so a caller can read it
 * top-to-bottom as a sequence. Both return full frames/excerpts only for
 * rows already stored; they never invent content.
 */

import type { ActivityEvent, Frame } from "@shared/types";
import type { DB } from "../db";
import { rowToFrame } from "../db";
import { clamp, nowSec, tailExcerpt } from "../core/util";

const DEFAULT_MINUTES = 30;
const MAX_MINUTES = 360;
const DEFAULT_ACTIVITY_LIMIT = 12;
const MAX_ACTIVITY_LIMIT = 20;
const DEFAULT_WORKING_LIMIT = 40;
const MAX_WORKING_LIMIT = 200;
const ACTIVITY_EXCERPT_CHARS = 240;

/**
 * Frames whose last sighting falls inside the window, in forward
 * chronological order. Ordering uses `last_seen_at`: a table seen again one
 * minute ago belongs in the last-30-minutes feed, even if first captured days
 * ago.
 */
export function getRecentActivity(
  db: DB,
  opts: { minutes?: number; limit?: number; now?: number },
): ActivityEvent[] {
  const now = Math.floor(
    typeof opts.now === "number" && Number.isFinite(opts.now) ? opts.now : nowSec(),
  );
  const minutes = clamp(Math.floor(Number(opts.minutes) || DEFAULT_MINUTES), 1, MAX_MINUTES);
  const limit = clamp(
    Math.floor(Number(opts.limit) || DEFAULT_ACTIVITY_LIMIT),
    1,
    MAX_ACTIVITY_LIMIT,
  );
  const from = now - minutes * 60;

  const rows = db
    .query(
      `SELECT * FROM frames
       WHERE last_seen_at >= ? AND last_seen_at <= ? AND app <> 'Seen'
       ORDER BY last_seen_at ASC, captured_at ASC, frame_id ASC
       LIMIT ?`,
    )
    .all(from, now, limit) as Record<string, unknown>[];

  return rows.map((row): ActivityEvent => {
    const frame = rowToFrame(row);
    return {
      eventId: frame.frameId,
      frameId: frame.frameId,
      app: frame.app,
      windowTitle: frame.windowTitle,
      url: frame.url,
      domain: frame.domain,
      startedAt: frame.capturedAt,
      lastSeenAt: frame.lastSeenAt,
      durationS: frame.durationS,
      contentExcerpt: tailExcerpt(frame.content, ACTIVITY_EXCERPT_CHARS - 1),
      focusedName: frame.focusedName,
      focusedRole: frame.focusedRole,
      focusedPath: frame.focusedPath,
      trust: frame.trust,
    };
  });
}

/**
 * Bounded working memory, relevance first then newest. Rows are unique by
 * frame (the table enforces it) and carry full content for the caller to
 * open without a second query.
 */
export function getWorkingMemory(db: DB, opts: { limit?: number }): Frame[] {
  const limit = clamp(
    Math.floor(Number(opts.limit) || DEFAULT_WORKING_LIMIT),
    1,
    MAX_WORKING_LIMIT,
  );

  const rows = db
    .query(
      `SELECT s.* FROM working_memory w
       JOIN frames s ON s.frame_id = w.frame_id
       ORDER BY w.relevance DESC, w.added_at DESC, w.wm_id DESC
       LIMIT ?`,
    )
    .all(limit) as Record<string, unknown>[];

  return rows.map(rowToFrame);
}
