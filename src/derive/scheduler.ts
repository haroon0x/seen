import type { SeenConfig } from "../config";
import type { LLMClient } from "../llm/types";
import type { LogFn } from "../core/logger";
import { getMeta, setMeta, type DB } from "../db";
import { dateKey } from "../core/time";
import { nowSec, truncate } from "../core/util";
import { ensureChronicles } from "./chronicle";
import { buildWiki } from "./wiki";
import { embedWikiPages } from "./embed";

export interface SchedulerDeps {
  db: DB;
  config: SeenConfig;
  llm: LLMClient;
  log: LogFn;
  now?: () => number;
}

export interface SchedulerHandle {
  stop(): void;
  tick(): Promise<void>;
  /** Unix seconds of the last completed chronicle pass, or null before the first. */
  lastRunAt: number | null;
}

const TICK_MS = 60_000;
const WIKI_RETRY_SEC = 30 * 60;
const WIKI_DAY_KEY = "scheduler.last_wiki_day";

function describeError(error: unknown): string {
  return truncate(error instanceof Error ? error.message : String(error), 300);
}

/**
 * Background derivation loop. The first tick runs immediately, then every
 * minute. A tick never overlaps another, a failure is logged and parked rather
 * than thrown, and the wiki pass gets one attempt per local day.
 */
export function startScheduler(deps: SchedulerDeps): SchedulerHandle {
  const clock = deps.now ?? nowSec;
  let lastRunAt: number | null = null;
  let inFlight: Promise<void> | null = null;
  let lastWikiDay = getMeta(deps.db, WIKI_DAY_KEY);
  let wikiRetryAfter = 0;
  let stopped = false;

  async function runTick(): Promise<void> {
    const now = clock();
    const chronicleMinutes = Math.max(1, deps.config.schedules.chronicleMinutes);
    const chronicleDue = lastRunAt === null || now - lastRunAt >= chronicleMinutes * 60;

    if (chronicleDue) {
      try {
        const result = await ensureChronicles(deps.db, deps.config, deps.llm, { now });
        if (result.errors > 0) {
          deps.log("error", "chronicle pass finished with errors", result);
        } else {
          deps.log("info", "chronicle pass", result);
        }
      } catch (error) {
        deps.log("error", "chronicle pass failed", describeError(error));
      } finally {
        // Cadence is measured from the last chronicle attempt, not from every tick.
        lastRunAt = now;
      }
    }

    const local = new Date(now * 1000);
    const today = dateKey(local);
    const hour = local.getHours();
    if (hour >= deps.config.schedules.wikiHour && lastWikiDay !== today && now >= wikiRetryAfter) {
      try {
        const result = await buildWiki(deps.db, deps.config, deps.llm);
        deps.log("info", "wiki pass", result);
        lastWikiDay = today;
        setMeta(deps.db, WIKI_DAY_KEY, today);
        wikiRetryAfter = 0;
        try {
          const written = await embedWikiPages(deps.db, deps.llm);
          deps.log("info", "embedding pass", { written });
        } catch (error) {
          deps.log("error", "embedding pass failed", describeError(error));
        }
      } catch (error) {
        wikiRetryAfter = now + WIKI_RETRY_SEC;
        deps.log("error", "wiki pass failed", describeError(error));
      }
    }
  }

  function tick(): Promise<void> {
    if (inFlight) return inFlight;
    const run = runTick()
      .catch((error) => {
        deps.log("error", "scheduler tick failed", describeError(error));
      })
      .finally(() => {
        inFlight = null;
      });
    inFlight = run;
    return run;
  }

  function stop(): void {
    stopped = true;
    clearInterval(timer);
  }

  const timer = setInterval(() => {
    if (stopped) return;
    void tick();
  }, TICK_MS);
  const unref = (timer as { unref?: () => void }).unref;
  if (typeof unref === "function") unref.call(timer);

  deps.log("info", "scheduler started", {
    chronicleMinutes: deps.config.schedules.chronicleMinutes,
    wikiHour: deps.config.schedules.wikiHour,
  });
  void tick();

  return {
    stop,
    tick,
    get lastRunAt() {
      return lastRunAt;
    },
  };
}
