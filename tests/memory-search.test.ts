import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { getRecentActivity, getWorkingMemory } from "../src/memory/activity";
import { searchChronicleHits, searchMemory, sanitizeFtsQuery } from "../src/memory/search";
import { getFrame, getFrames, readSession } from "../src/memory/frames";
import {
  createTestContext,
  destroyTestContext,
  seedFrame,
  seedWorkingMemory,
  type FrameSeed,
  type TestContext,
} from "./memory-fixtures";

const NOW = 1_800_000_000;

let ctx: TestContext;

beforeEach(() => {
  ctx = createTestContext();
});

afterEach(() => {
  destroyTestContext(ctx);
});

function seed(id: string, overrides: Partial<FrameSeed> = {}): string {
  return seedFrame(ctx.db, {
    id,
    app: "Chrome",
    content: `Content for ${id}`,
    capturedAt: NOW - 3600,
    ...overrides,
  });
}

describe("sanitizeFtsQuery", () => {
  it("quotes terms and joins them with AND", () => {
    expect(sanitizeFtsQuery("foo bar")).toBe('"foo" "bar"');
    expect(sanitizeFtsQuery('  foo   bar  ')).toBe('"foo" "bar"');
  });

  it("keeps quoted phrases", () => {
    expect(sanitizeFtsQuery('"red fox" other')).toBe('"red fox" "other"');
  });

  it("drops FTS operators", () => {
    expect(sanitizeFtsQuery("foo AND bar OR baz NOT qux")).toBe('"foo" "bar" "baz" "qux"');
    expect(sanitizeFtsQuery("NEAR(foo bar)")).not.toContain("NEAR");
    expect(sanitizeFtsQuery("*")).toBe("");
  });

  it("turns column prefixes into plain terms", () => {
    expect(sanitizeFtsQuery("app:slack hello")).toBe('"slack" "hello"');
  });

  it("returns an empty string when nothing searchable remains", () => {
    expect(sanitizeFtsQuery("")).toBe("");
    expect(sanitizeFtsQuery("   ")).toBe("");
    expect(sanitizeFtsQuery("() [] {} : ^")).toBe("");
  });

  it("caps terms and term length", () => {
    const many = Array.from({ length: 20 }, (_, i) => `term${i}`).join(" ");
    expect(sanitizeFtsQuery(many).split(" ")).toHaveLength(12);
    const long = "a".repeat(300);
    expect(sanitizeFtsQuery(long)).toBe(`"${"a".repeat(120)}"`);
  });
});

describe("searchMemory frames", () => {
  it("finds frames and returns excerpt, metadata, trust and score", () => {
    seed("s_beta", {
      app: "Google Chrome",
      title: "Deploy runbook",
      url: "https://ops.example.com/deploy",
      domain: "ops.example.com",
      content: "Deploy the beta build to staging before the demo.",
      capturedAt: NOW - 3600,
      focusedName: "Deploy button",
      trust: "user",
    });
    seed("s_other", { content: "Nothing to see here.", capturedAt: NOW - 100 });

    const hits = searchMemory(ctx.db, { query: "beta" });
    expect(hits).toHaveLength(1);
    const hit = hits[0]!;
    expect(hit.kind).toBe("frame");
    expect(hit.frameId).toBe("s_beta");
    expect(hit.app).toBe("Google Chrome");
    expect(hit.windowTitle).toBe("Deploy runbook");
    expect(hit.domain).toBe("ops.example.com");
    expect(hit.excerpt).toContain("beta");
    expect(hit.excerpt.length).toBeLessThanOrEqual(200);
    expect(hit.trust).toBe("user");
    expect(hit.focusedName).toBe("Deploy button");
    expect(hit.score).toBeGreaterThan(0);
    expect(hit.score).toBeLessThanOrEqual(1);
  });

  it("supports quoted phrase search", () => {
    seed("s_phrase", { content: "The red fox jumped over the lazy dog." });
    seed("s_words", { content: "A red and a fox never became a phrase here." });
    const hits = searchMemory(ctx.db, { query: '"red fox"' });
    expect(hits.map((hit) => hit.frameId)).toEqual(["s_phrase"]);
  });

  it("returns an empty list for an empty or unmatched query", () => {
    seed("s1", { content: "Something searchable" });
    expect(searchMemory(ctx.db, { query: "" })).toEqual([]);
    expect(searchMemory(ctx.db, { query: "   " })).toEqual([]);
    expect(searchMemory(ctx.db, { query: "unfindableterm" })).toEqual([]);
  });

  it("does not throw on FTS syntax in user input", () => {
    seed("s1", { content: "A normal memory row" });
    const injections = ['foo" OR "bar', "NEAR(foo bar)", "***", "a:b:c", 'title: "unclosed'];
    for (const query of injections) {
      expect(() => searchMemory(ctx.db, { query })).not.toThrow();
    }
  });

  it("windows the excerpt around the match in long content", () => {
    const content = `${"filler text ".repeat(80)}the deployment needle appears here${" trailing".repeat(40)}`;
    seed("s_long", { content });
    const hits = searchMemory(ctx.db, { query: "needle" });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.excerpt).toContain("needle");
    expect(hits[0]!.excerpt.length).toBeLessThanOrEqual(200);
  });

  it("falls back to content text when only app or title matched", () => {
    seed("s_app", {
      app: "Visual Studio Code",
      title: "notes.txt",
      content: "Unrelated body text that does not include the search term.",
    });
    const hits = searchMemory(ctx.db, { query: "visual" });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.excerpt).toContain("Unrelated body text");
  });
});

