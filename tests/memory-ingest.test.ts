import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { CaptureFrame } from "@shared/types";
import { setCapturePaused } from "../src/db";
import { getFrame } from "../src/memory/frames";
import { getWorkingMemory } from "../src/memory/activity";
import { searchMemory } from "../src/memory/search";
import { ingestFrame, ingestFrames } from "../src/memory/ingest";
import { learnBoilerplate, refitBoilerplate, stripBoilerplate } from "../src/memory/boilerplate";
import {
  countRows,
  createTestContext,
  destroyTestContext,
  seedFrame,
  seedWorkingMemory,
  tweakConfig,
  type TestContext,
} from "./memory-fixtures";

const NOW = 1_800_000_000;
const CHROME = [
  "Inbox",
  "Compose",
  "Reply",
  "Forward",
  "Archive",
  "Delete",
  "More",
  "Search mail",
];

let ctx: TestContext;

beforeEach(() => {
  ctx = createTestContext();
});

afterEach(() => {
  destroyTestContext(ctx);
});

function frame(overrides: Partial<CaptureFrame> = {}): CaptureFrame {
  return {
    app: "Google Chrome",
    windowTitle: "Docs",
    content: "A page about the quarterly release plan and its milestones.",
    ...overrides,
  };
}

describe("ingestFrame normalization and storage", () => {
  it("normalizes app, title, URL and focus, and stores one frame", () => {
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({
        app: "  Google   Chrome ",
        windowTitle: "  Docs\nPage  ",
        url: "example.com/a#section",
        content: "Line one\nLine two",
        capturedAt: NOW - 5,
        focused: { name: "  Search  ", role: "textfield", path: ["Docs", " Search "] },
      }),
      { now: NOW },
    );

    expect(result.inserted).toBe(true);
    expect(result.updated).toBe(false);
    expect(result.sightingCount).toBe(1);
    expect(countRows(ctx.db, "frames")).toBe(1);

    const stored = getFrame(ctx.db, result.frameId);
    expect(stored).not.toBeNull();
    expect(stored!.app).toBe("Google Chrome");
    expect(stored!.windowTitle).toBe("Docs Page");
    expect(stored!.url).toBe("https://example.com/a");
    expect(stored!.domain).toBe("example.com");
    expect(stored!.surface).toBe("google chrome|example.com");
    expect(stored!.capturedAt).toBe(NOW - 5);
    expect(stored!.lastSeenAt).toBe(NOW);
    expect(stored!.content).toBe("Line one\nLine two");
    expect(stored!.body).toBe("Line one\nLine two");
    expect(stored!.focusedName).toBe("Search");
    expect(stored!.focusedRole).toBe("textfield");
    expect(stored!.focusedPath).toEqual(["Docs", "Search"]);
    expect(stored!.trust).toBe("untrusted");
    expect(stored!.sensitive).toBe(false);
  });

  it("falls back to body when content is empty", () => {
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ content: "   ", body: "Body-only frame with enough text to store." }),
      { now: NOW },
    );
    expect(result.inserted).toBe(true);
    expect(getFrame(ctx.db, result.frameId)!.content).toBe(
      "Body-only frame with enough text to store.",
    );
  });

  it("caps content and body at maxContentChars", () => {
    const config = tweakConfig(ctx.config, { capture: { maxContentChars: 1000 } });
    const result = ingestFrame(
      ctx.db,
      config,
      frame({ content: "alpha beta gamma ".repeat(500) }),
      { now: NOW },
    );
    const stored = getFrame(ctx.db, result.frameId)!;
    expect(stored.content.length).toBeLessThanOrEqual(1000);
    expect(stored.body.length).toBeLessThanOrEqual(1000);
  });

  it("ignores empty frames without writing a row", () => {
    expect(ingestFrame(ctx.db, ctx.config, frame({ content: " \n\t " }), { now: NOW }).ignored).toBe(
      "empty",
    );
    expect(countRows(ctx.db, "frames")).toBe(0);
    expect(countRows(ctx.db, "working_memory")).toBe(0);
  });

  it("ignores frames while capture is paused", () => {
    setCapturePaused(ctx.db, true);
    const result = ingestFrame(ctx.db, ctx.config, frame(), { now: NOW });
    expect(result.ignored).toBe("paused");
    expect(result.frameId).toBe("");
    expect(countRows(ctx.db, "frames")).toBe(0);
    setCapturePaused(ctx.db, false);
    expect(ingestFrame(ctx.db, ctx.config, frame(), { now: NOW }).inserted).toBe(true);
  });
});

