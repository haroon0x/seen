import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { LLMError } from "../src/llm/types";
import { nowSec } from "../src/core/util";
import { createMockLLM } from "../src/llm/mock";
import { startScheduler, type SchedulerHandle } from "../src/derive/scheduler";
import { getWikiPage } from "../src/derive/wiki";
import {
  captureLogs,
  insertFrame,
  makeConfig,
  makeTempDb,
  type CapturedLogs,
  type TempDatabase,
} from "./derive-fixtures";

let tmp: TempDatabase;
let logs: CapturedLogs;
let handle: SchedulerHandle | null;

beforeEach(() => {
  tmp = makeTempDb();
  logs = captureLogs();
  handle = null;
});

afterEach(() => {
  handle?.stop();
  tmp.close();
});

function localTime(hour: number, minute = 0): number {
  return Math.floor(new Date(2026, 4, 15, hour, minute, 0).getTime() / 1000);
}

function countLogs(captured: CapturedLogs, message: string): number {
  return captured.entries.filter((entry) => entry.message === message).length;
}

function wikiPageJson(frameId: string): string {
  return JSON.stringify({
    pages: [
      {
        slug: "Seen",
        type: "project",
        title: "Seen",
        aliases: [],
        summary: "Seen is a local-first memory tool.",
        body: "Seen remembers desktop activity.",
        facts: [{ fact: "Seen is local-first.", sourceFrameId: frameId, importance: 0.7 }],
        relations: [],
        invalidates: [],
      },
    ],
  });
}

