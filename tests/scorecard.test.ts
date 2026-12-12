import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getScorecard } from "../src/memory/scorecard";
import { createTestContext, destroyTestContext, seedFrame, countRows, type TestContext } from "./memory-fixtures";

let ctx: TestContext;

beforeEach(() => {
  ctx = createTestContext();
});

afterEach(() => {
  destroyTestContext(ctx);
});

describe("scorecard", () => {
  test("reports duplicates, long fragments and self-capture", () => {
    const at = 1_800_000_000;
    seedFrame(ctx.db, { id: "snap_a", app: "Brave", content: "Same body.", capturedAt: at, lastSeenAt: at });
    seedFrame(ctx.db, { id: "snap_b", app: "Brave", content: "Same body.", capturedAt: at + 1, lastSeenAt: at + 2 });
    seedFrame(ctx.db, { id: "snap_self", app: "Brave", content: "Seen UI", capturedAt: at + 3, url: `http://localhost:${ctx.config.port}/` });
    ctx.db.query("UPDATE frames SET sighting_count = 4 WHERE frame_id = 'snap_a'").run();
    ctx.db
      .query("INSERT INTO boilerplate_frags(surface, text, df, total, detector_v, first_seen, last_seen) VALUES (?,?,?,?,?,?,?)")
      .run("brave|", "A long fragment that exceeds the eighty character limit for learned chrome in the store now.", 10, 10, 1, at, at);
    const card = getScorecard(ctx.db, ctx.config);
    expect(card.frames.screen).toBe(3);
    expect(card.sightings.screen).toBe(6);
    expect(card.duplicates.groups).toBe(1);
    expect(card.duplicates.rows).toBe(1);
    expect(card.boilerplate.longFragments).toBe(1);
    expect(card.selfCaptured).toBe(1);
    expect(card.span.minutes).toBe(0);
    expect(countRows(ctx.db, "frames")).toBe(3);
  });
});