describe("ingestFrame redaction", () => {
  it("redacts secrets in both content and body before storage", () => {
    const secret = "sk-proj-" + "abcdefghijklmnopqrstuvwx";
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({
        content: `Set api_key = "${secret}" then check the quarterly report.`,
        body: `Settings\nSet api_key = "${secret}" then check the quarterly report.`,
      }),
      { now: NOW },
    );

    expect(result.redactions).toBeGreaterThanOrEqual(1);
    const stored = getFrame(ctx.db, result.frameId)!;
    expect(stored.content).not.toContain(secret);
    expect(stored.body).not.toContain(secret);
    expect(stored.content).toContain("quarterly report");
    expect(stored.sensitive).toBe(true);
  });

  it("redacts the URL field and keeps the domain", () => {
    const secret = "tok_live_123456";
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({
        content: "A callback page with a token in the address bar.",
        url: `https://app.example.com/cb?access_token=${secret}&state=xyz`,
      }),
      { now: NOW },
    );
    const stored = getFrame(ctx.db, result.frameId)!;
    expect(stored.url).not.toBeNull();
    expect(stored.url).not.toContain(secret);
    expect(stored.url).toContain("state=xyz");
    expect(stored.domain).toBe("app.example.com");
    expect(stored.sensitive).toBe(true);
    expect(result.redactions).toBeGreaterThanOrEqual(1);
  });

  it("does not store a URL that redaction replaced wholesale", () => {
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({
        content: "An internal admin page.",
        url: "https://alice:s3cr3t@internal.example.com/admin",
      }),
      { now: NOW },
    );
    const stored = getFrame(ctx.db, result.frameId)!;
    expect(stored.url).toBeNull();
    expect(stored.domain).toBe("internal.example.com");
    expect(stored.sensitive).toBe(true);
  });

  it("stores raw text when redaction is disabled", () => {
    const secret = "sk-proj-" + "abcdefghijklmnopqrstuvwx";
    const config = tweakConfig(ctx.config, { redactionEnabled: false });
    const result = ingestFrame(
      ctx.db,
      config,
      frame({ content: `Set api_key = "${secret}" now.` }),
      { now: NOW },
    );
    const stored = getFrame(ctx.db, result.frameId)!;
    expect(stored.content).toContain(secret);
    expect(stored.sensitive).toBe(false);
    expect(result.redactions).toBe(0);
  });
});

describe("ingestFrame blacklist", () => {
  it("blocks a blacklisted app by case-insensitive substring", () => {
    const config = tweakConfig(ctx.config, { capture: { blacklistApps: ["slack"] } });
    const result = ingestFrame(ctx.db, config, frame({ app: "Slack (work)" }), { now: NOW });
    expect(result.ignored).toBe("blacklisted");
    expect(countRows(ctx.db, "frames")).toBe(0);
  });

  it("blocks domain equality and subdomain suffixes, not lookalikes", () => {
    const config = tweakConfig(ctx.config, { capture: { blacklistDomains: ["example.com"] } });
    expect(
      ingestFrame(ctx.db, config, frame({ domain: "example.com" }), { now: NOW }).ignored,
    ).toBe("blacklisted");
    expect(
      ingestFrame(ctx.db, config, frame({ domain: "mail.example.com" }), { now: NOW }).ignored,
    ).toBe("blacklisted");
    expect(
      ingestFrame(ctx.db, config, frame({ domain: "notexample.com" }), { now: NOW }).inserted,
    ).toBe(true);
  });

  it("lets explicit user content through the default Seen blacklist", () => {
    const chat = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ app: "Seen", content: "Chat exchange folded into memory.", source: "chat", trust: "user" }),
      { now: NOW },
    );
    expect(chat.inserted).toBe(true);
    const cli = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ app: "Seen CLI", content: "A note from the command line.", source: "cli", trust: "user" }),
      { now: NOW + 10 },
    );
    expect(cli.inserted).toBe(true);
    const screen = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ app: "Seen", content: "A screen frame from Seen itself." }),
      { now: NOW + 20 },
    );
    expect(screen.ignored).toBe("blacklisted");
  });
});