describe("searchMemory filters", () => {
  beforeEach(() => {
    seed("s_slack", { app: "Slack", content: "release plan discussion", capturedAt: NOW - 500 });
    seed("s_slack_beta", {
      app: "Slack Beta",
      content: "release plan preview",
      capturedAt: NOW - 400,
    });
    seed("s_chrome", { app: "Chrome", content: "release plan docs", capturedAt: NOW - 300 });
    seed("s_mail", {
      app: "Chrome",
      domain: "mail.google.com",
      content: "release plan email",
      capturedAt: NOW - 200,
    });
    seed("s_google", {
      app: "Chrome",
      domain: "google.com",
      content: "release plan search",
      capturedAt: NOW - 100,
    });
    seed("s_notgoogle", {
      app: "Chrome",
      domain: "notgoogle.com",
      content: "release plan other",
      capturedAt: NOW - 50,
    });
  });

  it("filters by case-insensitive app substring", () => {
    const hits = searchMemory(ctx.db, { query: "release", app: "slack" });
    expect(hits.map((hit) => hit.frameId).sort()).toEqual(["s_slack", "s_slack_beta"]);
  });

  it("filters by domain suffix or equality", () => {
    const hits = searchMemory(ctx.db, { query: "release", domain: "google.com" });
    expect(hits.map((hit) => hit.frameId).sort()).toEqual(["s_google", "s_mail"]);
  });

  it("filters by captured_at window", () => {
    const hits = searchMemory(ctx.db, {
      query: "release",
      from: NOW - 450,
      to: NOW - 150,
    });
    expect(hits.map((hit) => hit.frameId).sort()).toEqual([
      "s_chrome",
      "s_mail",
      "s_slack_beta",
    ]);
  });
});

describe("searchMemory ordering", () => {
  it("sorts recent by last_seen_at, not captured_at", () => {
    seed("s_resighted", {
      content: "deployment notes that were sighted again today",
      capturedAt: NOW - 30 * 86400,
      lastSeenAt: NOW,
    });
    seed("s_captured_recently", {
      content: "deployment notes captured an hour ago",
      capturedAt: NOW - 3600,
      lastSeenAt: NOW - 3600,
    });
    const hits = searchMemory(ctx.db, { query: "deployment", sort: "recent" });
    expect(hits.map((hit) => hit.frameId)).toEqual(["s_resighted", "s_captured_recently"]);
  });

  it("uses recency when relevance is equal", () => {
    seed("s_old", {
      content: "identical terms about the migration plan",
      capturedAt: NOW - 10 * 86400,
      lastSeenAt: NOW - 10 * 86400,
    });
    seed("s_new", {
      content: "identical terms about the migration plan",
      capturedAt: NOW - 60,
      lastSeenAt: NOW - 60,
    });
    const hits = searchMemory(ctx.db, { query: "migration" });
    expect(hits[0]!.frameId).toBe("s_new");
  });

  it("lets a much stronger match outweigh recency", () => {
    seed("s_strong", {
      content: "needle needle needle needle needle",
      capturedAt: NOW - 10 * 86400,
      lastSeenAt: NOW - 10 * 86400,
    });
    seed("s_weak", {
      content: "needle filler filler filler filler filler filler",
      capturedAt: NOW - 60,
      lastSeenAt: NOW - 60,
    });
    const hits = searchMemory(ctx.db, { query: "needle" });
    expect(hits).toHaveLength(2);
    expect(hits[0]!.frameId).toBe("s_strong");
  });

  it("defaults to 20 hits and caps at 50", () => {
    for (let i = 0; i < 60; i += 1) {
      seed(`s_limit_${i}`, {
        content: `limit needle document number ${i}`,
        capturedAt: NOW - 1000 + i,
        lastSeenAt: NOW - 1000 + i,
      });
    }
    expect(searchMemory(ctx.db, { query: "needle" })).toHaveLength(20);
    expect(searchMemory(ctx.db, { query: "needle", limit: 3 })).toHaveLength(3);
    expect(searchMemory(ctx.db, { query: "needle", limit: 100 })).toHaveLength(50);
  });
});