describe("background scheduler", () => {
  it("runs chronicles, then the wiki and its embeddings on the first tick", async () => {
    const captured = localTime(10, 0);
    insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "seen",
      content: "Building the scheduler.",
      capturedAt: captured - 3600,
    });
    const frameId = insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "seen",
      content: "Building the scheduler wiki evidence.",
      capturedAt: nowSec() - 300,
    });
    let chronicleCalls = 0;
    let wikiCalls = 0;
    const llm = createMockLLM({
      reply: (_messages, options) => {
        if (options?.purpose === "wiki") {
          wikiCalls += 1;
          return wikiPageJson(frameId);
        }
        if (options?.purpose === "loops") return JSON.stringify({ loops: [] });
        chronicleCalls += 1;
        return "- Worked on Seen.";
      },
    });
    const config = makeConfig({ schedules: { chronicleMinutes: 5, wikiHour: 2 } });
    handle = startScheduler({
      db: tmp.db,
      config,
      llm,
      log: logs.log,
      now: () => captured,
    });
    await handle.tick();

    expect(chronicleCalls).toBe(1);
    expect(wikiCalls).toBe(1);
    expect(handle.lastRunAt).toBe(captured);
    expect(getWikiPage(tmp.db, "seen")).not.toBeNull();
    const embeddings = tmp.db.query("SELECT COUNT(*) AS n FROM wiki_embeddings").get() as { n: number };
    expect(embeddings.n).toBe(1);

    expect(countLogs(logs, "scheduler started")).toBe(1);
    expect(countLogs(logs, "chronicle pass")).toBe(1);
    expect(countLogs(logs, "wiki pass")).toBe(1);
    expect(countLogs(logs, "embedding pass")).toBe(1);
  });


  it("fires chronicles after chronicleMinutes when ticks arrive every minute", async () => {
    let now = localTime(10, 0);
    insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "seen",
      content: "Minute cadence test.",
      capturedAt: now - 3600,
    });
    let chronicleCalls = 0;
    const llm = createMockLLM({
      reply: () => {
        chronicleCalls += 1;
        return "- Worked on Seen.";
      },
    });
    const config = makeConfig({ schedules: { chronicleMinutes: 5, wikiHour: 23 } });
    handle = startScheduler({ db: tmp.db, config, llm, log: logs.log, now: () => now });
    await handle.tick();
    expect(chronicleCalls).toBe(1);
    expect(handle.lastRunAt).toBe(now);

    for (let minute = 1; minute <= 4; minute++) {
      now += 60;
      await handle.tick();
      expect(countLogs(logs, "chronicle pass")).toBe(1);
      expect(handle.lastRunAt).toBe(localTime(10, 0));
    }

    now += 60;
    await handle.tick();
    expect(countLogs(logs, "chronicle pass")).toBe(2);
    expect(chronicleCalls).toBe(1);
    expect(handle.lastRunAt).toBe(now);
  });

  it("respects the chronicle cadence and builds the wiki once per day", async () => {
    let now = localTime(10, 0);
    insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "seen",
      content: "Scheduler cadence test.",
      capturedAt: now - 3600,
    });
    const frameId = insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "seen",
      content: "Scheduler cadence wiki evidence.",
      capturedAt: nowSec() - 300,
    });
    const llm = createMockLLM({
      reply: (_messages, options) =>
        options?.purpose === "wiki" ? wikiPageJson(frameId) : "- Worked on Seen.",
    });
    const config = makeConfig({ schedules: { chronicleMinutes: 5, wikiHour: 2 } });
    handle = startScheduler({ db: tmp.db, config, llm, log: logs.log, now: () => now });
    await handle.tick();
    expect(countLogs(logs, "chronicle pass")).toBe(1);

    now += 60;
    await handle.tick();
    expect(countLogs(logs, "chronicle pass")).toBe(1);

    now += 5 * 60;
    await handle.tick();
    expect(countLogs(logs, "chronicle pass")).toBe(2);
    expect(countLogs(logs, "wiki pass")).toBe(1);
    expect(handle.lastRunAt).toBe(now);
  });

  it("waits for wikiHour before the first wiki pass", async () => {
    let now = localTime(1, 30);
    insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "seen",
      content: "Before the wiki hour.",
      capturedAt: now - 3600,
    });
    const frameId = insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "seen",
      content: "Wiki hour evidence.",
      capturedAt: nowSec() - 300,
    });
    let wikiCalls = 0;
    const llm = createMockLLM({
      reply: (_messages, options) => {
        if (options?.purpose === "wiki") {
          wikiCalls += 1;
          return wikiPageJson(frameId);
        }
        return "- Worked on Seen.";
      },
    });
    const config = makeConfig({ schedules: { chronicleMinutes: 5, wikiHour: 2 } });
    handle = startScheduler({ db: tmp.db, config, llm, log: logs.log, now: () => now });
    await handle.tick();
    expect(wikiCalls).toBe(0);
    expect(countLogs(logs, "wiki pass")).toBe(0);

    now = localTime(2, 5);
    await handle.tick();
    expect(wikiCalls).toBe(1);
    expect(countLogs(logs, "wiki pass")).toBe(1);
  });

  it("logs failures and parks the wiki instead of throwing or spinning", async () => {
    let now = localTime(10, 0);
    insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "seen",
      content: "Failure path.",
      capturedAt: now - 3600,
    });
    insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "seen",
      content: "Failure path wiki evidence.",
      capturedAt: nowSec() - 300,
    });
    let wikiAttempts = 0;
    const llm = createMockLLM({
      reply: (_messages, options) => {
        if (options?.purpose === "wiki") {
          wikiAttempts += 1;
          throw new LLMError("http_error", "wiki backend down", 503);
        }
        throw new LLMError("http_error", "chronicle backend down", 503);
      },
    });
    const config = makeConfig({ schedules: { chronicleMinutes: 5, wikiHour: 2 } });
    handle = startScheduler({ db: tmp.db, config, llm, log: logs.log, now: () => now });
    await expect(handle.tick()).resolves.toBeUndefined();

    expect(countLogs(logs, "chronicle pass finished with errors")).toBe(1);
    expect(countLogs(logs, "wiki pass failed")).toBe(1);
    expect(wikiAttempts).toBe(1);

    now += 60;
    await handle.tick();
    expect(wikiAttempts).toBe(1);

    now += 31 * 60;
    await handle.tick();
    expect(wikiAttempts).toBe(2);
    expect(countLogs(logs, "wiki pass failed")).toBe(2);
  });

  it("coalesces concurrent ticks into one in-flight pass", async () => {
    const now = localTime(10, 0);
    insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "seen",
      content: "Concurrent tick test.",
      capturedAt: now - 3600,
    });
    let chronicleCalls = 0;
    const llm = createMockLLM({
      delayMs: 40,
      reply: () => {
        chronicleCalls += 1;
        return "- Worked on Seen.";
      },
    });
    const config = makeConfig({ schedules: { chronicleMinutes: 5, wikiHour: 23 } });
    handle = startScheduler({ db: tmp.db, config, llm, log: logs.log, now: () => now });

    await Promise.all([handle.tick(), handle.tick(), handle.tick()]);
    expect(chronicleCalls).toBe(1);
    expect(countLogs(logs, "chronicle pass")).toBe(1);
  });

  it("keeps tick callable after stop clears the interval", async () => {
    const now = localTime(10, 0);
    insertFrame(tmp.db, {
      app: "VS Code",
      windowTitle: "seen",
      content: "Stop test.",
      capturedAt: now - 3600,
    });
    const llm = createMockLLM({ reply: () => "- Worked on Seen." });
    const config = makeConfig({ schedules: { chronicleMinutes: 5, wikiHour: 23 } });
    handle = startScheduler({ db: tmp.db, config, llm, log: logs.log, now: () => now });
    await handle.tick();
    handle.stop();
    await expect(handle.tick()).resolves.toBeUndefined();
  });
});
