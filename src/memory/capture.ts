import type { DB } from "../db/index";
import { setCapturePaused } from "../db/index";
import { nowSec } from "../core/util";

/** Capture lifecycle writes. Reads live in stats.ts. */

export function setCapturePausedState(db: DB, paused: boolean): void {
  setCapturePaused(db, paused);
}

/**
 * Record one captured frame from an agent. Cumulative counters live on the row;
 * a reconnecting agent keeps its original first_seen_at.
 */
export function touchCaptureAgent(
  db: DB,
  clientId: string,
  app: string,
  platform: string,
  now: number = nowSec(),
): void {
  const id = clientId.trim() || "unknown";
  db.query(
    `INSERT INTO capture_agents(client_id, first_seen_at, last_seen_at, frames, last_app, platform)
     VALUES (?, ?, ?, 1, ?, ?)
     ON CONFLICT(client_id) DO UPDATE SET
       last_seen_at = excluded.last_seen_at,
       frames = capture_agents.frames + 1,
       last_app = excluded.last_app,
       platform = COALESCE(excluded.platform, capture_agents.platform)`,
  ).run(id, now, now, app.trim() || null, platform.trim() || null);
}