describe("chronicle hits", () => {
  function seedChronicle(id: string, summary: string, generatedAt = NOW - 1000): void {
    ctx.db
      .query(
        `INSERT INTO chronicle(chronicle_id, level, period_key, summary_text, frame_ids, child_ids, token_count, generated_at, model_used, is_dirty)
         VALUES (?, 'day', '2027-01-15', ?, '[]', '[]', 120, ?, 'mock', 0)`,
      )
      .run(id, summary, generatedAt);
  }

  it("returns matching chronicles with derived metadata", () => {
    seedChronicle("chr_fox", "Worked on the red fox deployment and reviewed the launch plan.");
    const hits = searchChronicleHits(ctx.db, "fox", 3);
    expect(hits).toHaveLength(1);
    const hit = hits[0]!;
    expect(hit.kind).toBe("chronicle");
    expect(hit.app).toBe("chronicle");
    expect(hit.windowTitle).toBe("day 2027-01-15");
    expect(hit.frameId).toBe("chr_fox");
    expect(hit.capturedAt).toBe(NOW - 1000);
    expect(hit.lastSeenAt).toBe(NOW - 1000);
    expect(hit.excerpt).toContain("fox");
    expect(hit.trust).toBe("assistant");
    expect(hit.score).toBeGreaterThan(0);
  });

  it("handles an empty query", () => {
    seedChronicle("chr_fox", "red fox");
    expect(searchChronicleHits(ctx.db, "", 3)).toEqual([]);
  });

  it("merges chronicles into searchMemory hits", () => {
    seed("s_fox", { content: "The red fox appears in this frame too." });
    seedChronicle("chr_fox", "Worked on the red fox deployment.");
    const hits = searchMemory(ctx.db, { query: "fox", limit: 10 });
    const kinds = hits.map((hit) => hit.kind).sort();
    expect(kinds).toEqual(["chronicle", "frame"]);
  });

  it("excludes chronicles when an app or domain filter is present", () => {
    seed("s_fox", { app: "Chrome", content: "The red fox appears in this frame too." });
    seedChronicle("chr_fox", "Worked on the red fox deployment.");
    const hits = searchMemory(ctx.db, { query: "fox", app: "chrome", limit: 10 });
    expect(hits.every((hit) => hit.kind === "frame")).toBe(true);
  });
});

describe("getRecentActivity", () => {
  it("returns in-window frames in forward order with tail excerpts", () => {
    const longContent = `${"start ".repeat(60)}the final decision was approved`;
    seed("s_activity_1", {
      app: "Slack",
      title: "release channel",
      content: longContent,
      capturedAt: NOW - 1000,
      lastSeenAt: NOW - 120,
      focusedName: "Message input",
      focusedRole: "textbox",
      focusedPath: ["Slack", "release"],
      trust: "untrusted",
    });
    // seedFrame has no duration parameter; keep the value explicit for that row.
    ctx.db.query("UPDATE frames SET duration_s = 12 WHERE frame_id = 's_activity_1'").run();
    seed("s_activity_2", {
      app: "Chrome",
      content: "second event",
      capturedAt: NOW - 2000,
      lastSeenAt: NOW - 60,
    });
    seed("s_activity_stale", {
      app: "Chrome",
      content: "outside the window",
      capturedAt: NOW - 4000,
      lastSeenAt: NOW - 600,
    });
    seed("s_activity_future", {
      app: "Chrome",
      content: "future timestamp",
      capturedAt: NOW + 10,
      lastSeenAt: NOW + 10,
    });

    const events = getRecentActivity(ctx.db, { minutes: 5, limit: 10, now: NOW });
    expect(events.map((event) => event.frameId)).toEqual(["s_activity_1", "s_activity_2"]);
    const first = events[0]!;
    expect(first.eventId).toBe(first.frameId);
    expect(first.app).toBe("Slack");
    expect(first.startedAt).toBe(NOW - 1000);
    expect(first.lastSeenAt).toBe(NOW - 120);
    expect(first.durationS).toBe(12);
    expect(first.contentExcerpt.startsWith("…")).toBe(true);
    expect(first.contentExcerpt).toContain("approved");
    expect(first.contentExcerpt.length).toBeLessThanOrEqual(240);
    expect(first.focusedName).toBe("Message input");
    expect(first.focusedPath).toEqual(["Slack", "release"]);
    expect(first.trust).toBe("untrusted");
  });

  it("defaults to a 30 minute window and caps the limit at 20", () => {
    for (let i = 0; i < 30; i += 1) {
      seed(`s_recent_${i}`, {
        content: `recent ${i}`,
        capturedAt: NOW - 600,
        lastSeenAt: NOW - 600 + i,
      });
    }
    seed("s_too_old", {
      content: "too old",
      capturedAt: NOW - 7200,
      lastSeenAt: NOW - 7200,
    });
    expect(getRecentActivity(ctx.db, { now: NOW })).toHaveLength(12);
    const events = getRecentActivity(ctx.db, { minutes: 30, limit: 100, now: NOW });
    expect(events).toHaveLength(20);
    expect(events[0]!.lastSeenAt).toBeLessThanOrEqual(events[19]!.lastSeenAt);
  });
});