describe("ingestFrame dedupe and time credit", () => {
  it("updates one row on re-sighting instead of inserting", () => {
    const content = "Dedupe test content that stays exactly the same across sightings.";
    const first = ingestFrame(ctx.db, ctx.config, frame({ content }), { now: NOW });
    const second = ingestFrame(ctx.db, ctx.config, frame({ content }), { now: NOW + 10 });
    const third = ingestFrame(ctx.db, ctx.config, frame({ content }), { now: NOW + 1000 });

    expect(second.frameId).toBe(first.frameId);
    expect(second.updated).toBe(true);
    expect(third.frameId).toBe(first.frameId);
    expect(countRows(ctx.db, "frames")).toBe(1);
    expect(third.sightingCount).toBe(3);
    expect(third.durationS).toBe(34); // first 8s slice, then 10s, then the 16s cap
    const stored = getFrame(ctx.db, first.frameId)!;
    expect(stored.sightingCount).toBe(3);
    expect(stored.lastSeenAt).toBe(NOW + 1000);
    expect(stored.durationS).toBe(34);

    const ledger = ctx.db.query("SELECT hour_ts, seconds FROM time_ledger ORDER BY hour_ts").all() as Array<{
      hour_ts: number;
      seconds: number;
    }>;
    // First insert credits one interval (8s); each re-sighting credits elapsed.
    expect(ledger).toHaveLength(1);
    expect(ledger[0]!.hour_ts).toBe(NOW);
    expect(ledger[0]!.seconds).toBe(34);

    const agent = ctx.db
      .query("SELECT client_id, frames, last_app, platform FROM capture_agents")
      .get() as { client_id: string; frames: number; last_app: string; platform: string | null };
    expect(agent.client_id).toBe("local");
    expect(agent.frames).toBe(3);
    expect(agent.last_app).toBe("Google Chrome");
    expect(agent.platform).toBeNull();
  });

  it("merges focus-only moves and keeps the latest breadcrumb", () => {
    const content = "Same content, different focused field.";
    const one = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ content, focused: { name: "Search" } }),
      { now: NOW },
    );
    const two = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ content, focused: { name: "Address bar" } }),
      { now: NOW + 10 },
    );
    expect(two.frameId).toBe(one.frameId);
    expect(two.updated).toBe(true);
    expect(countRows(ctx.db, "frames")).toBe(1);
    expect(getFrame(ctx.db, one.frameId)?.focusedName).toBe("Address bar");
  });

  it("ignores a volatile window-title line when deduping", () => {
    const content = "A stable article body about valid time and transaction time.";
    const one = ingestFrame(
      ctx.db,
      ctx.config,
      frame({
        app: "Brave",
        windowTitle: "Bitemporal data, explained - Brave",
        content: `Bitemporal data, explained - Memory usage - 95.2 MB\n${content}`,
      }),
      { now: NOW },
    );
    const two = ingestFrame(
      ctx.db,
      ctx.config,
      frame({
        app: "Brave",
        windowTitle: "Bitemporal data, explained - Brave",
        content: `Bitemporal data, explained\n${content}`,
      }),
      { now: NOW + 10 },
    );
    expect(two.frameId).toBe(one.frameId);
    expect(countRows(ctx.db, "frames")).toBe(1);
    expect(getFrame(ctx.db, one.frameId)?.body).toContain("Memory usage");
  });

  it("merges a frame whose only change is a volatile timer line", () => {
    const body = "A stable article body about bitemporal data.\nIt explains valid time and transaction time in plain language.";
    const one = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ app: "Brave", content: `Deep diving for 18m 47s\n${body}` }),
      { now: NOW },
    );
    const two = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ app: "Brave", content: `Deep diving for 18m 56s\n${body}` }),
      { now: NOW + 10 },
    );
    expect(two.frameId).toBe(one.frameId);
    expect(two.updated).toBe(true);
    expect(countRows(ctx.db, "frames")).toBe(1);
  });

  it("does not merge a substantive line change", () => {
    const one = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ app: "Brave", content: "Quarterly launch plan.\nThe owner is the platform team." }),
      { now: NOW },
    );
    const two = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ app: "Brave", content: "Annual launch plan.\nThe owner is the platform team." }),
      { now: NOW + 10 },
    );
    expect(two.frameId).not.toBe(one.frameId);
    expect(countRows(ctx.db, "frames")).toBe(2);
  });

  it("records hourly activity events for a frame", () => {
    const one = ingestFrame(ctx.db, ctx.config, frame({ content: "Activity event test body." }), { now: NOW });
    ingestFrame(
      ctx.db,
      ctx.config,
      frame({ content: "Activity event test body." }),
      { now: NOW + 8 },
    );
    const event = ctx.db.query("SELECT sightings, seconds FROM activity_events WHERE frame_id = ?").get(one.frameId) as {
      sightings: number;
      seconds: number;
    };
    expect(event.sightings).toBe(2);
    expect(event.seconds).toBeGreaterThan(0);
  });

  it("blocks Seen's own UI by loopback port", () => {
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({
        app: "Brave",
        windowTitle: "Seen - Brave",
        url: `http://localhost:${ctx.config.port}/`,
        content: "Seen UI content that must not be remembered.",
      }),
      { now: NOW },
    );
    expect(result.ignored).toBe("blacklisted");
    expect(countRows(ctx.db, "frames")).toBe(0);
  });

  it("blocks Seen's own tab even when the captured URL points elsewhere", () => {
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({
        app: "Brave",
        windowTitle: "Seen - Brave",
        url: "https://opencode.ai/inference/go/openai/v1",
        content: "Seen UI content that must not be remembered.",
      }),
      { now: NOW },
    );
    expect(result.ignored).toBe("blacklisted");
    expect(countRows(ctx.db, "frames")).toBe(0);
  });

  it("never stores lock screen or credential UI", () => {
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ app: "LockApp", windowTitle: "Windows", content: "Lock screen content." }),
      { now: NOW },
    );
    expect(result.ignored).toBe("blacklisted");
    expect(countRows(ctx.db, "frames")).toBe(0);
  });

  it("skips a focused password field", () => {
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({
        content: "login form with a password field",
        focused: { name: "Password", role: "Password" },
      }),
      { now: NOW },
    );
    expect(result.ignored).toBe("secure_input");
    expect(countRows(ctx.db, "frames")).toBe(0);
  });

  it("canonicalizes loopback hosts in the surface key", () => {
    const one = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ app: "Brave", url: "http://127.0.0.1:9000/a", domain: "127.0.0.1", content: "Loopback body." }),
      { now: NOW },
    );
    const two = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ app: "Brave", url: "http://localhost:9000/a", domain: "localhost", content: "Loopback body." }),
      { now: NOW + 10 },
    );
    expect(two.frameId).toBe(one.frameId);
    expect(getFrame(ctx.db, one.frameId)?.surface).toBe("brave|localhost");
  });

  it("updates title and URL on re-sighting when they become available", () => {
    const content = "A page about the release notes for the desktop application.";
    const first = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ content, windowTitle: "", url: "https://news.example.com/one" }),
      { now: NOW },
    );
    ingestFrame(
      ctx.db,
      ctx.config,
      frame({ content, windowTitle: "Release notes", url: "https://news.example.com/two#top" }),
      { now: NOW + 10 },
    );
    const stored = getFrame(ctx.db, first.frameId)!;
    expect(stored.windowTitle).toBe("Release notes");
    expect(stored.url).toBe("https://news.example.com/two");
    expect(stored.domain).toBe("news.example.com");
    expect(countRows(ctx.db, "frames")).toBe(1);
  });

  it("credits re-sighting time to the hour it happened in", () => {
    const content = "Hour ledger test content.";
    ingestFrame(ctx.db, ctx.config, frame({ content }), { now: NOW });
    ingestFrame(ctx.db, ctx.config, frame({ content }), { now: NOW + 3700 });
    const ledger = ctx.db
      .query("SELECT hour_ts, seconds FROM time_ledger ORDER BY hour_ts")
      .all() as Array<{ hour_ts: number; seconds: number }>;
    expect(ledger).toHaveLength(2);
    expect(ledger[0]!.hour_ts).toBe(NOW);
    expect(ledger[0]!.seconds).toBe(8);
    expect(ledger[1]!.hour_ts).toBe(NOW + 3600);
    expect(ledger[1]!.seconds).toBe(16);
  });

  it("records the capture agent id and platform passed in options", () => {
    ingestFrame(ctx.db, ctx.config, frame({ clientId: "agent-frame" }), {
      now: NOW,
      clientId: "agent-option",
      platform: "win32",
    });
    const agent = ctx.db
      .query("SELECT client_id, frames, platform FROM capture_agents")
      .get() as { client_id: string; frames: number; platform: string };
    expect(agent.client_id).toBe("agent-option");
    expect(agent.frames).toBe(1);
    expect(agent.platform).toBe("win32");
  });
});

