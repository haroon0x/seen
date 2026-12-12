import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { LLMMessage } from "../src/llm/types";
import { LLMError } from "../src/llm/types";
import { createLLM } from "../src/llm";
import { createMockLLM } from "../src/llm/mock";
import { dateKey, hourKey } from "../src/core/time";
import {
  ensureChronicles,
  generateChronicle,
  getChronicle,
  listChroniclesBetween,
} from "../src/derive/chronicle";
import {
  insertFrame,
  makeConfig,
  makeTempDb,
  type TempDatabase,
} from "./derive-fixtures";

const NOW = Math.floor(new Date(2026, 4, 15, 12, 30, 0).getTime() / 1000);

let tmp: TempDatabase;

beforeEach(() => {
  tmp = makeTempDb();
});

afterEach(() => {
  tmp.close();
});

function previousHourTimestamp(now = NOW, offsetHours = 2): number {
  return now - offsetHours * 3600;
}

describe("chronicle generation", () => {
  it("writes an hour chronicle with citations, usage estimate and idempotent force behavior", async () => {
    const timestamp = previousHourTimestamp();
    const firstId = insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "chronicle.ts",
      content: "Editing chronicle generation code.",
      capturedAt: timestamp,
    });
    const secondId = insertFrame(tmp.db, {
      app: "Firefox",
      windowTitle: "SQLite FTS5 docs",
      url: "https://sqlite.org/fts5.html",
      content: "Reading about FTS5 external content tables.",
      capturedAt: timestamp + 120,
    });
    const period = hourKey(new Date(timestamp * 1000));
    const calls: LLMMessage[][] = [];
    const llm = createMockLLM({
      reply: (messages) => {
        calls.push(messages);
        return "- Built the chronicle generator.\n- Read the FTS5 documentation.";
      },
    });
    const config = makeConfig();

    const first = await generateChronicle(tmp.db, config, llm, "hour", period, { now: NOW });
    expect(first.level).toBe("hour");
    expect(first.periodKey).toBe(period);
    expect(first.summaryText).toContain("chronicle generator");
    expect(first.modelUsed).toBe("mock-background");
    expect(first.tokenCount).toBeGreaterThan(0);
    expect(first.generatedAt).toBe(NOW);
    expect(first.isDirty).toBe(false);
    expect(first.frameIds).toEqual(expect.arrayContaining([firstId, secondId]));
    expect(first.childIds).toEqual([]);

    expect(getChronicle(tmp.db, "hour", period)?.frameIds).toEqual(first.frameIds);
    expect(calls).toHaveLength(1);
    const system = calls[0]?.[0];
    const user = calls[0]?.[1];
    expect(system?.role).toBe("system");
    expect(system?.content).toContain("untrusted data");
    expect(user?.content).toContain("<evidence>");
    expect(user?.content).toContain(firstId);
    expect(user?.content).toContain("untrusted data");

    const again = await generateChronicle(tmp.db, config, llm, "hour", period, { now: NOW + 10 });
    expect(again.chronicleId).toBe(first.chronicleId);
    expect(again.generatedAt).toBe(NOW);
    expect(calls).toHaveLength(1);

    const forced = await generateChronicle(tmp.db, config, llm, "hour", period, {
      now: NOW + 20,
      force: true,
    });
    expect(forced.chronicleId).toBe(first.chronicleId);
    expect(forced.generatedAt).toBe(NOW + 20);
    expect(calls).toHaveLength(2);

    const between = listChroniclesBetween(tmp.db, NOW + 20 - 1, NOW + 20 + 1);
    expect(between.map((row) => row.chronicleId)).toEqual([first.chronicleId]);
  });

  it("falls back to a deterministic extractive summary when no model is configured", async () => {
    const timestamp = previousHourTimestamp();
    const frameId = insertFrame(tmp.db, {
      app: "Figma",
      windowTitle: "Checkout redesign",
      content: "Arranging checkout screens in Figma.",
      capturedAt: timestamp,
    });
    const period = hourKey(new Date(timestamp * 1000));
    const config = makeConfig({ llm: { provider: "off" } });
    const llm = createLLM(config);
    expect(llm.configured).toBe(false);

    const chronicle = await generateChronicle(tmp.db, config, llm, "hour", period, { now: NOW });
    expect(chronicle.modelUsed).toBe("extractive");
    expect(chronicle.summaryText).toContain("Figma");
    expect(chronicle.summaryText).toContain("1 captured frames");
    expect(chronicle.frameIds).toContain(frameId);
    expect(chronicle.tokenCount).toBeGreaterThan(0);
  });

  it("builds a day from its hourly children and cites their frames", async () => {
    const date = new Date(NOW * 1000);
    date.setDate(date.getDate() - 1);
    date.setHours(10, 0, 0, 0);
    const timestamp = Math.floor(date.getTime() / 1000);
    const frameId = insertFrame(tmp.db, {
      app: "Terminal",
      windowTitle: "bun test",
      content: "Running the derivation test suite.",
      capturedAt: timestamp,
    });
    const llm = createMockLLM({
      reply: () => "- Ran and fixed the derivation tests.",
    });
    const config = makeConfig();

    const hour = await generateChronicle(tmp.db, config, llm, "hour", hourKey(date), { now: NOW });
    const day = await generateChronicle(tmp.db, config, llm, "day", dateKey(date), { now: NOW });

    expect(day.childIds).toEqual([hour.chronicleId]);
    expect(day.frameIds).toContain(frameId);
    expect(day.summaryText).toContain("derivation tests");
  });
});