describe("getWorkingMemory", () => {
  it("orders by relevance then newest and returns full content", () => {
    seed("s_wm_high", { content: "highest relevance content", capturedAt: NOW - 3000 });
    seed("s_wm_old", { content: "older relevant content", capturedAt: NOW - 2000 });
    seed("s_wm_new", { content: "newer relevant content", capturedAt: NOW - 1000 });
    seedWorkingMemory(ctx.db, "s_wm_high", NOW - 4000, 2);
    seedWorkingMemory(ctx.db, "s_wm_old", NOW - 3500, 1);
    seedWorkingMemory(ctx.db, "s_wm_new", NOW - 100, 1);

    const working = getWorkingMemory(ctx.db, { limit: 10 });
    expect(working.map((frame) => frame.frameId)).toEqual([
      "s_wm_high",
      "s_wm_new",
      "s_wm_old",
    ]);
    expect(working[0]!.content).toBe("highest relevance content");
    expect(getWorkingMemory(ctx.db, { limit: 2 })).toHaveLength(2);
  });
});

describe("frame reads", () => {
  it("getFrames preserves input order and parses focused_path", () => {
    seed("s_a", { content: "A", capturedAt: NOW - 30 });
    seed("s_b", { content: "B", capturedAt: NOW - 20 });
    seed("s_c", { content: "C", capturedAt: NOW - 10, focusedPath: ["Window", "Field"] });

    const frames = getFrames(ctx.db, ["s_c", "missing", "s_a", "s_c"]);
    expect(frames.map((frame) => frame.frameId)).toEqual(["s_c", "s_a"]);
    expect(frames[0]!.focusedPath).toEqual(["Window", "Field"]);
    expect(getFrames(ctx.db, [])).toEqual([]);
  });

  it("getFrame returns null for a missing id", () => {
    expect(getFrame(ctx.db, "nope")).toBeNull();
    expect(getFrame(ctx.db, "")).toBeNull();
  });

  it("readSession matches app case-insensitively inside an inclusive window", () => {
    seed("s_before", { app: "Slack", content: "before", capturedAt: NOW - 1000 });
    for (let i = 0; i < 25; i += 1) {
      seed(`s_session_${i}`, {
        app: "Slack",
        content: `session message ${i}`,
        capturedAt: NOW - 500 + i,
      });
    }
    seed("s_after", { app: "Slack", content: "after", capturedAt: NOW + 400 });
    seed("s_chrome", { app: "Chrome", content: "other app", capturedAt: NOW - 100 });

    const session = readSession(ctx.db, { app: "sLaCk", from: NOW - 2000, to: NOW + 1000 });
    expect(session).toHaveLength(10);
    for (let i = 1; i < session.length; i += 1) {
      expect(session[i]!.capturedAt).toBeGreaterThanOrEqual(session[i - 1]!.capturedAt);
    }
    expect(session[0]!.content).toBe("before");
    expect(session[0]!.content).not.toBe("");

    const capped = readSession(ctx.db, {
      app: "Slack",
      from: NOW - 2000,
      to: NOW + 1000,
      limit: 100,
    });
    expect(capped).toHaveLength(20);
    expect(capped.some((frame) => frame.frameId === "s_chrome")).toBe(false);

    const inclusive = readSession(ctx.db, {
      app: "Slack",
      from: NOW - 1000,
      to: NOW - 1000,
    });
    expect(inclusive.map((frame) => frame.frameId)).toEqual(["s_before"]);
  });

  it("readSession rejects an empty app or inverted window", () => {
    seed("s1", { app: "Slack", content: "hello", capturedAt: NOW });
    expect(readSession(ctx.db, { app: "", from: 0, to: NOW })).toEqual([]);
    expect(readSession(ctx.db, { app: "Slack", from: NOW, to: NOW - 1 })).toEqual([]);
  });
});
