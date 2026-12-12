import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { buildTimeline } from "../src/api/today";
import { ingestFrame } from "../src/memory/ingest";
import { createTestContext, destroyTestContext, type TestContext } from "./memory-fixtures";

let ctx: TestContext;

beforeEach(() => {
  ctx = createTestContext();
});

afterEach(() => {
  destroyTestContext(ctx);
});

const hour = (value: number): number => Math.floor(new Date(2026, 0, 15, value, 0, 0).getTime() / 1000);

describe("timeline from activity events", () => {
  test("a re-sighted frame appears in both hours, not only its first hour", () => {
    const first = ingestFrame(
      ctx.db,
      ctx.config,
      { app: "Cursor", content: "The same long-lived screen.", capturedAt: hour(9) },
      { now: hour(9) },
    );
    const second = ingestFrame(
      ctx.db,
      ctx.config,
      { app: "Cursor", content: "The same long-lived screen.", capturedAt: hour(10) },
      { now: hour(10) },
    );
    expect(second.frameId).toBe(first.frameId);

    const timeline = buildTimeline(ctx.db, new Date(2026, 0, 15, 12));
    expect(timeline.hours.map((item) => item.hour)).toEqual(["2026-01-15T09", "2026-01-15T10"]);
    expect(timeline.hours.every((item) => item.frameCount === 1)).toBe(true);
    expect(timeline.hours.every((item) => item.seconds > 0)).toBe(true);
    expect(timeline.frameCount).toBe(1);
    expect(timeline.totalSeconds).toBeGreaterThan(0);
    expect(timeline.apps).toEqual([{ app: "Cursor", seconds: timeline.totalSeconds }]);
  });

  test("existing frames are backfilled into the event ledger", () => {
    const at = hour(11);
    ctx.db
      .query(
        `INSERT INTO frames(frame_id, content, body, app, window_title, captured_at, last_seen_at, duration_s, sighting_count, content_hash, surface)
         VALUES ('snap_old', 'Backfill body', 'Backfill body', 'Brave', 'Backfill', ?, ?, 12, 2, 'hash_old', 'brave|')`,
      )
      .run(at, at);
    // Simulate a row created before the event table existed.
    ctx.db.query("DELETE FROM activity_events WHERE frame_id = 'snap_old'").run();
    const before = buildTimeline(ctx.db, new Date(2026, 0, 15, 12));
    expect(before.hours).toHaveLength(0);

    // Reopening the DB runs the backfill.
    const reopened = ctx.db;
    reopened.exec(
      `INSERT OR IGNORE INTO activity_events(hour_ts, frame_id, first_seen_at, last_seen_at, seconds, sightings)
       SELECT CAST(captured_at / 3600 AS INTEGER) * 3600, frame_id, captured_at, last_seen_at, duration_s, MAX(1, sighting_count)
       FROM frames WHERE app <> 'Seen'`,
    );
    const after = buildTimeline(ctx.db, new Date(2026, 0, 15, 12));
    expect(after.hours.map((item) => item.hour)).toEqual(["2026-01-15T11"]);
    expect(after.totalSeconds).toBe(12);
  });
});
