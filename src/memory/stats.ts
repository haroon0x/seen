import type { CaptureStatus, Stats } from "@shared/types";
import type { SeenConfig } from "../config";
import type { DB } from "../db/index";
import { isCapturePaused } from "../db/index";
import { addDays, startOfDay } from "../core/time";
import { getTimeReport, UNCLASSIFIED_PROJECT } from "./time";

/** Dashboard counters. Read-only, indexed queries only, no derived guesses. */

type Bind = string | number;

function scalar(db: DB, sql: string, ...params: Bind[]): number {
  const row = db.query(sql).get(...params) as Record<string, unknown> | null;
  if (!row) return 0;
  const value = Object.values(row)[0];
  return Number(value ?? 0);
}

function nullableTimestamp(db: DB, sql: string): number | null {
  const row = db.query(sql).get() as Record<string, unknown> | null;
  if (!row) return null;
  const value = Object.values(row)[0];
  return value == null ? null : Number(value);
}

function todayRange(): { startTs: number; endTs: number } {
  const start = startOfDay(new Date());
  const end = addDays(start, 1);
  return {
    startTs: Math.floor(start.getTime() / 1000),
    endTs: Math.floor(end.getTime() / 1000),
  };
}

function topSegmentsBy(
  projects: ReturnType<typeof getTimeReport>["projects"],
  kind: "app" | "domain",
): Array<{ key: string; seconds: number }> {
  const totals = new Map<string, number>();
  for (const project of projects) {
    for (const segment of project.topSegments) {
      const key = kind === "app" ? segment.app : segment.domain;
      if (!key) continue;
      totals.set(key, (totals.get(key) ?? 0) + segment.seconds);
    }
  }
  return [...totals.entries()]
    .map(([key, seconds]) => ({ key, seconds: Math.round(seconds) }))
    .sort((a, b) => b.seconds - a.seconds || a.key.localeCompare(b.key))
    .slice(0, 5);
}

export function getStats(db: DB, config: SeenConfig): Stats {
  // `config` is part of the contract signature; stats themselves are DB-only.
  void config;
  const { startTs, endTs } = todayRange();
  const report = getTimeReport(db, { period: "today" });

  const usage = db
    .query(
      "SELECT COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output, COALESCE(SUM(cached_tokens), 0) AS cached, COUNT(*) AS calls FROM llm_calls",
    )
    .get() as { input: number; output: number; cached: number; calls: number } | null;

  return {
    frames: scalar(db, "SELECT COUNT(*) FROM frames"),
    framesToday: scalar(
      db,
      "SELECT COUNT(*) FROM frames WHERE captured_at >= ? AND captured_at < ? AND app <> 'Seen'",
      startTs,
      endTs,
    ),
    chronicles: scalar(db, "SELECT COUNT(*) FROM chronicle"),
    wikiPages: scalar(db, "SELECT COUNT(*) FROM wiki_pages"),
    // Invalidated facts stay in the table as history; count current knowledge.
    wikiFacts: scalar(db, "SELECT COUNT(*) FROM wiki_facts WHERE invalid_at IS NULL"),
    openLoops: scalar(db, "SELECT COUNT(*) FROM open_loops WHERE status = 'open'"),
    todosOpen: scalar(db, "SELECT COUNT(*) FROM todos WHERE status = 'open'"),
    chatTurns: scalar(db, "SELECT COUNT(*) FROM chat_turns"),
    trackedSecondsToday: Math.round(report.projectSeconds + report.unclassifiedSeconds),
    topApps: topSegmentsBy(report.projects, "app").map((row) => ({
      app: row.key,
      seconds: row.seconds,
    })),
    topDomains: topSegmentsBy(report.projects, "domain").map((row) => ({
      domain: row.key,
      seconds: row.seconds,
    })),
    topProjects: report.projects
      .filter((project) => project.project !== UNCLASSIFIED_PROJECT)
      .slice(0, 5)
      .map((project) => ({ project: project.project, seconds: project.seconds })),
    usage: {
      inputTokens: Number(usage?.input ?? 0),
      outputTokens: Number(usage?.output ?? 0),
      cachedTokens: Number(usage?.cached ?? 0),
      calls: Number(usage?.calls ?? 0),
    },
    lastFrameAt: nullableTimestamp(db, "SELECT MAX(last_seen_at) FROM frames WHERE app <> 'Seen'"),
  };
}

export function getCaptureStatus(db: DB, config: SeenConfig): CaptureStatus {
  const { startTs, endTs } = todayRange();
  return {
    enabled: config.capture.enabled,
    paused: isCapturePaused(db),
    intervalMs: config.capture.intervalMs,
    lastFrameAt: nullableTimestamp(db, "SELECT MAX(last_seen_at) FROM frames WHERE app <> 'Seen'"),
    agentSeenAt: nullableTimestamp(db, "SELECT MAX(last_seen_at) FROM capture_agents"),
    // No raw frame log exists after dedupe; count distinct windows seen today.
    framesToday: scalar(
      db,
      "SELECT COUNT(*) FROM frames WHERE last_seen_at >= ? AND last_seen_at < ? AND app <> 'Seen'",
      startTs,
      endTs,
    ),
    framesCapturedToday: scalar(
      db,
      "SELECT COUNT(*) FROM frames WHERE captured_at >= ? AND captured_at < ? AND app <> 'Seen'",
      startTs,
      endTs,
    ),
    blacklistApps: [...config.capture.blacklistApps],
    blacklistDomains: [...config.capture.blacklistDomains],
    redactionEnabled: config.redactionEnabled,
  };
}
