import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { dedupeFrames, pruneSelfCaptured } from "../src/memory/repair";
import { createTestContext, destroyTestContext, seedFrame, seedWorkingMemory, countRows, type TestContext } from "./memory-fixtures";

let ctx: TestContext;

beforeEach(() => {
  ctx = createTestContext();
});

afterEach(() => {
  destroyTestContext(ctx);
});

function seedDuplicates(): void {
  const at = 1_800_000_000;
  seedFrame(ctx.db, { id: "snap_a", app: "Brave", content: "Duplicate memory body.", capturedAt: at, lastSeenAt: at + 10 });
  seedFrame(ctx.db, { id: "snap_b", app: "Brave", content: "Duplicate memory body.", capturedAt: at + 5, lastSeenAt: at + 20 });
  ctx.db.query("UPDATE frames SET sighting_count = 2, duration_s = 10 WHERE frame_id = 'snap_a'").run();
  ctx.db.query("UPDATE frames SET sighting_count = 3, duration_s = 20 WHERE frame_id = 'snap_b'").run();
  seedWorkingMemory(ctx.db, "snap_a", at, 1);
  seedWorkingMemory(ctx.db, "snap_b", at + 5, 5);
  ctx.db
    .query("INSERT INTO activity_events(hour_ts, frame_id, first_seen_at, last_seen_at, seconds, sightings) VALUES (?,?,?,?,?,?)")
    .run(Math.floor(at / 3600) * 3600, "snap_a", at, at + 10, 10, 2);
  ctx.db
    .query("INSERT INTO activity_events(hour_ts, frame_id, first_seen_at, last_seen_at, seconds, sightings) VALUES (?,?,?,?,?,?)")
    .run(Math.floor(at / 3600) * 3600, "snap_b", at + 5, at + 20, 20, 3);
  ctx.db
    .query(
      `INSERT INTO wiki_pages(slug, type, title, aliases, summary, body, links, frame_ids, mention_count, first_seen, last_seen, is_dirty, updated_at)
       VALUES ('topic', 'topic', 'Topic', '[]', 'Summary', 'Body', '[]', '["snap_a","snap_b"]', 2, ?, ?, 0, ?)`,
    )
    .run(at, at, at);
  ctx.db
    .query(
      `INSERT INTO wiki_facts(slug, fact, source_frame_id, created_at, last_confirmed_at)
       VALUES ('topic', 'A fact.', 'snap_b', ?, ?)`,
    )
    .run(at, at);
  ctx.db
    .query(
      `INSERT INTO chronicle(chronicle_id, level, period_key, summary_text, frame_ids, child_ids, generated_at)
       VALUES ('chron_a', 'hour', '2026-01-15T09', 'Summary', '["snap_a","snap_b"]', '[]', ?)`,
    )
    .run(at);
  ctx.db
    .query(
      `INSERT INTO open_loops(loop_id, title, evidence_ids, source_frame_id, dedupe_key, created_at, updated_at)
       VALUES ('loop_a', 'Follow up', '["snap_b"]', 'snap_b', 'follow up', ?, ?)`,
    )
    .run(at, at);
}

