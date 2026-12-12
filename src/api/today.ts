import type { DB } from "../db";
import type { SeenConfig } from "../config";
import type { ActivityEvent, Loop, Stats, TimelineHour, TodayData, Todo, WikiPageStub } from "@shared/types";
import { getCaptureStatus } from "../memory/stats";
import { getStats } from "../memory/stats";
import { getRecentActivity } from "../memory/activity";
import { getLoops, getTodos } from "../memory/work";
import { getTimeReport } from "../memory/time";
import { getChronicle } from "../derive/chronicle";
import { listWiki } from "../derive/wiki";
import { dateKey, durationLabel, hourKey, startOfDay } from "../core/time";
import { nowSec } from "../core/util";
import { rowToChronicle, rowToFrame } from "../db";

export interface TimelineData {
  date: string;
  hours: TimelineHour[];
  totalSeconds: number;
  frameCount: number;
  apps: Array<{ app: string; seconds: number }>;
}

export function buildTimeline(db: DB, date: Date): TimelineData {
  const start = startOfDay(date);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const from = Math.floor(start.getTime() / 1000);
  const to = Math.floor(end.getTime() / 1000);

  const rows = db
    .query(
      `SELECT e.hour_ts, e.frame_id, e.seconds, e.sightings,
              s.app, s.window_title, s.url, s.domain, s.trust
       FROM activity_events e
       JOIN frames s ON s.frame_id = e.frame_id
       WHERE e.hour_ts >= ? AND e.hour_ts < ? AND s.app <> 'Seen'
       ORDER BY e.hour_ts ASC, e.last_seen_at ASC`,
    )
    .all(from, to) as Array<{
    hour_ts: number;
    frame_id: string;
    seconds: number;
    sightings: number;
    app: string;
    window_title: string;
    url: string | null;
    domain: string | null;
    trust: string;
  }>;

  const chronicles = db
    .query("SELECT * FROM chronicle WHERE level = 'hour' AND period_key LIKE ? ORDER BY period_key ASC")
    .all(`${dateKey(date)}T%`) as Record<string, unknown>[];
  const chronicleByHour = new Map<string, ReturnType<typeof rowToChronicle>>();
  for (const c of chronicles) {
    chronicleByHour.set(String(c.period_key), rowToChronicle(c));
  }

  interface HourAccumulator {
    frameIds: Set<string>;
    seconds: number;
    apps: Map<string, number>;
    titles: Map<string, number>;
  }
  const buckets = new Map<string, HourAccumulator>();
  const allFrames = new Set<string>();
  const appSeconds = new Map<string, number>();

  for (const row of rows) {
    const key = hourKey(new Date(Number(row.hour_ts) * 1000));
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { frameIds: new Set(), seconds: 0, apps: new Map(), titles: new Map() };
      buckets.set(key, bucket);
    }
    const seconds = Math.max(0, Number(row.seconds) || 0);
    bucket.frameIds.add(row.frame_id);
    bucket.seconds += seconds;
    bucket.apps.set(row.app, (bucket.apps.get(row.app) ?? 0) + seconds);
    const title = row.window_title || row.app;
    bucket.titles.set(title, (bucket.titles.get(title) ?? 0) + seconds);
    allFrames.add(row.frame_id);
    appSeconds.set(row.app, (appSeconds.get(row.app) ?? 0) + seconds);
  }

  const hours: TimelineHour[] = [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([hour, bucket]) => {
      const top = [...bucket.titles.entries()].sort((a, b) => b[1] - a[1])[0];
      const apps = [...bucket.apps.entries()].sort((a, b) => b[1] - a[1]).map(([app]) => app);
      return {
        hour,
        label: durationLabel(bucket.seconds),
        frameCount: bucket.frameIds.size,
        seconds: Math.round(bucket.seconds),
        apps: apps.slice(0, 5),
        topTitle: top?.[0] ?? null,
        chronicle: chronicleByHour.get(hour) ?? null,
      };
    });

  const apps = [...appSeconds.entries()]
    .map(([app, seconds]) => ({ app, seconds: Math.round(seconds) }))
    .sort((a, b) => b.seconds - a.seconds)
    .slice(0, 12);

  return {
    date: dateKey(date),
    hours,
    totalSeconds: Math.round(rows.reduce((sum, row) => sum + (Number(row.seconds) || 0), 0)),
    frameCount: allFrames.size,
    apps,
  };
}

export function buildToday(db: DB, config: SeenConfig, now = nowSec()): TodayData {
  const stats: Stats = getStats(db, config);
  const date = new Date(now * 1000);
  const timeline = buildTimeline(db, date);
  const report = getTimeReport(db, { period: "today" });
  const recent: ActivityEvent[] = getRecentActivity(db, { minutes: 45, limit: 14, now });
  const loops: Loop[] = getLoops(db, { status: "open", limit: 6 });
  const todos: Todo[] = getTodos(db, { includeDone: false }).slice(0, 6);
  const wikiHighlights: WikiPageStub[] = listWiki(db, { limit: 6 });
  const dayChronicle = getChronicle(db, "day", dateKey(date));
  const currentRow = db
    .query("SELECT * FROM frames WHERE app <> 'Seen' ORDER BY last_seen_at DESC LIMIT 1")
    .get() as Record<string, unknown> | null;

  const project = report.projects.find((p) => p.project !== "Unclassified");
  const switches = (() => {
    const rows = db
      .query("SELECT app FROM frames WHERE last_seen_at >= ? ORDER BY captured_at ASC")
      .all(Math.floor(startOfDay(date).getTime() / 1000)) as Array<{ app: string }>;
    let count = 0;
    let prev = "";
    for (const row of rows) {
      if (row.app !== prev) {
        count++;
        prev = row.app;
      }
    }
    return Math.max(0, count - 1);
  })();

  return {
    date: dateKey(date),
    now,
    name: config.name,
    capture: getCaptureStatus(db, config),
    stats,
    focus: {
      seconds: stats.trackedSecondsToday,
      topApp: stats.topApps[0]?.app ?? null,
      topDomain: stats.topDomains[0]?.domain ?? null,
      topProject: project?.project ?? null,
      switches,
    },
    current: currentRow ? rowToFrame(currentRow) : null,
    recent,
    timeline: timeline.hours,
    dayChronicle,
    loops,
    todos,
    wikiHighlights,
  };
}
