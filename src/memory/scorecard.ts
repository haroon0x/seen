/**
 * Memory-quality scorecard.
 *
 * The number that matters is not "how many frames did we capture" but "how many
 * distinct moments did we keep, and how much chrome did we fail to remove".
 */

import type { SeenConfig } from "../config";
import type { DB } from "../db";
import { nowSec } from "../core/util";
import { isSelfCaptureMetadata } from "./self";

export interface Scorecard {
  generatedAt: number;
  span: { from: number | null; to: number | null; minutes: number };
  frames: { total: number; screen: number; chatFolds: number };
  sightings: { screen: number; perScreen: number };
  duplicates: { groups: number; rows: number };
  boilerplate: {
    fragments: number;
    longFragments: number;
    surfaces: number;
    avgStripRatio: number;
  };
  selfCaptured: number;
  derived: { wikiPages: number; wikiFacts: number; chronicles: number; openLoops: number };
  lastFrameAt: number | null;
}

function count(db: DB, sql: string, ...params: Array<string | number>): number {
  const row = db.query(sql).get(...params) as Record<string, unknown> | null;
  if (!row) return 0;
  return Number(Object.values(row)[0] ?? 0);
}

export function getScorecard(db: DB, config: SeenConfig): Scorecard {
  const total = count(db, "SELECT COUNT(*) FROM frames");
  const screen = count(db, "SELECT COUNT(*) FROM frames WHERE app <> 'Seen'");
  const chatFolds = count(db, "SELECT COUNT(*) FROM frames WHERE app = 'Seen'");
  const screenSightings = count(db, "SELECT COALESCE(SUM(sighting_count), 0) FROM frames WHERE app <> 'Seen'");
  const duplicates = db
    .query(
      `SELECT COUNT(*) AS groups, COALESCE(SUM(n - 1), 0) AS rows
       FROM (SELECT COUNT(*) AS n FROM frames WHERE app <> 'Seen' GROUP BY surface, content HAVING COUNT(*) > 1)`,
    )
    .get() as { groups: number; rows: number };
  const longFragments = count(db, "SELECT COUNT(*) FROM boilerplate_frags WHERE length(text) > 80");
  const avgStrip = db
    .query(
      "SELECT COALESCE(AVG(1.0 * length(content) / NULLIF(length(body), 0)), 0) AS ratio FROM frames WHERE app <> 'Seen' AND length(body) > 0",
    )
    .get() as { ratio: number };
  const selfCandidates = db
    .query(
      "SELECT url, window_title FROM frames WHERE app <> 'Seen' AND (url IS NOT NULL OR window_title LIKE '%Seen%')",
    )
    .all() as Array<{ url: string | null; window_title: string }>;
  const selfCaptured = selfCandidates.filter((row) =>
    isSelfCaptureMetadata(row.url, row.window_title, config.port),
  ).length;
  const minMax = db
    .query("SELECT MIN(captured_at) AS a, MAX(last_seen_at) AS b FROM frames WHERE app <> 'Seen'")
    .get() as { a: number | null; b: number | null };

  return {
    generatedAt: nowSec(),
    span: {
      from: minMax.a,
      to: minMax.b,
      minutes: minMax.a && minMax.b ? Math.round((Number(minMax.b) - Number(minMax.a)) / 60) : 0,
    },
    frames: { total, screen, chatFolds },
    sightings: {
      screen: screenSightings,
      perScreen: screen ? Math.round((screenSightings / screen) * 10) / 10 : 0,
    },
    duplicates: { groups: Number(duplicates.groups), rows: Number(duplicates.rows) },
    boilerplate: {
      fragments: count(db, "SELECT COUNT(*) FROM boilerplate_frags"),
      longFragments,
      surfaces: count(db, "SELECT COUNT(*) FROM boilerplate_meta"),
      avgStripRatio: Math.round(Number(avgStrip.ratio ?? 0) * 1000) / 1000,
    },
    selfCaptured,
    derived: {
      wikiPages: count(db, "SELECT COUNT(*) FROM wiki_pages"),
      wikiFacts: count(db, "SELECT COUNT(*) FROM wiki_facts WHERE invalid_at IS NULL"),
      chronicles: count(db, "SELECT COUNT(*) FROM chronicle"),
      openLoops: count(db, "SELECT COUNT(*) FROM open_loops WHERE status = 'open'"),
    },
    lastFrameAt: minMax.b,
  };
}
