import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SeenConfig } from "../src/config";
import { getMeta, isCapturePaused, openDb, type DB } from "../src/db/index";
import { closeDbAndRemoveTempHome } from "./temp-cleanup";
import { addDays, dateKey, startOfDay } from "../src/core/time";
import { setCapturePausedState, touchCaptureAgent } from "../src/memory/capture";
import { getCaptureStatus, getStats } from "../src/memory/stats";
import { getTimeReport, UNCLASSIFIED_PROJECT } from "../src/memory/time";

const home = mkdtempSync(join(tmpdir(), "seen-a2-stats-"));
process.env.SEEN_HOME = home;
const db: DB = openDb(join(home, "seen.db"));

afterAll(() => {
  if (process.env.SEEN_HOME === home) delete process.env.SEEN_HOME;
  closeDbAndRemoveTempHome(db, home);
});

beforeEach(() => {
  db.exec(`
    DELETE FROM wiki_facts;
    DELETE FROM wiki_relations;
    DELETE FROM wiki_pages;
    DELETE FROM chronicle;
    DELETE FROM chat_turns;
    DELETE FROM chat_threads;
    DELETE FROM open_loops;
    DELETE FROM todos;
    DELETE FROM nudges;
    DELETE FROM llm_calls;
    DELETE FROM frames;
    DELETE FROM time_ledger;
    DELETE FROM time_rules;
    DELETE FROM capture_agents;
    DELETE FROM meta;
  `);
});

const config: SeenConfig = {
  port: 7333,
  name: "",
  timezone: "",
  capture: {
    enabled: true,
    intervalMs: 8000,
    dedupeWindowSecs: 300,
    maxContentChars: 80000,
    clipboard: false,
    blacklistApps: ["Seen", "Koi", "Goldfish"],
    blacklistDomains: ["bank.example.com"],
    boilerplateEnabled: true,
  },
  redactionEnabled: true,
  llm: {
    provider: "off",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "",
    chatModel: "gpt-4.1",
    backgroundModel: "gpt-4.1-mini",
    embeddingModel: "",
    temperature: 0.4,
    maxOutputTokens: 1400,
  },
  voice: {
    enabled: true,
    autoSend: true,
    speakReplies: false,
    hexCliPath: "",
  },
  schedules: { chronicleMinutes: 5, wikiHour: 2, briefHour: 8 },
};

const ts = (date: Date): number => Math.floor(date.getTime() / 1000);
const nowTs = (): number => Math.floor(Date.now() / 1000);

let frameSeq = 0;

function seedFrame(capturedAt: number, lastSeenAt: number, app = "Code"): string {
  const id = `snap_${++frameSeq}`;
  db.query(
    "INSERT INTO frames(frame_id, content, app, window_title, captured_at, last_seen_at, content_hash, surface) VALUES (?,?,?,?,?,?,?,?)",
  ).run(id, `synthetic frame ${id}`, app, "Synthetic window", capturedAt, lastSeenAt, `hash_${id}`, "code|");
  return id;
}

function seedLedger(hourTs: number, app: string, title: string, seconds: number, domain = ""): void {
  db.query(
    "INSERT INTO time_ledger(hour_ts, app, domain, title, seconds) VALUES (?,?,?,?,?)",
  ).run(hourTs, app, domain, title, seconds);
}