describe("working memory", () => {
  it("adds a new frame to working memory once", () => {
    const first = ingestFrame(ctx.db, ctx.config, frame(), { now: NOW });
    ingestFrame(ctx.db, ctx.config, frame(), { now: NOW + 10 });
    expect(countRows(ctx.db, "working_memory")).toBe(1);
    const working = getWorkingMemory(ctx.db, { limit: 10 });
    expect(working).toHaveLength(1);
    expect(working[0]!.frameId).toBe(first.frameId);
    expect(working[0]!.content.length).toBeGreaterThan(0);
  });

  it("evicts the lowest relevance then oldest entry at capacity 2000", () => {
    ctx.db.transaction(() => {
      for (let i = 0; i < 2000; i += 1) {
        const id = `seed_wm_${i}`;
        seedFrame(ctx.db, {
          id,
          app: "Seed",
          content: `Seed frame ${i}`,
          capturedAt: NOW - 5000 + i,
        });
        seedWorkingMemory(ctx.db, id, NOW - 5000 + i, i === 0 ? 0.1 : 1);
      }
    })();

    const result = ingestFrame(ctx.db, ctx.config, frame({ app: "Fresh" }), { now: NOW });
    expect(countRows(ctx.db, "working_memory")).toBe(2000);
    const evicted = ctx.db
      .query("SELECT COUNT(*) AS n FROM working_memory WHERE frame_id = 'seed_wm_0'")
      .get() as { n: number };
    expect(evicted.n).toBe(0);
    const fresh = ctx.db
      .query("SELECT COUNT(*) AS n FROM working_memory WHERE frame_id = ?")
      .get(result.frameId) as { n: number };
    expect(fresh.n).toBe(1);
  });
});

