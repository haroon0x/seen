import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Frame } from "@shared/types";
import { loadConfig } from "../src/config";
import { openDb, type DB } from "../src/db";
import { closeDbAndRemoveTempHome } from "./temp-cleanup";
import { createMockLLM } from "../src/llm/mock";
import { extractLoops } from "../src/derive/loops";

function tempHome(): string {
  return mkdtempSync(join(tmpdir(), "seen-loops-"));
}

function seed(db: DB): Frame[] {
  const rows = [
    ["snap_a", "Slack", "#onboarding", "Sam: I'll wire the lighter version tonight and bring the diagram."],
    ["snap_b", "Linear", "AUTH-42", "Due Friday. Sub-issue: write reuse-detection test."],
  ] as const;
  for (const [id, app, title, content] of rows) {
    db.query(
      "INSERT INTO frames(frame_id, content, body, app, window_title, captured_at, last_seen_at, content_hash, surface) VALUES (?,?,?,?,?,?,?,?,?)",
    ).run(id, content, content, app, title, 1_700_000_000, 1_700_000_000, `hash_${id}`, `${app.toLowerCase()}|`);
  }
  return db
    .query("SELECT * FROM frames ORDER BY captured_at")
    .all()
    .map((row) => {
      const r = row as Record<string, unknown>;
      return {
        frameId: String(r.frame_id),
        content: String(r.content),
        body: String(r.body),
        app: String(r.app),
        windowTitle: String(r.window_title),
        url: null,
        domain: null,
        capturedAt: Number(r.captured_at),
        lastSeenAt: Number(r.last_seen_at),
        durationS: 8,
        sightingCount: 1,
        focusedName: null,
        focusedRole: null,
        focusedPath: null,
        surface: String(r.surface),
        trust: "untrusted" as const,
        sensitive: false,
      };
    });
}

describe("open-loop extraction", () => {
  let home: string;
  let db: DB;

  beforeEach(() => {
    home = tempHome();
    process.env.SEEN_HOME = home;
    db = openDb(join(home, "seen.db"));
  });

  afterEach(() => {
    if (process.env.SEEN_HOME === home) delete process.env.SEEN_HOME;
    closeDbAndRemoveTempHome(db, home);
  });

  test("inserts validated loops and drops invented citations", async () => {
    const frames = seed(db);
    const llm = createMockLLM({
      reply: JSON.stringify({
        loops: [
          {
            title: "Send Maya the onboarding diagram",
            detail: "Promised to bring the diagram before standup.",
            due: null,
            sourceFrameId: "snap_a",
            confidence: 0.8,
          },
          {
            title: "Write reuse-detection test",
            detail: "Sub-issue on AUTH-42.",
            due: "2026-11-28",
            sourceFrameId: "snap_b",
            confidence: 0.7,
          },
          {
            title: "Invented loop",
            detail: "No evidence.",
            due: null,
            sourceFrameId: "snap_missing",
            confidence: 0.9,
          },
        ],
      }),
    });
    const result = await extractLoops(db, loadConfig(), llm, frames, 1_700_000_100);
    expect(result.inserted).toBe(2);
    expect(result.updated).toBe(0);
    const rows = db.query("SELECT title, due_at, source_frame_id, status FROM open_loops ORDER BY title").all() as Array<
      Record<string, unknown>
    >;
    expect(rows.map((row) => row.title)).toEqual(["Send Maya the onboarding diagram", "Write reuse-detection test"]);
    expect(rows.every((row) => row.status === "open")).toBe(true);
    expect(rows.find((row) => row.title === "Write reuse-detection test")?.due_at).toBeGreaterThan(0);
  });

  test("re-extraction updates instead of duplicating, and leaves closed loops alone", async () => {
    const frames = seed(db);
    const reply = JSON.stringify({
      loops: [
        {
          title: "Send Maya the onboarding diagram",
          detail: "First pass.",
          due: null,
          sourceFrameId: "snap_a",
          confidence: 0.5,
        },
      ],
    });
    const llm = createMockLLM({ reply });
    await extractLoops(db, loadConfig(), llm, frames, 1_700_000_100);
    const second = await extractLoops(db, loadConfig(), llm, frames, 1_700_000_200);
    expect(second.inserted).toBe(0);
    expect(second.updated).toBe(1);
    expect((db.query("SELECT COUNT(*) AS n FROM open_loops").get() as { n: number }).n).toBe(1);

    db.query("UPDATE open_loops SET status = 'done', closed_at = 1700000200").run();
    const third = await extractLoops(db, loadConfig(), llm, frames, 1_700_000_300);
    expect(third.inserted).toBe(0);
    expect(third.updated).toBe(0);
    expect((db.query("SELECT COUNT(*) AS n FROM open_loops").get() as { n: number }).n).toBe(1);
  });

  test("returns skipped without a model or evidence", async () => {
    const frames = seed(db);
    const noModel = await extractLoops(db, loadConfig(), createMockLLM({ reply: "{}" }), [], 1);
    expect(noModel.skipped).toBe("no_evidence");
    const off = { ...loadConfig(), llm: { ...loadConfig().llm, provider: "off" as const } };
    const { createLLM } = await import("../src/llm");
    const result = await extractLoops(db, off, createLLM(off), frames, 1);
    expect(result.skipped).toBe("llm_not_configured");
  });
});