describe("getStats", () => {
  test("returns counts, today's tracked time, top lists and LLM usage", () => {
    const start = startOfDay(new Date());
    const startTs = ts(start);
    const ledgerTs = startTs + 9 * 3600;
    const recent = nowTs();

    db.query(
      "INSERT INTO time_rules(rule_id, name, match_app, match_domain, match_title, project, source, enabled, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
    ).run("r1", "Alpha", "Code", null, null, "Alpha", "user", 1, 100);
    seedLedger(ledgerTs, "Code", "repo", 120, "github.com");
    seedLedger(ledgerTs, "Chrome", "docs", 60, "docs.example.com");
    seedLedger(ledgerTs, "Finder", "files", 30);

    const yesterday = addDays(start, -1);
    yesterday.setHours(12, 0, 0, 0);
    seedFrame(recent - 100, recent - 10);
    seedFrame(recent - 50, recent - 5, "Chrome");
    seedFrame(ts(yesterday) - 500, ts(yesterday));

    db.query(
      "INSERT INTO chronicle(chronicle_id, level, period_key, summary_text, generated_at) VALUES (?,?,?,?,?)",
    ).run("c1", "day", dateKey(start), "Synthetic day", recent);
    db.query(
      "INSERT INTO wiki_pages(slug, type, title, first_seen, last_seen, updated_at) VALUES (?,?,?,?,?,?)",
    ).run("alpha", "project", "Alpha", recent - 1000, recent, recent);
    db.query(
      "INSERT INTO wiki_facts(slug, fact, created_at, last_confirmed_at, invalid_at) VALUES (?,?,?,?,?)",
    ).run("alpha", "Ships on Fridays", recent, recent, null);
    db.query(
      "INSERT INTO wiki_facts(slug, fact, created_at, last_confirmed_at, invalid_at) VALUES (?,?,?,?,?)",
    ).run("alpha", "Old fact", recent, recent, recent);

    db.query(
      "INSERT INTO open_loops(loop_id, title, created_at, updated_at) VALUES (?,?,?,?)",
    ).run("l1", "Open loop", recent, recent);
    db.query(
      "INSERT INTO open_loops(loop_id, title, status, created_at, updated_at, closed_at) VALUES (?,?,?,?,?,?)",
    ).run("l2", "Closed loop", "done", recent, recent, recent);
    db.query(
      "INSERT INTO todos(todo_id, title, status, created_at) VALUES (?,?,?,?)",
    ).run("t1", "Open todo", "open", recent);
    db.query(
      "INSERT INTO todos(todo_id, title, status, created_at, completed_at) VALUES (?,?,?,?,?)",
    ).run("t2", "Done todo", "done", recent, recent);

    db.query(
      "INSERT INTO chat_threads(thread_id, title, created_at, updated_at) VALUES (?,?,?,?)",
    ).run("th1", "Chat", recent, recent);
    db.query(
      "INSERT INTO chat_turns(turn_id, thread_id, role, content, created_at) VALUES (?,?,?,?,?)",
    ).run("turn1", "th1", "user", "hello", recent);
    db.query(
      "INSERT INTO chat_turns(turn_id, thread_id, role, content, created_at) VALUES (?,?,?,?,?)",
    ).run("turn2", "th1", "assistant", "hi", recent);
    db.query(
      "INSERT INTO llm_calls(kind, model, input_tokens, output_tokens, cached_tokens, created_at) VALUES (?,?,?,?,?,?)",
    ).run("chat", "gpt-4.1", 100, 20, 5, recent);
    db.query(
      "INSERT INTO llm_calls(kind, model, input_tokens, output_tokens, cached_tokens, created_at) VALUES (?,?,?,?,?,?)",
    ).run("background", "gpt-4.1-mini", 50, 10, 0, recent);

    const report = getTimeReport(db, { period: "today" });
    expect(report.projectSeconds).toBe(120);
    expect(report.unclassifiedSeconds).toBe(90);
    expect(report.projects.at(-1)!.project).toBe(UNCLASSIFIED_PROJECT);

    const stats = getStats(db, config);
    expect(stats.frames).toBe(3);
    expect(stats.framesToday).toBe(2);
    expect(stats.chronicles).toBe(1);
    expect(stats.wikiPages).toBe(1);
    expect(stats.wikiFacts).toBe(1);
    expect(stats.openLoops).toBe(1);
    expect(stats.todosOpen).toBe(1);
    expect(stats.chatTurns).toBe(2);
    expect(stats.trackedSecondsToday).toBe(210);
    expect(stats.topApps).toEqual([
      { app: "Code", seconds: 120 },
      { app: "Chrome", seconds: 60 },
      { app: "Finder", seconds: 30 },
    ]);
    expect(stats.topDomains).toEqual([
      { domain: "github.com", seconds: 120 },
      { domain: "docs.example.com", seconds: 60 },
    ]);
    expect(stats.topProjects).toEqual([{ project: "Alpha", seconds: 120 }]);
    expect(stats.usage).toEqual({ inputTokens: 150, outputTokens: 30, cachedTokens: 5, calls: 2 });
    expect(stats.lastFrameAt).toBe(recent - 5);
  });
});

describe("getCaptureStatus and capture state", () => {
  test("freezes state, pauses capture and tracks agent/frame freshness", () => {
    const empty = getCaptureStatus(db, config);
    expect(empty).toEqual({
      enabled: true,
      paused: false,
      intervalMs: 8000,
      lastFrameAt: null,
      agentSeenAt: null,
      framesToday: 0,
      framesCapturedToday: 0,
      blacklistApps: ["Seen", "Koi", "Goldfish"],
      blacklistDomains: ["bank.example.com"],
      redactionEnabled: true,
    });

    setCapturePausedState(db, true);
    expect(getMeta(db, "capture_paused")).toBe("1");
    expect(isCapturePaused(db)).toBe(true);
    expect(getCaptureStatus(db, config).paused).toBe(true);
    setCapturePausedState(db, false);
    expect(getCaptureStatus(db, config).paused).toBe(false);

    const now = nowTs();
    const t0 = now - 100;
    touchCaptureAgent(db, "agent-1", "Code", "win32", t0);
    touchCaptureAgent(db, "agent-1", "Code", "win32", t0 + 50);
    touchCaptureAgent(db, "agent-2", "Chrome", "win32", t0 + 60);

    const agent = db
      .query("SELECT * FROM capture_agents WHERE client_id = 'agent-1'")
      .get() as { first_seen_at: number; last_seen_at: number; frames: number; last_app: string };
    expect(agent.frames).toBe(2);
    expect(agent.first_seen_at).toBe(t0);
    expect(agent.last_seen_at).toBe(t0 + 50);
    expect(agent.last_app).toBe("Code");

    const start = startOfDay(new Date());
    const yesterday = addDays(start, -1);
    yesterday.setHours(12, 0, 0, 0);
    seedFrame(now - 30, now - 20);
    seedFrame(ts(yesterday) - 500, ts(yesterday));
    seedFrame(ts(yesterday) - 200, now - 5);

    const status = getCaptureStatus(db, config);
    expect(status.lastFrameAt).toBe(now - 5);
    expect(status.agentSeenAt).toBe(t0 + 60);
    expect(status.framesToday).toBe(2);
    expect(status.framesCapturedToday).toBe(1);
    expect(status.intervalMs).toBe(8000);
    expect(status.redactionEnabled).toBe(true);
    expect(status.blacklistApps).toEqual(["Seen", "Koi", "Goldfish"]);
    expect(status.blacklistDomains).toEqual(["bank.example.com"]);
  });
});