describe("boilerplate", () => {
  function chromeFrame(index: number): CaptureFrame {
    return frame({
      app: "Gmail",
      windowTitle: "Gmail",
      url: null,
      domain: null,
      content: `${CHROME.join("\n")}\nQuarterly launch note ${index}: milestones and owners for widget ${index}.`,
    });
  }

  it("learns chrome and stops stripping it after the learning frames", () => {
    const ids: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const result = ingestFrame(ctx.db, ctx.config, chromeFrame(i), { now: NOW + i * 10 });
      ids.push(result.frameId);
    }

    const first = getFrame(ctx.db, ids[0]!)!;
    const seventh = getFrame(ctx.db, ids[6]!)!;
    const eighth = getFrame(ctx.db, ids[7]!)!;

    expect(first.content).toContain("Inbox");
    expect(seventh.content).not.toContain("Inbox");
    expect(seventh.content).toContain("Quarterly launch note 6");
    expect(eighth.content).not.toContain("Inbox");
    expect(eighth.body).toContain("Inbox");
    expect(countRows(ctx.db, "boilerplate_meta")).toBe(1);

    const meta = ctx.db.query("SELECT frames, detector_v FROM boilerplate_meta").get() as {
      frames: number;
      detector_v: number;
    };
    expect(meta.frames).toBe(8);
    expect(meta.detector_v).toBe(1);
  });

  it("respects boilerplateEnabled=false", () => {
    const config = tweakConfig(ctx.config, { capture: { boilerplateEnabled: false } });
    for (let i = 0; i < 8; i += 1) {
      const result = ingestFrame(ctx.db, config, chromeFrame(i), { now: NOW + i * 10 });
      const stored = getFrame(ctx.db, result.frameId)!;
      expect(stored.content).toContain("Inbox");
    }
    expect(countRows(ctx.db, "boilerplate_frags")).toBe(0);
  });

  it("does not learn long body lines as chrome", () => {
    const paragraph = "This is a substantive paragraph with detail that belongs to the document body, not the interface chrome around it.";
    for (let i = 0; i < 9; i += 1) {
      ingestFrame(
        ctx.db,
        ctx.config,
        frame({ app: "Gmail", windowTitle: "Long note", content: `${paragraph}\nRelease note ${i}` }),
        { now: NOW + i * 10 },
      );
    }
    const last = ctx.db.query("SELECT content FROM frames ORDER BY captured_at DESC LIMIT 1").get() as {
      content: string;
    };
    expect(last.content).toContain(paragraph);
  });

  it("refuses to strip when too little would remain", () => {
    for (let i = 0; i < 8; i += 1) {
      ingestFrame(ctx.db, ctx.config, chromeFrame(i), { now: NOW + i * 10 });
    }
    // Learning happened inside ingest; one direct call proves the standalone API.
    learnBoilerplate(ctx.db, "gmail|", "Inbox\nReply\nForward", NOW + 100);

    const short = stripBoilerplate(ctx.db, "gmail|", "Inbox\nReply\nForward");
    expect(short.stripped).toBe(0);
    expect(short.content).toBe("Inbox\nReply\nForward");

    const disabled = stripBoilerplate(ctx.db, "gmail|", `${CHROME.join("\n")}\n${"body ".repeat(20)}`, {
      enabled: false,
    });
    expect(disabled.stripped).toBe(0);

    const full = stripBoilerplate(
      ctx.db,
      "gmail|",
      `${CHROME.join("\n")}\nThis body is long enough to survive the strip guard easily.`,
    );
    expect(full.stripped).toBe(CHROME.length);
    expect(full.content).not.toContain("Inbox");
  });

  it("refits profiles from stored bodies", () => {
    for (let i = 0; i < 8; i += 1) {
      ingestFrame(ctx.db, ctx.config, chromeFrame(i), { now: NOW + i * 10 });
    }
    refitBoilerplate(ctx.db, "gmail|");
    const meta = ctx.db.query("SELECT frames, detector_v FROM boilerplate_meta WHERE surface = 'gmail|'").get() as {
      frames: number;
      detector_v: number;
    };
    expect(meta.frames).toBe(8);
    expect(meta.detector_v).toBe(1);
    const inbox = ctx.db
      .query("SELECT df, total FROM boilerplate_frags WHERE surface = 'gmail|' AND text = 'Inbox'")
      .get() as { df: number; total: number };
    expect(inbox.df).toBe(8);
    expect(inbox.total).toBe(8);
    const unique = ctx.db
      .query("SELECT COUNT(*) AS n FROM boilerplate_frags WHERE surface = 'gmail|' AND df < 2")
      .get() as { n: number };
    expect(unique.n).toBe(0);
  });
});