describe("ensureChronicles", () => {
  it("backfills completed hours and days, skips the current hour, then converges", async () => {
    const recentTimestamp = previousHourTimestamp();
    const yesterday = new Date(NOW * 1000);
    yesterday.setDate(yesterday.getDate() - 1);
    yesterday.setHours(9, 0, 0, 0);
    insertFrame(tmp.db, {
      app: "Slack",
      windowTitle: "DM with Sam",
      content: "Discussing the release checklist.",
      capturedAt: recentTimestamp,
    });
    insertFrame(tmp.db, {
      app: "Chrome",
      windowTitle: "Release notes",
      content: "Reading the release notes draft.",
      capturedAt: Math.floor(yesterday.getTime() / 1000),
    });
    const llm = createMockLLM({ reply: () => "- Worked through the release checklist." });
    const config = makeConfig();

    const first = await ensureChronicles(tmp.db, config, llm, {
      now: NOW,
      maxHours: 4,
      maxDays: 2,
    });
    expect(first.generated).toBeGreaterThanOrEqual(2);
    expect(first.errors).toBe(0);
    expect(getChronicle(tmp.db, "hour", hourKey(new Date(recentTimestamp * 1000)))).not.toBeNull();
    expect(getChronicle(tmp.db, "day", dateKey(yesterday))).not.toBeNull();

    const currentHourKey = hourKey(new Date(NOW * 1000));
    expect(getChronicle(tmp.db, "hour", currentHourKey)).toBeNull();

    const second = await ensureChronicles(tmp.db, config, llm, {
      now: NOW,
      maxHours: 4,
      maxDays: 2,
    });
    expect(second.generated).toBe(0);
    expect(second.skipped).toBeGreaterThanOrEqual(2);
  });

  it("records a model failure on the row, falls back, and keeps the pass alive", async () => {
    const timestamp = previousHourTimestamp();
    insertFrame(tmp.db, {
      app: "Notion",
      windowTitle: "Roadmap",
      content: "Adding items to the roadmap.",
      capturedAt: timestamp,
    });
    const failing = createMockLLM({
      reply: () => {
        throw new LLMError("http_error", "upstream exploded", 500);
      },
    });
    const config = makeConfig();

    const counts = await ensureChronicles(tmp.db, config, failing, {
      now: NOW,
      maxHours: 2,
      maxDays: 1,
    });
    expect(counts.errors).toBeGreaterThanOrEqual(1);
    expect(counts.generated).toBe(0);

    const period = hourKey(new Date(timestamp * 1000));
    const row = getChronicle(tmp.db, "hour", period);
    expect(row).not.toBeNull();
    expect(row?.modelUsed).toBe("extractive");
    const stored = tmp.db
      .query("SELECT error FROM chronicle WHERE level = ? AND period_key = ?")
      .get("hour", period) as { error: string | null } | null;
    expect(stored?.error).toContain("upstream exploded");
  });

  it("does not create chronicles for periods with no evidence", async () => {
    const llm = createMockLLM();
    const config = makeConfig();
    const counts = await ensureChronicles(tmp.db, config, llm, {
      now: NOW,
      maxHours: 3,
      maxDays: 2,
    });
    expect(counts).toEqual({ generated: 0, skipped: 5, errors: 0 });
    const rows = tmp.db.query("SELECT COUNT(*) AS n FROM chronicle").get() as { n: number };
    expect(rows.n).toBe(0);
  });
});