describe("dedupe repair", () => {
  test("merges exact duplicate rows and rewrites every citation", () => {
    seedDuplicates();
    const result = dedupeFrames(ctx.db);
    expect(result.groups).toBe(1);
    expect(result.deleted).toBe(1);
    expect(countRows(ctx.db, "frames")).toBe(1);
    const row = ctx.db.query("SELECT * FROM frames").get() as Record<string, unknown>;
    expect(row.frame_id).toBe("snap_a");
    expect(Number(row.sighting_count)).toBe(5);
    expect(Number(row.duration_s)).toBe(30);
    expect(String(row.last_seen_at)).toBe(String(1_800_000_020));
    expect(
      (ctx.db.query("SELECT source_frame_id FROM wiki_facts").get() as { source_frame_id: string }).source_frame_id,
    ).toBe("snap_a");
    expect(
      (ctx.db.query("SELECT frame_ids FROM wiki_pages").get() as { frame_ids: string }).frame_ids,
    ).toBe('["snap_a"]');
    expect(
      (ctx.db.query("SELECT frame_ids FROM chronicle").get() as { frame_ids: string }).frame_ids,
    ).toBe('["snap_a"]');
    const loop = ctx.db.query("SELECT source_frame_id, evidence_ids FROM open_loops").get() as {
      source_frame_id: string;
      evidence_ids: string;
    };
    expect(loop.source_frame_id).toBe("snap_a");
    expect(loop.evidence_ids).toBe('["snap_a"]');
    expect(countRows(ctx.db, "working_memory")).toBe(1);
    const wm = ctx.db.query("SELECT frame_id, relevance FROM working_memory").get() as {
      frame_id: string;
      relevance: number;
    };
    expect(wm.frame_id).toBe("snap_a");
    expect(wm.relevance).toBe(5);
    const event = ctx.db.query("SELECT seconds, sightings FROM activity_events").get() as {
      seconds: number;
      sightings: number;
    };
    expect(event.seconds).toBe(30);
    expect(event.sightings).toBe(5);
  });

  test("dry run reports the work without changing rows", () => {
    seedDuplicates();
    const result = dedupeFrames(ctx.db, { dryRun: true });
    expect(result.groups).toBe(1);
    expect(result.duplicateRows).toBe(1);
    expect(result.deleted).toBe(0);
    expect(countRows(ctx.db, "frames")).toBe(2);
  });
});

describe("self-capture prune", () => {
  test("removes old Seen UI captures and clears their citations", () => {
    const at = 1_800_000_000;
    seedFrame(ctx.db, {
      id: "snap_self",
      app: "Brave",
      content: "Seen UI body.",
      capturedAt: at,
      url: `http://localhost:${ctx.config.port}/`,
      domain: "localhost",
    });
    seedFrame(ctx.db, { id: "snap_keep", app: "Brave", content: "Real page.", capturedAt: at + 1, url: "https://example.com/" });
    ctx.db
      .query(
        `INSERT INTO wiki_pages(slug, type, title, aliases, summary, body, links, frame_ids, mention_count, first_seen, last_seen, is_dirty, updated_at)
         VALUES ('topic', 'topic', 'Topic', '[]', 'Summary', 'Body', '[]', '["snap_self","snap_keep"]', 2, ?, ?, 0, ?)`,
      )
      .run(at, at, at);

    const result = pruneSelfCaptured(ctx.db, ctx.config.port);
    expect(result.deleted).toBe(1);
    expect(countRows(ctx.db, "frames")).toBe(1);
    expect((ctx.db.query("SELECT frame_ids FROM wiki_pages").get() as { frame_ids: string }).frame_ids).toBe(
      '["snap_keep"]',
    );
  });

  test("prunes a Seen tab by title even when the URL is unrelated", () => {
    const at = 1_800_000_000;
    seedFrame(ctx.db, {
      id: "snap_seen_tab",
      app: "Brave",
      title: "Seen - Brave",
      content: "Seen UI body.",
      capturedAt: at,
      url: "https://opencode.ai/inference/go/openai/v1",
      domain: "opencode.ai",
    });
    const result = pruneSelfCaptured(ctx.db, ctx.config.port);
    expect(result.deleted).toBe(1);
    expect(countRows(ctx.db, "frames")).toBe(0);
  });

  test("dry run leaves rows in place", () => {
    seedFrame(ctx.db, {
      id: "snap_self",
      app: "Brave",
      content: "Seen UI body.",
      capturedAt: 1,
      url: `http://127.0.0.1:${ctx.config.port}/`,
      domain: "127.0.0.1",
    });
    const result = pruneSelfCaptured(ctx.db, ctx.config.port, { dryRun: true });
    expect(result.rows).toBe(1);
    expect(result.deleted).toBe(0);
    expect(countRows(ctx.db, "frames")).toBe(1);
  });
});