describe("ingestFrames", () => {
  it("returns one result per frame in order", () => {
    const results = ingestFrames(
      ctx.db,
      ctx.config,
      [frame({ content: "First frame content." }), frame({ content: "  " }), frame({ content: "Third frame content." })],
      { now: NOW },
    );
    expect(results).toHaveLength(3);
    expect(results[0]!.inserted).toBe(true);
    expect(results[1]!.ignored).toBe("empty");
    expect(results[2]!.inserted).toBe(true);
    expect(countRows(ctx.db, "frames")).toBe(2);
  });
});

describe("ingest then read", () => {
  it("makes an ingested frame searchable and opens it by id", () => {
    const content = "Quarterly launch review with Priya Sharma and the platform team.";
    const result = ingestFrame(
      ctx.db,
      ctx.config,
      frame({ app: "Google Chrome", url: "https://docs.example.com/launch", content }),
      { now: NOW },
    );
    ingestFrame(
      ctx.db,
      ctx.config,
      frame({ app: "Google Chrome", url: "https://docs.example.com/launch", content }),
      { now: NOW + 10 },
    );

    const hits = searchMemory(ctx.db, { query: "Priya" });
    expect(hits.map((hit) => hit.frameId)).toEqual([result.frameId]);
    expect(getFrame(ctx.db, hits[0]!.frameId)!.content).toBe(content);
    expect(getWorkingMemory(ctx.db, { limit: 5 })[0]!.frameId).toBe(result.frameId);
  });
});
